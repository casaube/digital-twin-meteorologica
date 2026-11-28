/*
 * ============================================================================
 *  Clima Safra — Gêmeo Digital (Digital Twin) | Firmware ESP32 (Wokwi)
 * ============================================================================
 *  - Conecta ao Wi-Fi "Wokwi-GUEST" e ao broker MQTT público (HiveMQ :1883)
 *  - Assina `estacao/{STATION_ID}/sim/in` recebendo estímulos do Simulador 3D
 *  - Calcula Delta T (Stull 2011), Ponto de Orvalho (Magnus-Tetens), VPD (kPa)
 *    e detecta eventos críticos com paridade ao ThermodynamicsService do Clima Safra
 *  - Publica telemetria processada em `estacao/{STATION_ID}/sim/out`
 *  - Opcionalmente envia HTTP POST autenticado (`x-station-key`) para o endpoint
 *    `POST /v1/telemetry/ingest` do backend Clima Safra
 * ============================================================================
 */

#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <math.h>

// ============================================================================
//  CONFIGURAÇÕES PRINCIPAIS (EDITE AQUI)
// ============================================================================
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";

const char* MQTT_BROKER   = "broker.hivemq.com";
const uint16_t MQTT_PORT  = 1883;

// Deve corresponder exatamente ao "ID da estação" configurado no Simulador 3D
const char* STATION_ID    = "climasafra-01";

// Integração HTTP POST com o backend Clima Safra (POST /v1/telemetry/ingest)
// Mantenha `false` durante testes locais apenas com MQTT; altere para `true`
// quando apontar API_ENDPOINT e API_STATION_KEY para o seu servidor Clima Safra.
const bool  ENABLE_HTTP_POST          = false;
const char* API_ENDPOINT              = "https://seu-backend-climasafra.com/v1/telemetry/ingest";
const char* API_STATION_KEY           = "COLE_AQUI_SUA_X_STATION_KEY";
const unsigned long HTTP_MIN_INTERVAL_MS = 5000;

// Pinos de Hardware (correspondentes ao diagram.json)
const int PIN_LED_STATUS = 2; // LED Ciano: pisca a cada envio de telemetria
const int PIN_LED_ALERT  = 4; // LED Vermelho: acende em Evento Crítico

// ============================================================================
//  CLIENTES E ESTADO GLOBAL
// ============================================================================
WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

String topicSimIn;
String topicSimOut;

// Estado meteorológico acumulado
float chuvaAcumuladaMm       = 0.0f;
float chuvaPendenteHttpMm    = 0.0f;
long  ultimoContadorPulsos   = -1;
bool  possuiPressaoAnterior  = false;
float pressaoAnteriorHpa     = 1013.2f;

unsigned long ultimoReconnectMqttMs = 0;
unsigned long ultimoHttpPostMs      = 0;

// ============================================================================
//  MOTOR TERMODINÂMICO (PARIDADE COM CLIMA SAFRA ThermodynamicsService)
// ============================================================================
float arredondar(float valor, int casas) {
  float fator = powf(10.0f, static_cast<float>(casas));
  return roundf(valor * fator) / fator;
}

/**
 * Temperatura de Bulbo Úmido (Tw) pela equação empírica de Stull (2011).
 */
float calcularBulboUmidoStull(float tempC, float umidPct) {
  float rh = constrain(umidPct, 1.0f, 100.0f);
  float tw =
      tempC * atanf(0.151977f * sqrtf(rh + 8.313659f)) +
      atanf(tempC + rh) -
      atanf(rh - 1.676331f) +
      0.00391838f * powf(rh, 1.5f) * atanf(0.023101f * rh) -
      4.686035f;
  return arredondar(tw, 2);
}

/**
 * Delta T (ΔT = T_ar - T_bulbo_umido) em °C.
 */
float calcularDeltaT(float tempC, float umidPct) {
  float tw = calcularBulboUmidoStull(tempC, umidPct);
  float dt = tempC - tw;
  if (dt < 0.0f) dt = 0.0f;
  return arredondar(dt, 2);
}

/**
 * Ponto de Orvalho (Td) pela equação de Magnus-Tetens.
 */
float calcularPontoOrvalho(float tempC, float umidPct) {
  const float a = 17.27f;
  const float b = 237.7f;
  float rh = constrain(umidPct, 0.1f, 100.0f);
  float alpha = (a * tempC) / (b + tempC) + logf(rh / 100.0f);
  float td = (b * alpha) / (a - alpha);
  return arredondar(td, 2);
}

/**
 * Déficit de Pressão de Vapor (VPD) em kPa (equação de Tetens).
 */
float calcularVpdKpa(float tempC, float umidPct) {
  float rh = constrain(umidPct, 0.0f, 100.0f);
  float es = 0.61078f * expf((17.27f * tempC) / (tempC + 237.3f));
  float ea = es * (rh / 100.0f);
  float vpd = es - ea;
  if (vpd < 0.0f) vpd = 0.0f;
  return arredondar(vpd, 3);
}

/**
 * Classificação da janela de pulverização (Clima Safra).
 */
const char* classificarPulverizacao(float deltaT, float ventoKmh) {
  if (ventoKmh > 12.0f || deltaT > 10.0f || deltaT < 2.0f) {
    return "INADEQUADO";
  }
  if (ventoKmh < 3.0f || (deltaT >= 8.0f && deltaT <= 10.0f)) {
    return "ATENCAO";
  }
  return "ADEQUADO";
}

void piscarLedStatus(int vezes = 1, int duracaoMs = 90) {
  for (int i = 0; i < vezes; i++) {
    digitalWrite(PIN_LED_STATUS, HIGH);
    delay(duracaoMs);
    digitalWrite(PIN_LED_STATUS, LOW);
    if (i + 1 < vezes) delay(60);
  }
}

// ============================================================================
//  ENVIO HTTP POST PARA O BACKEND CLIMA SAFRA (`POST /v1/telemetry/ingest`)
// ============================================================================
bool enviarTelemetriaHttp(
    float tempC,
    float umidPct,
    float pressaoHpa,
    float ventoKmh,
    float precipitacaoIntervaloMm,
    bool eventoCritico) {
  if (!ENABLE_HTTP_POST) {
    return false;
  }

  unsigned long agora = millis();
  if (!eventoCritico && (agora - ultimoHttpPostMs < HTTP_MIN_INTERVAL_MS)) {
    return false;
  }

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[HTTP] Wi-Fi desconectado. Envio cancelado.");
    return false;
  }

  // Payload 100% compatível com IngestTelemetrySchema do Clima Safra
  JsonDocument httpDoc;
  httpDoc["tipoEnvio"]          = eventoCritico ? "EVENTO_CRITICO" : "PERIODICO_15M";
  httpDoc["temperaturaAr"]      = arredondar(tempC, 2);
  httpDoc["umidadeRelativa"]    = arredondar(umidPct, 1);
  httpDoc["pressaoAtmosferica"] = arredondar(pressaoHpa, 1);
  httpDoc["velocidadeVento"]    = arredondar(ventoKmh, 1);
  httpDoc["rajadaVento"]        = arredondar(min(300.0f, ventoKmh * 1.18f), 1);
  httpDoc["precipitacaoMm"]     = arredondar(precipitacaoIntervaloMm, 2);
  httpDoc["bateriaVolts"]       = 4.12f;
  httpDoc["tensaoPainelSolar"]  = 5.85f;
  httpDoc["nivelSinalRssi"]     = WiFi.RSSI();

  String body;
  serializeJson(httpDoc, body);

  HTTPClient http;
  String endpointStr(API_ENDPOINT);
  bool begun = false;

  WiFiClientSecure secureClient;
  WiFiClient plainClient;

  if (endpointStr.startsWith("https://")) {
    secureClient.setInsecure(); // Facilita testes no Wokwi sem bundle CA embarcado
    begun = http.begin(secureClient, endpointStr);
  } else {
    begun = http.begin(plainClient, endpointStr);
  }

  if (!begun) {
    Serial.println("[HTTP] Falha ao inicializar cliente HTTP.");
    return false;
  }

  http.setTimeout(5000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-station-key", API_STATION_KEY);

  int statusCode = http.POST(body);
  ultimoHttpPostMs = agora;

  if (statusCode >= 200 && statusCode < 300) {
    Serial.printf("[HTTP] POST %s -> %d OK\n", API_ENDPOINT, statusCode);
    chuvaPendenteHttpMm = 0.0f;
    http.end();
    return true;
  } else {
    Serial.printf("[HTTP] POST falhou (status=%d): %s\n", statusCode, http.errorToString(statusCode).c_str());
    http.end();
    return false;
  }
}

// ============================================================================
//  CALLBACK MQTT — RECEBE ESTÍMULOS DO SIMULADOR 3D (`estacao/{id}/sim/in`)
// ============================================================================
void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  JsonDocument inDoc;
  DeserializationError err = deserializeJson(inDoc, payload, length);
  if (err) {
    Serial.printf("[MQTT] Erro ao decodificar JSON em %s: %s\n", topic, err.c_str());
    return;
  }

  float tempC      = inDoc["temp_c"] | 25.0f;
  float umidPct    = inDoc["umid_pct"] | 60.0f;
  float pressaoHpa = inDoc["pressao_hpa"] | 1013.2f;
  float ventoKmh   = inDoc["vento_kmh"] | 0.0f;
  bool  resetChuva = inDoc["reset_chuva"] | false;

  // Acúmulo idempotente de precipitação (+0.25 mm por pulso da báscula)
  float chuvaIntervaloMm = 0.0f;
  if (resetChuva) {
    chuvaAcumuladaMm = 0.0f;
    chuvaPendenteHttpMm = 0.0f;
    ultimoContadorPulsos = 0;
  } else if (!inDoc["chuva_pulsos"].isNull()) {
    long pulsosRecebidos = inDoc["chuva_pulsos"].as<long>();
    if (ultimoContadorPulsos < 0) {
      // Primeira sincronização após boot
      ultimoContadorPulsos = pulsosRecebidos;
      chuvaAcumuladaMm = arredondar(pulsosRecebidos * 0.25f, 2);
      chuvaIntervaloMm = inDoc["chuva_pulso_mm"] | 0.0f;
    } else if (pulsosRecebidos > ultimoContadorPulsos) {
      long novosPulsos = pulsosRecebidos - ultimoContadorPulsos;
      chuvaIntervaloMm = arredondar(novosPulsos * 0.25f, 2);
      chuvaAcumuladaMm = arredondar(chuvaAcumuladaMm + chuvaIntervaloMm, 2);
      ultimoContadorPulsos = pulsosRecebidos;
    } else if (pulsosRecebidos < ultimoContadorPulsos) {
      // Simulador foi recarregado com contador menor
      ultimoContadorPulsos = pulsosRecebidos;
      chuvaAcumuladaMm = arredondar(pulsosRecebidos * 0.25f, 2);
    }
  } else {
    float pulsoDireto = inDoc["chuva_pulso_mm"] | 0.0f;
    if (pulsoDireto > 0.0f) {
      chuvaIntervaloMm = pulsoDireto;
      chuvaAcumuladaMm = arredondar(chuvaAcumuladaMm + pulsoDireto, 2);
    }
  }

  chuvaPendenteHttpMm = arredondar(chuvaPendenteHttpMm + chuvaIntervaloMm, 2);

  // Cálculos termodinâmicos
  float deltaT        = calcularDeltaT(tempC, umidPct);
  float pontoOrvalhoC = calcularPontoOrvalho(tempC, umidPct);
  float vpdKpa        = calcularVpdKpa(tempC, umidPct);
  const char* statusPulverizacao = classificarPulverizacao(deltaT, ventoKmh);

  // Detecção de Eventos Críticos (mesmas regras do Clima Safra)
  bool eventoChuva   = (chuvaIntervaloMm >= 0.2f);
  bool eventoRajada  = (ventoKmh >= 35.0f);
  bool eventoPressao = false;
  float quedaPressao = 0.0f;

  if (possuiPressaoAnterior) {
    quedaPressao = pressaoAnteriorHpa - pressaoHpa;
    if (quedaPressao >= 1.5f) {
      eventoPressao = true;
    }
  }
  pressaoAnteriorHpa = pressaoHpa;
  possuiPressaoAnterior = true;

  bool eventoCritico = eventoChuva || eventoRajada || eventoPressao;
  digitalWrite(PIN_LED_ALERT, eventoCritico ? HIGH : LOW);

  // Envio HTTP opcional para o backend Clima Safra
  bool httpEnviado = enviarTelemetriaHttp(
      tempC,
      umidPct,
      pressaoHpa,
      ventoKmh,
      chuvaPendenteHttpMm,
      eventoCritico);

  // Montagem do payload final `estacao/{id}/sim/out`
  JsonDocument outDoc;
  outDoc["station_id"]          = STATION_ID;
  outDoc["temp_c"]              = arredondar(tempC, 1);
  outDoc["umid_pct"]            = arredondar(umidPct, 1);
  outDoc["pressao_hpa"]         = arredondar(pressaoHpa, 1);
  outDoc["vento_kmh"]           = arredondar(ventoKmh, 1);
  outDoc["chuva_mm"]            = arredondar(chuvaAcumuladaMm, 2);
  outDoc["delta_t"]             = deltaT;
  outDoc["evento_critico"]      = eventoCritico;
  outDoc["pulverizacao_status"] = statusPulverizacao;
  outDoc["ponto_orvalho_c"]     = pontoOrvalhoC;
  outDoc["vpd_kpa"]             = vpdKpa;
  outDoc["http_post_enviado"]   = httpEnviado;
  outDoc["uptime_s"]            = millis() / 1000UL;

  JsonArray alertas = outDoc["alertas"].to<JsonArray>();
  if (eventoChuva) {
    alertas.add("CHUVAS_INICIADAS");
  }
  if (eventoRajada) {
    alertas.add("RAJADA_SEVERA");
  }
  if (eventoPressao) {
    alertas.add("QUEDA_BAROMETRICA");
  }

  char outBuffer[512];
  size_t outLen = serializeJson(outDoc, outBuffer, sizeof(outBuffer));

  bool publicado = mqttClient.publish(topicSimOut.c_str(), outBuffer, outLen);
  if (publicado) {
    piscarLedStatus(eventoCritico ? 2 : 1, 75);
    Serial.printf(
        "[TX %s] T=%.1fC UR=%.1f%% P=%.1fhPa V=%.1fkm/h Chuva=%.2fmm ΔT=%.2fC Critico=%s\n",
        topicSimOut.c_str(),
        tempC,
        umidPct,
        pressaoHpa,
        ventoKmh,
        chuvaAcumuladaMm,
        deltaT,
        eventoCritico ? "SIM" : "NAO");
  } else {
    Serial.println("[MQTT] Falha ao publicar em sim/out.");
  }
}

// ============================================================================
//  CONEXÃO WI-FI & MQTT
// ============================================================================
void conectarWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  Serial.printf("[WiFi] Conectando em %s", WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  while (WiFi.status() != WL_CONNECTED) {
    delay(350);
    Serial.print(".");
  }

  Serial.printf("\n[WiFi] Conectado! IP: %s | RSSI: %d dBm\n",
                WiFi.localIP().toString().c_str(),
                WiFi.RSSI());
}

void garantirConexaoMqtt() {
  if (mqttClient.connected()) return;

  unsigned long agora = millis();
  if (agora - ultimoReconnectMqttMs < 3000) return;
  ultimoReconnectMqttMs = agora;

  String clientId = "climasafra-esp32-" + String(STATION_ID) + "-" + String(random(1000, 9999));
  Serial.printf("[MQTT] Conectando em %s:%u como %s...\n", MQTT_BROKER, MQTT_PORT, clientId.c_str());

  if (mqttClient.connect(clientId.c_str())) {
    Serial.println("[MQTT] Conectado com sucesso!");
    mqttClient.subscribe(topicSimIn.c_str());
    Serial.printf("[MQTT] Assinado em: %s\n", topicSimIn.c_str());
    Serial.printf("[MQTT] Publicando em: %s\n", topicSimOut.c_str());
    piscarLedStatus(3, 60);
  } else {
    Serial.printf("[MQTT] Falha na conexão (rc=%d). Nova tentativa em 3s...\n", mqttClient.state());
  }
}

// ============================================================================
//  SETUP & LOOP
// ============================================================================
void setup() {
  Serial.begin(115200);
  delay(200);

  pinMode(PIN_LED_STATUS, OUTPUT);
  pinMode(PIN_LED_ALERT, OUTPUT);
  digitalWrite(PIN_LED_STATUS, LOW);
  digitalWrite(PIN_LED_ALERT, LOW);

  topicSimIn  = "estacao/" + String(STATION_ID) + "/sim/in";
  topicSimOut = "estacao/" + String(STATION_ID) + "/sim/out";

  Serial.println("\n====================================================");
  Serial.println("  Clima Safra — Mini Estação IoT (Gêmeo Digital)");
  Serial.println("====================================================");
  Serial.printf("  Estação ID   : %s\n", STATION_ID);
  Serial.printf("  HTTP POST    : %s\n", ENABLE_HTTP_POST ? "ATIVADO" : "DESATIVADO (modo teste MQTT)");
  Serial.println("====================================================\n");

  conectarWiFi();

  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setBufferSize(1024);
  mqttClient.setCallback(onMqttMessage);

  garantirConexaoMqtt();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    conectarWiFi();
  }

  if (!mqttClient.connected()) {
    garantirConexaoMqtt();
  } else {
    mqttClient.loop();
  }
}
