import './styles/main.css';
import { MqttClientService } from './mqtt/MqttClientService';
import { StationScene } from './scene/StationScene';
import type { SimulationInputState } from './types/telemetry';
import { ControlPanel } from './ui/ControlPanel';

const DEFAULT_STATION_ID = 'climasafra-01';
const CONTINUOUS_RAIN_INTERVAL_MS = 1650;

const initialState: SimulationInputState = {
  temp_c: 26.5,
  umid_pct: 60,
  pressao_hpa: 1013.2,
  vento_kmh: 8.0,
  chuva_pulsos: 0,
  chuva_continuo: false,
};

function bootstrap(): void {
  const viewport = document.getElementById('viewport-3d');
  if (!viewport) {
    throw new Error('Elemento #viewport-3d não encontrado.');
  }

  const scene = new StationScene(viewport);
  scene.setWindSpeed(initialState.vento_kmh);

  let rainIntervalId: number | null = null;
  let currentPulses = 0;

  const stopContinuousRainLoop = () => {
    if (rainIntervalId !== null) {
      window.clearInterval(rainIntervalId);
      rainIntervalId = null;
    }
  };

  let mqttService: MqttClientService;

  const triggerRainPulse = (sourceLabel = 'pulso manual') => {
    currentPulses += 1;
    panel.setRainPulses(currentPulses);
    scene.triggerRainPulse();
    mqttService.publishNow(0.25, false, sourceLabel);
  };

  const panel = new ControlPanel(initialState, {
    onStateChanged: (nextState, immediate = false) => {
      scene.setWindSpeed(nextState.vento_kmh);
      scene.setContinuousRain(nextState.chuva_continuo);

      if (nextState.chuva_continuo && rainIntervalId === null) {
        panel.appendLog('sys', 'Chuva contínua ativada (+0.25 mm a cada 1.65s).');
        rainIntervalId = window.setInterval(() => {
          triggerRainPulse('chuva contínua');
        }, CONTINUOUS_RAIN_INTERVAL_MS);
      } else if (!nextState.chuva_continuo && rainIntervalId !== null) {
        stopContinuousRainLoop();
        panel.appendLog('sys', 'Chuva contínua desativada.');
      }

      if (immediate) {
        mqttService.publishNow(0, false, 'cenário rápido');
      } else {
        mqttService.schedulePublish();
      }
    },

    onRainPulse: () => {
      triggerRainPulse('pulso +0.25mm');
    },

    onRainReset: () => {
      currentPulses = 0;
      panel.setRainPulses(0);
      mqttService.publishNow(0, true, 'reset chuva');
    },

    onStationIdApply: (rawId) => {
      const normalized = mqttService.setStationId(rawId);
      panel.updateTopics(mqttService.getTopicIn(), mqttService.getTopicOut(), normalized);
    },

    onReconnectToggle: () => {
      if (mqttService.getStatus() === 'connected') {
        mqttService.disconnect(true);
      } else {
        mqttService.connect();
      }
    },

    onCameraPreset: (preset) => {
      scene.setCameraPreset(preset);
    },
  });

  mqttService = new MqttClientService(DEFAULT_STATION_ID, {
    onStatusChange: (status) => {
      panel.updateConnectionStatus(status);
    },
    onTelemetryReceived: (payload, rawJson) => {
      panel.renderEspTelemetry(payload, rawJson);
      scene.station.pulseEspStatusLed();
      scene.station.setCriticalAlert(Boolean(payload.evento_critico));
    },
    onLog: (level, message) => {
      panel.appendLog(level, message);
    },
    getState: () => ({
      ...panel.getState(),
      chuva_pulsos: currentPulses,
    }),
  });

  panel.updateTopics(
    mqttService.getTopicIn(),
    mqttService.getTopicOut(),
    mqttService.getStationId()
  );
  mqttService.connect();

  window.addEventListener('beforeunload', () => {
    stopContinuousRainLoop();
    mqttService.disconnect(false);
    scene.dispose();
  });
}

bootstrap();
