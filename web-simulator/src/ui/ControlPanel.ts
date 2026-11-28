import type {
  CameraPreset,
  LogLevel,
  MqttConnectionStatus,
  MqttSimOutPayload,
  SimulationInputState,
} from '../types/telemetry';

export interface ControlPanelHandlers {
  onStateChanged: (state: SimulationInputState, immediate?: boolean) => void;
  onRainPulse: () => void;
  onRainReset: () => void;
  onStationIdApply: (stationId: string) => void;
  onReconnectToggle: () => void;
  onCameraPreset: (preset: CameraPreset) => void;
}

const MAX_LOG_LINES = 140;

export class ControlPanel {
  private readonly handlers: ControlPanelHandlers;
  private state: SimulationInputState;

  // Elementos MQTT
  private stationInput!: HTMLInputElement;
  private applyStationBtn!: HTMLButtonElement;
  private reconnectBtn!: HTMLButtonElement;
  private statusBadge!: HTMLElement;
  private topicInLabel!: HTMLElement;
  private topicOutLabel!: HTMLElement;

  // Sliders
  private tempSlider!: HTMLInputElement;
  private tempValue!: HTMLElement;
  private humSlider!: HTMLInputElement;
  private humValue!: HTMLElement;
  private pressSlider!: HTMLInputElement;
  private pressValue!: HTMLElement;
  private windSlider!: HTMLInputElement;
  private windValue!: HTMLElement;

  // Chuva & HUD
  private rainPulseBtn!: HTMLButtonElement;
  private rainResetBtn!: HTMLButtonElement;
  private continuousRainToggle!: HTMLInputElement;
  private localRainCounter!: HTMLElement;
  private hudWindValue!: HTMLElement;
  private hudRainValue!: HTMLElement;

  // Telemetria ESP32 (sim/out)
  private espWaitNotice!: HTMLElement;
  private espMetricsGrid!: HTMLElement;
  private espDeltaT!: HTMLElement;
  private espSprayStatus!: HTMLElement;
  private espRainMm!: HTMLElement;
  private espVpdDew!: HTMLElement;
  private espAlertBanner!: HTMLElement;
  private espAlertTitle!: HTMLElement;
  private espAlertList!: HTMLElement;
  private espJsonPre!: HTMLElement;
  private espLastSync!: HTMLElement;

  // Console de logs
  private logContainer!: HTMLElement;
  private clearLogsBtn!: HTMLButtonElement;

  constructor(initialState: SimulationInputState, handlers: ControlPanelHandlers) {
    this.state = { ...initialState };
    this.handlers = handlers;

    this.bindElements();
    this.bindEvents();
    this.syncSlidersFromState();
  }

  public getState(): SimulationInputState {
    return { ...this.state };
  }

  public setRainPulses(pulses: number): void {
    this.state.chuva_pulsos = pulses;
    const mm = (pulses * 0.25).toFixed(2);
    this.localRainCounter.textContent = `${pulses} pulsos (${mm} mm)`;
    this.hudRainValue.textContent = `${mm} mm`;
  }

  public updateTopics(topicIn: string, topicOut: string, stationId: string): void {
    this.stationInput.value = stationId;
    this.topicInLabel.textContent = topicIn;
    this.topicOutLabel.textContent = topicOut;
  }

  public updateConnectionStatus(status: MqttConnectionStatus): void {
    this.statusBadge.dataset.status = status;
    const labels: Record<MqttConnectionStatus, string> = {
      connected: 'Conectado',
      connecting: 'Conectando...',
      disconnected: 'Desconectado',
      error: 'Erro de Conexão',
    };
    this.statusBadge.querySelector('.status-text')!.textContent = labels[status];
    this.reconnectBtn.textContent = status === 'connected' ? 'Desconectar' : 'Reconectar';
  }

  public renderEspTelemetry(payload: MqttSimOutPayload, rawJson: string): void {
    this.espWaitNotice.classList.add('hidden');
    this.espMetricsGrid.classList.remove('hidden');

    const deltaT = Number(payload.delta_t ?? 0);
    this.espDeltaT.textContent = `${deltaT.toFixed(2)} °C`;
    this.espDeltaT.className = 'kpi-value';
    if (deltaT >= 2 && deltaT < 8) {
      this.espDeltaT.classList.add('tone-emerald');
    } else if (deltaT >= 8 && deltaT <= 10) {
      this.espDeltaT.classList.add('tone-amber');
    } else {
      this.espDeltaT.classList.add('tone-danger');
    }

    const spray = payload.pulverizacao_status ?? this.inferSprayStatus(deltaT, payload.vento_kmh);
    this.espSprayStatus.textContent = spray;
    this.espSprayStatus.className = 'kpi-pill';
    if (spray === 'ADEQUADO') this.espSprayStatus.classList.add('pill-emerald');
    else if (spray === 'ATENCAO') this.espSprayStatus.classList.add('pill-amber');
    else this.espSprayStatus.classList.add('pill-danger');

    this.espRainMm.textContent = `${Number(payload.chuva_mm ?? 0).toFixed(2)} mm`;

    const dewText =
      payload.ponto_orvalho_c !== undefined ? `Td ${payload.ponto_orvalho_c.toFixed(1)}°C` : 'Td --';
    const vpdText =
      payload.vpd_kpa !== undefined ? `VPD ${payload.vpd_kpa.toFixed(2)} kPa` : 'VPD --';
    this.espVpdDew.textContent = `${dewText} • ${vpdText}`;

    // Banner de Evento Crítico
    const isCritical = Boolean(payload.evento_critico);
    this.espAlertBanner.dataset.critical = String(isCritical);
    this.espAlertTitle.textContent = isCritical
      ? 'EVENTO CRÍTICO DETECTADO PELO ESP32'
      : 'Operação Normal — Sem Eventos Críticos';

    this.espAlertList.innerHTML = '';
    const alerts = payload.alertas ?? [];
    if (alerts.length > 0) {
      for (const item of alerts) {
        const chip = document.createElement('span');
        chip.className = 'alert-chip';
        chip.textContent = item;
        this.espAlertList.appendChild(chip);
      }
    } else if (isCritical) {
      const chip = document.createElement('span');
      chip.className = 'alert-chip';
      chip.textContent = 'LIMIAR_CRITICO_ATINGIDO';
      this.espAlertList.appendChild(chip);
    }

    try {
      this.espJsonPre.textContent = JSON.stringify(JSON.parse(rawJson), null, 2);
    } catch {
      this.espJsonPre.textContent = rawJson;
    }

    const now = new Date();
    this.espLastSync.textContent = `Último retorno: ${now.toLocaleTimeString('pt-BR')}`;
  }

  public appendLog(level: LogLevel, message: string): void {
    const time = new Date().toLocaleTimeString('pt-BR', { hour12: false });
    const row = document.createElement('div');
    row.className = `log-row log-${level}`;

    const badgeMap: Record<LogLevel, string> = {
      tx: 'TX',
      rx: 'RX',
      sys: 'SYS',
      alert: 'ALRT',
      err: 'ERR',
    };

    const tsSpan = document.createElement('span');
    tsSpan.className = 'log-time';
    tsSpan.textContent = time;

    const lvlSpan = document.createElement('span');
    lvlSpan.className = 'log-badge';
    lvlSpan.textContent = badgeMap[level];

    const msgSpan = document.createElement('span');
    msgSpan.className = 'log-msg';
    msgSpan.textContent = message;

    row.append(tsSpan, lvlSpan, msgSpan);
    this.logContainer.appendChild(row);

    while (this.logContainer.children.length > MAX_LOG_LINES) {
      this.logContainer.removeChild(this.logContainer.firstElementChild!);
    }

    this.logContainer.scrollTop = this.logContainer.scrollHeight;
  }

  private bindElements(): void {
    this.stationInput = document.getElementById('station-id-input') as HTMLInputElement;
    this.applyStationBtn = document.getElementById('apply-station-btn') as HTMLButtonElement;
    this.reconnectBtn = document.getElementById('reconnect-btn') as HTMLButtonElement;
    this.statusBadge = document.getElementById('mqtt-status-badge')!;
    this.topicInLabel = document.getElementById('topic-in-label')!;
    this.topicOutLabel = document.getElementById('topic-out-label')!;

    this.tempSlider = document.getElementById('slider-temp') as HTMLInputElement;
    this.tempValue = document.getElementById('val-temp')!;
    this.humSlider = document.getElementById('slider-hum') as HTMLInputElement;
    this.humValue = document.getElementById('val-hum')!;
    this.pressSlider = document.getElementById('slider-press') as HTMLInputElement;
    this.pressValue = document.getElementById('val-press')!;
    this.windSlider = document.getElementById('slider-wind') as HTMLInputElement;
    this.windValue = document.getElementById('val-wind')!;

    this.rainPulseBtn = document.getElementById('btn-rain-pulse') as HTMLButtonElement;
    this.rainResetBtn = document.getElementById('btn-rain-reset') as HTMLButtonElement;
    this.continuousRainToggle = document.getElementById('toggle-continuous-rain') as HTMLInputElement;
    this.localRainCounter = document.getElementById('local-rain-counter')!;
    this.hudWindValue = document.getElementById('hud-wind-val')!;
    this.hudRainValue = document.getElementById('hud-rain-val')!;

    this.espWaitNotice = document.getElementById('esp-wait-notice')!;
    this.espMetricsGrid = document.getElementById('esp-metrics-grid')!;
    this.espDeltaT = document.getElementById('esp-delta-t')!;
    this.espSprayStatus = document.getElementById('esp-spray-status')!;
    this.espRainMm = document.getElementById('esp-rain-mm')!;
    this.espVpdDew = document.getElementById('esp-vpd-dew')!;
    this.espAlertBanner = document.getElementById('esp-alert-banner')!;
    this.espAlertTitle = document.getElementById('esp-alert-title')!;
    this.espAlertList = document.getElementById('esp-alert-list')!;
    this.espJsonPre = document.getElementById('esp-json-pre')!;
    this.espLastSync = document.getElementById('esp-last-sync')!;

    this.logContainer = document.getElementById('console-logs')!;
    this.clearLogsBtn = document.getElementById('btn-clear-logs') as HTMLButtonElement;
  }

  private bindEvents(): void {
    const onSliderChange = () => {
      this.state.temp_c = parseFloat(this.tempSlider.value);
      this.state.umid_pct = parseFloat(this.humSlider.value);
      this.state.pressao_hpa = parseFloat(this.pressSlider.value);
      this.state.vento_kmh = parseFloat(this.windSlider.value);
      this.renderSliderLabels();
      this.handlers.onStateChanged(this.getState(), false);
    };

    this.tempSlider.addEventListener('input', onSliderChange);
    this.humSlider.addEventListener('input', onSliderChange);
    this.pressSlider.addEventListener('input', onSliderChange);
    this.windSlider.addEventListener('input', onSliderChange);

    // Botão rápido de queda barométrica (-2.5 hPa) para testar evento crítico do Clima Safra
    document.getElementById('btn-pressure-drop')?.addEventListener('click', () => {
      const next = Math.max(950, Number((this.state.pressao_hpa - 2.5).toFixed(1)));
      this.state.pressao_hpa = next;
      this.syncSlidersFromState();
      this.handlers.onStateChanged(this.getState(), true);
    });

    this.rainPulseBtn.addEventListener('click', () => {
      this.handlers.onRainPulse();
    });

    this.rainResetBtn.addEventListener('click', () => {
      this.handlers.onRainReset();
    });

    this.continuousRainToggle.addEventListener('change', () => {
      this.state.chuva_continuo = this.continuousRainToggle.checked;
      this.handlers.onStateChanged(this.getState(), false);
    });

    // Presets agronômicos inspirados no Clima Safra
    document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.preset;
        if (preset === 'ideal') {
          this.state.temp_c = 24.5;
          this.state.umid_pct = 64;
          this.state.pressao_hpa = 1013.5;
          this.state.vento_kmh = 7.5;
          this.state.chuva_continuo = false;
        } else if (preset === 'drift') {
          this.state.temp_c = 36.5;
          this.state.umid_pct = 26;
          this.state.pressao_hpa = 1010.2;
          this.state.vento_kmh = 19.0;
          this.state.chuva_continuo = false;
        } else if (preset === 'storm') {
          this.state.temp_c = 21.0;
          this.state.umid_pct = 90;
          this.state.pressao_hpa = Math.max(960, Number((this.state.pressao_hpa - 3.2).toFixed(1)));
          this.state.vento_kmh = 44.0;
          this.state.chuva_continuo = true;
        }
        this.syncSlidersFromState();
        this.handlers.onStateChanged(this.getState(), true);
        if (preset === 'storm') {
          this.handlers.onRainPulse();
        }
      });
    });

    // Estação & MQTT
    this.applyStationBtn.addEventListener('click', () => {
      this.handlers.onStationIdApply(this.stationInput.value);
    });
    this.stationInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.handlers.onStationIdApply(this.stationInput.value);
      }
    });
    this.reconnectBtn.addEventListener('click', () => {
      this.handlers.onReconnectToggle();
    });

    // Atalhos de câmera 3D no HUD
    document.querySelectorAll<HTMLButtonElement>('[data-camera]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document
          .querySelectorAll<HTMLButtonElement>('[data-camera]')
          .forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.handlers.onCameraPreset(btn.dataset.camera as CameraPreset);
      });
    });

    this.clearLogsBtn.addEventListener('click', () => {
      this.logContainer.innerHTML = '';
    });
  }

  private syncSlidersFromState(): void {
    this.tempSlider.value = String(this.state.temp_c);
    this.humSlider.value = String(this.state.umid_pct);
    this.pressSlider.value = String(this.state.pressao_hpa);
    this.windSlider.value = String(this.state.vento_kmh);
    this.continuousRainToggle.checked = this.state.chuva_continuo;
    this.renderSliderLabels();
    this.setRainPulses(this.state.chuva_pulsos);
  }

  private renderSliderLabels(): void {
    this.tempValue.textContent = `${this.state.temp_c.toFixed(1)} °C`;
    this.humValue.textContent = `${this.state.umid_pct.toFixed(0)} %`;
    this.pressValue.textContent = `${this.state.pressao_hpa.toFixed(1)} hPa`;
    this.windValue.textContent = `${this.state.vento_kmh.toFixed(1)} km/h`;
    this.hudWindValue.textContent = `${this.state.vento_kmh.toFixed(1)} km/h`;
  }

  private inferSprayStatus(deltaT: number, windKmh: number): 'ADEQUADO' | 'ATENCAO' | 'INADEQUADO' {
    if (windKmh > 12 || deltaT > 10 || deltaT < 2) return 'INADEQUADO';
    if (windKmh < 3 || deltaT >= 8) return 'ATENCAO';
    return 'ADEQUADO';
  }
}
