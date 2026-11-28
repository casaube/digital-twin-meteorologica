# Clima Safra — Gêmeo Digital (Digital Twin) da Mini Estação Meteorológica IoT

Projeto completo de **Gêmeo Digital** integrado ao ecossistema **Clima Safra**, composto por um **simulador 3D interativo na web** (`/web-simulator`) e o **firmware ESP32 para Wokwi** (`/wokwi`) conectados em tempo real via **MQTT (HiveMQ)**, com suporte nativo ao endpoint de ingestão do Clima Safra (`POST /v1/telemetry/ingest`).

---

## Arquitetura do Gêmeo Digital

```text
.
├── web-simulator/     # Aplicação Web 3D (Vite + TypeScript + Three.js + MQTT.js)
│   ├── index.html
│   ├── vercel.json
│   └── src/
│       ├── scene/     # Modelo 3D procedural (IP54, ESP32, solar, anemômetro, pluviômetro)
│       ├── mqtt/      # Cliente MQTT via WebSockets (wss://broker.hivemq.com:8884/mqtt)
│       └── ui/        # Painel de controles, telemetria sim/out e console em tempo real
├── wokwi/             # Firmware e circuito prontos para o simulador Wokwi
│   ├── sketch.ino     # ESP32 + PubSubClient + ArduinoJson + Stull ΔT + HTTP POST
│   ├── diagram.json   # ESP32 DevKit v4 + LED de status (GPIO 2) + LED crítico (GPIO 4)
│   └── libraries.txt  # Dependências do Wokwi
└── README.md
```

### Fluxo MQTT em Tempo Real

- **Broker público:** `broker.hivemq.com` (`wss://broker.hivemq.com:8884/mqtt` no navegador | TCP `1883` no ESP32)
- **`estacao/{id}/sim/in` (Web → ESP32):** Estímulos ambientais publicados com debounce (250 ms), em pulsos de chuva imediatos (`+0.25 mm`) e em heartbeat periódico a cada 5 segundos.
- **`estacao/{id}/sim/out` (ESP32 → Web):** Telemetria processada retornada pelo ESP32 contendo `temp_c`, `umid_pct`, `pressao_hpa`, `vento_kmh`, `chuva_mm`, `delta_t` (equação de Stull 2011), `evento_critico`, `alertas`, `pulverizacao_status`, `ponto_orvalho_c` e `vpd_kpa`.

---

## 1. Como Rodar o Simulador 3D (`/web-simulator`)

### Localmente

```bash
cd web-simulator
npm install
npm run dev
```

Abra o endereço exibido no terminal (padrão: `http://localhost:5173`).

### Deploy na Vercel

1. Importe este repositório (`casaube/digital-twin-meteorologica`) na **Vercel**.
2. Em **Root Directory**, selecione `web-simulator`.
3. O arquivo `vercel.json` já define `npm run build` e o diretório de saída `dist`. Clique em **Deploy**.

---

## 2. Como Subir os Arquivos no Wokwi (`/wokwi`)

1. Acesse [wokwi.com/projects/new/esp32](https://wokwi.com/projects/new/esp32).
2. Substitua o conteúdo de **`sketch.ino`** pelo arquivo `wokwi/sketch.ino`.
3. Abra a aba **`diagram.json`** e substitua pelo arquivo `wokwi/diagram.json`.
4. Crie (ou substitua) a aba **`libraries.txt`** (clicando no ícone `+` → *New file* → `libraries.txt`) e cole o conteúdo de `wokwi/libraries.txt`.
5. Verifique se a constante `STATION_ID` no topo de `sketch.ino` (padrão: `"climasafra-01"`) é **idêntica** ao campo **ID da estação** no Simulador 3D.
6. Clique em **Start Simulation (▶)** no Wokwi:
   - O Serial Monitor exibirá a conexão ao Wi-Fi `Wokwi-GUEST` e ao broker `broker.hivemq.com`.
   - Ao mover os sliders ou disparar pulsos de chuva no Simulador 3D, o LED ciano (`GPIO 2`) piscará no Wokwi, o ESP32 calculará o **Delta T** e devolverá o JSON em `estacao/{id}/sim/out`, atualizando instantaneamente os cards e o LED interno da placa ESP32 no modelo 3D.

---

## 3. Como Apontar o `API_ENDPOINT` para o Backend Clima Safra

O firmware já monta o payload no formato exato esperado pelo `IngestTelemetrySchema` do Clima Safra (`POST /v1/telemetry/ingest`, autenticado pelo cabeçalho `x-station-key`).

### Passo 1 — Provisionar a estação no Clima Safra

Com o backend do Clima Safra rodando (`npm run dev`), cadastre uma estação autenticada via JWT em `POST /v1/stations` e guarde a **`apiKey`** retornada na resposta (ela será enviada como `x-station-key`).

### Passo 2 — Expor o backend (se estiver rodando localmente)

Como o Wokwi executa na nuvem, ele precisa de uma URL pública (HTTPS ou HTTP) acessível pela internet. Se o Clima Safra estiver rodando em `http://localhost:3333`, exponha-o temporariamente com um túnel:

```bash
# Exemplo com Cloudflare Tunnel
cloudflared tunnel --url http://localhost:3333

# Ou com ngrok
ngrok http 3333
```

### Passo 3 — Configurar `sketch.ino`

No topo de `wokwi/sketch.ino`, ajuste as três constantes abaixo:

```cpp
const bool  ENABLE_HTTP_POST = true;
const char* API_ENDPOINT     = "https://SEU-DOMINIO-OU-TUNEL/v1/telemetry/ingest";
const char* API_STATION_KEY  = "COLE_AQUI_A_API_KEY_DA_ESTACAO";
```

Reinicie a simulação no Wokwi. A cada evento crítico ou intervalo mínimo (`HTTP_MIN_INTERVAL_MS`, padrão 5s), o ESP32 enviará o `HTTP POST` autenticado com `x-station-key` e exibirá o código `201 OK` no Serial Monitor, persistindo as leituras diretamente no PostgreSQL do Clima Safra.
