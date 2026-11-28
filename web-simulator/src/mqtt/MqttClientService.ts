import mqtt, { type MqttClient } from 'mqtt';
import type {
  LogLevel,
  MqttConnectionStatus,
  MqttSimInPayload,
  MqttSimOutPayload,
  SimulationInputState,
} from '../types/telemetry';

export const MQTT_BROKER_URL = 'wss://broker.hivemq.com:8884/mqtt';
const DEBOUNCE_MS = 250;
const HEARTBEAT_MS = 5000;

export interface MqttServiceCallbacks {
  onStatusChange: (status: MqttConnectionStatus) => void;
  onTelemetryReceived: (payload: MqttSimOutPayload, rawJson: string) => void;
  onLog: (level: LogLevel, message: string) => void;
  getState: () => SimulationInputState;
}

export class MqttClientService {
  private client: MqttClient | null = null;
  private stationId: string;
  private subscribedTopic: string | null = null;
  private debounceTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private status: MqttConnectionStatus = 'disconnected';
  private readonly callbacks: MqttServiceCallbacks;

  constructor(initialStationId: string, callbacks: MqttServiceCallbacks) {
    this.stationId = this.sanitizeStationId(initialStationId);
    this.callbacks = callbacks;
  }

  public getStationId(): string {
    return this.stationId;
  }

  public getTopicIn(): string {
    return `estacao/${this.stationId}/sim/in`;
  }

  public getTopicOut(): string {
    return `estacao/${this.stationId}/sim/out`;
  }

  public getStatus(): MqttConnectionStatus {
    return this.status;
  }

  public connect(): void {
    this.disconnect(false);
    this.setStatus('connecting');

    const clientId = `climasafra-sim3d-${Math.random().toString(16).slice(2, 10)}`;
    this.callbacks.onLog('sys', `Conectando a ${MQTT_BROKER_URL} (clientId=${clientId})...`);

    const client = mqtt.connect(MQTT_BROKER_URL, {
      clientId,
      clean: true,
      connectTimeout: 8000,
      reconnectPeriod: 3000,
      keepalive: 30,
    });

    this.client = client;

    client.on('connect', () => {
      this.setStatus('connected');
      this.callbacks.onLog('sys', `Conectado ao broker HiveMQ via WSS.`);
      this.subscribeCurrentOutTopic();
      this.startHeartbeat();
      // Envia estado inicial assim que conecta
      this.publishNow(0, false, 'sync inicial');
    });

    client.on('reconnect', () => {
      this.setStatus('connecting');
      this.callbacks.onLog('sys', 'Reconectando ao broker MQTT...');
    });

    client.on('offline', () => {
      this.setStatus('disconnected');
      this.callbacks.onLog('err', 'Cliente MQTT offline.');
    });

    client.on('close', () => {
      if (this.status !== 'disconnected') {
        this.setStatus('disconnected');
      }
    });

    client.on('error', (err) => {
      this.setStatus('error');
      this.callbacks.onLog('err', `Erro MQTT: ${err.message}`);
    });

    client.on('message', (topic, messageBuffer) => {
      if (topic !== this.getTopicOut()) return;
      const raw = messageBuffer.toString('utf-8');
      try {
        const parsed = JSON.parse(raw) as MqttSimOutPayload;
        this.callbacks.onTelemetryReceived(parsed, raw);

        const critTag = parsed.evento_critico ? ' [EVENTO CRÍTICO]' : '';
        this.callbacks.onLog(
          parsed.evento_critico ? 'alert' : 'rx',
          `RX ${topic} → ΔT=${Number(parsed.delta_t ?? 0).toFixed(2)}°C | Chuva=${Number(
            parsed.chuva_mm ?? 0
          ).toFixed(2)}mm${critTag}`
        );
      } catch {
        this.callbacks.onLog('err', `Payload inválido em ${topic}: ${raw.slice(0, 120)}`);
      }
    });
  }

  public disconnect(logAction = true): void {
    this.stopHeartbeat();
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.client) {
      this.client.removeAllListeners();
      this.client.end(true);
      this.client = null;
    }
    this.subscribedTopic = null;
    this.setStatus('disconnected');
    if (logAction) {
      this.callbacks.onLog('sys', 'Conexão MQTT encerrada pelo usuário.');
    }
  }

  public setStationId(newId: string): string {
    const clean = this.sanitizeStationId(newId);
    if (clean === this.stationId) {
      return this.stationId;
    }

    const oldOutTopic = this.subscribedTopic;
    this.stationId = clean;

    if (this.client?.connected) {
      if (oldOutTopic) {
        this.client.unsubscribe(oldOutTopic);
      }
      this.subscribeCurrentOutTopic();
      this.publishNow(0, false, 'troca de estação');
    }

    this.callbacks.onLog('sys', `Estação ativa alterada para "${this.stationId}".`);
    return this.stationId;
  }

  /**
   * Agenda publicação com debounce (250ms) ao alterar sliders ambientais.
   */
  public schedulePublish(): void {
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      this.publishNow(0, false, 'alteração');
    }, DEBOUNCE_MS);
  }

  /**
   * Publica imediatamente no tópico `estacao/{id}/sim/in`.
   */
  public publishNow(pulsoChuvaMm = 0, resetChuva = false, reason = 'manual'): void {
    if (!this.client?.connected) return;

    const state = this.callbacks.getState();
    const payload: MqttSimInPayload = {
      temp_c: Number(state.temp_c.toFixed(1)),
      umid_pct: Number(state.umid_pct.toFixed(1)),
      pressao_hpa: Number(state.pressao_hpa.toFixed(1)),
      vento_kmh: Number(state.vento_kmh.toFixed(1)),
      chuva_pulsos: state.chuva_pulsos,
      chuva_pulso_mm: Number(pulsoChuvaMm.toFixed(2)),
      reset_chuva: resetChuva,
      timestamp_ms: Date.now(),
    };

    const topic = this.getTopicIn();
    const body = JSON.stringify(payload);

    this.client.publish(topic, body, { qos: 0 }, (err) => {
      if (err) {
        this.callbacks.onLog('err', `Falha ao publicar em ${topic}: ${err.message}`);
        return;
      }
      const rainSuffix =
        pulsoChuvaMm > 0
          ? ` | +${pulsoChuvaMm.toFixed(2)}mm (#${state.chuva_pulsos})`
          : resetChuva
            ? ' | RESET CHUVA'
            : '';
      this.callbacks.onLog(
        'tx',
        `TX ${topic} (${reason}) → T=${payload.temp_c}°C UR=${payload.umid_pct}% P=${payload.pressao_hpa}hPa V=${payload.vento_kmh}km/h${rainSuffix}`
      );
    });
  }

  private subscribeCurrentOutTopic(): void {
    if (!this.client?.connected) return;
    const outTopic = this.getTopicOut();
    this.client.subscribe(outTopic, { qos: 0 }, (err) => {
      if (err) {
        this.callbacks.onLog('err', `Falha ao assinar ${outTopic}: ${err.message}`);
        return;
      }
      this.subscribedTopic = outTopic;
      this.callbacks.onLog('sys', `Assinado em ${outTopic}`);
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.client?.connected) {
        this.publishNow(0, false, 'heartbeat 5s');
      }
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private setStatus(status: MqttConnectionStatus): void {
    this.status = status;
    this.callbacks.onStatusChange(status);
  }

  private sanitizeStationId(raw: string): string {
    const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '');
    return cleaned.length > 0 ? cleaned : 'climasafra-01';
  }
}
