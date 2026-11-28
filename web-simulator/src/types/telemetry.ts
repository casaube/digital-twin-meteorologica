export type MqttConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export type SprayStatus = 'ADEQUADO' | 'ATENCAO' | 'INADEQUADO';

export type CameraPreset = 'overview' | 'enclosure' | 'rain' | 'anemometer';

export interface SimulationInputState {
  temp_c: number;
  umid_pct: number;
  pressao_hpa: number;
  vento_kmh: number;
  chuva_pulsos: number;
  chuva_continuo: boolean;
}

/**
 * Payload publicado pelo Simulador 3D em `estacao/{id}/sim/in`
 */
export interface MqttSimInPayload {
  temp_c: number;
  umid_pct: number;
  pressao_hpa: number;
  vento_kmh: number;
  chuva_pulsos: number;
  chuva_pulso_mm: number;
  reset_chuva: boolean;
  timestamp_ms: number;
}

/**
 * Payload processado retornado pelo ESP32 (Wokwi) em `estacao/{id}/sim/out`
 */
export interface MqttSimOutPayload {
  station_id?: string;
  temp_c: number;
  umid_pct: number;
  pressao_hpa: number;
  vento_kmh: number;
  chuva_mm: number;
  delta_t: number;
  evento_critico: boolean;
  alertas?: string[];
  pulverizacao_status?: SprayStatus;
  ponto_orvalho_c?: number;
  vpd_kpa?: number;
  http_post_enviado?: boolean;
  uptime_s?: number;
}

export type LogLevel = 'tx' | 'rx' | 'sys' | 'alert' | 'err';

export interface ConsoleLogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
}
