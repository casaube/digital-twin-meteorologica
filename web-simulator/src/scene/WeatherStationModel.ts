import * as THREE from 'three';
import { createEsp32PcbTexture, createSolarPanelTexture } from './textures';

/**
 * Modelo 3D procedural da Mini Estação Meteorológica IoT (Clima Safra).
 * Contém:
 * - Pedestal e mastro metálico galvanizado com braços horizontais
 * - Gabinete hermético IP54 com tampa frontal transparente expondo ESP32, sensores, bateria e LEDs
 * - Abrigo termométrico lateral (escudo de radiação)
 * - Painel solar inclinado no topo
 * - Anemômetro de 3 copos animado proporcionalmente à velocidade do vento
 * - Pluviômetro de báscula (funil + janela transparente + gangorra interna animada por pulso)
 */
export class WeatherStationModel {
  public readonly group = new THREE.Group();

  private anemometerRotor!: THREE.Group;
  private rainBucketPivot!: THREE.Group;
  private rainDropMesh!: THREE.Mesh;
  private rainSensorLedMat!: THREE.MeshStandardMaterial;

  private espStatusLedMat!: THREE.MeshStandardMaterial;
  private espStatusLight!: THREE.PointLight;
  private espAlertLedMat!: THREE.MeshStandardMaterial;

  // Estado cinemático
  private targetWindKmh = 8.0;
  private currentAngularVel = 0;

  // Animação do pluviômetro de báscula
  private bucketSide = -1; // alterna entre -1 e +1 a cada pulso
  private bucketCurrentAngle = -0.38;
  private bucketTargetAngle = -0.38;
  private bucketAngularVel = 0;
  private dropAnimProgress = 1; // 0..1 enquanto a gota cai no funil
  private rainSensorFlash = 0;

  // Feedback visual dos LEDs do ESP32 interno
  private espStatusFlash = 0;
  private criticalAlertActive = false;

  constructor() {
    this.buildPedestalAndMast();
    this.buildHermeticEnclosure();
    this.buildRadiationShield();
    this.buildSolarPanel();
    this.buildCrossArm();
    this.buildAnemometer();
    this.buildRainGauge();
  }

  public setWindSpeed(kmh: number): void {
    this.targetWindKmh = Math.max(0, kmh);
  }

  /**
   * Dispara uma animação completa de pulso de chuva (+0.25 mm):
   * gota caindo do funil + tombamento alternado da gangorra + flash do reed switch.
   */
  public triggerRainTip(): void {
    this.bucketSide *= -1;
    this.bucketTargetAngle = this.bucketSide * 0.38; // ±21.8°
    this.dropAnimProgress = 0;
    this.rainSensorFlash = 1.0;
  }

  /**
   * Pisca o LED interno do ESP32 indicando recepção/envio MQTT.
   */
  public pulseEspStatusLed(): void {
    this.espStatusFlash = 1.0;
  }

  /**
   * Ativa ou desativa o LED vermelho de evento crítico no ESP32 interno.
   */
  public setCriticalAlert(active: boolean): void {
    this.criticalAlertActive = active;
  }

  /**
   * Atualiza todas as animações físicas a cada frame.
   */
  public update(dt: number, elapsedTime: number): void {
    const safeDt = Math.min(dt, 0.05);

    // 1. Rotação do anemômetro proporcional à velocidade do vento (rad/s)
    // 0 km/h -> 0 rad/s | 10 km/h -> ~4.2 rad/s | 60 km/h -> ~25 rad/s
    const targetVel = this.targetWindKmh * 0.42;
    this.currentAngularVel += (targetVel - this.currentAngularVel) * Math.min(1, safeDt * 4.2);
    this.anemometerRotor.rotation.y -= this.currentAngularVel * safeDt;

    // 2. Dinâmica de mola amortecida da báscula do pluviômetro
    const stiffness = 135;
    const damping = 14;
    const force = (this.bucketTargetAngle - this.bucketCurrentAngle) * stiffness;
    this.bucketAngularVel += (force - this.bucketAngularVel * damping) * safeDt;
    this.bucketCurrentAngle += this.bucketAngularVel * safeDt;
    this.rainBucketPivot.rotation.z = this.bucketCurrentAngle;

    // 3. Animação da gota caindo do funil sobre a báscula
    if (this.dropAnimProgress < 1) {
      this.dropAnimProgress = Math.min(1, this.dropAnimProgress + safeDt * 3.8);
      this.rainDropMesh.visible = true;
      const startY = 2.66;
      const endY = 2.49;
      const t = this.dropAnimProgress * this.dropAnimProgress; // gravidade
      this.rainDropMesh.position.y = THREE.MathUtils.lerp(startY, endY, t);
      const scale = 1 - Math.abs(this.dropAnimProgress - 0.5) * 0.4;
      this.rainDropMesh.scale.set(scale, scale * 1.35, scale);
    } else {
      this.rainDropMesh.visible = false;
    }

    // 4. Flash do sensor reed-switch do pluviômetro
    if (this.rainSensorFlash > 0) {
      this.rainSensorFlash = Math.max(0, this.rainSensorFlash - safeDt * 2.8);
      this.rainSensorLedMat.emissiveIntensity = 0.25 + this.rainSensorFlash * 3.2;
    }

    // 5. LED de status do ESP32 interno (pisca no pulso + respiração sutil quando ocioso)
    if (this.espStatusFlash > 0) {
      this.espStatusFlash = Math.max(0, this.espStatusFlash - safeDt * 2.4);
    }
    const idlePulse = 0.45 + 0.25 * Math.sin(elapsedTime * 3.2);
    const statusIntensity = idlePulse + this.espStatusFlash * 4.0;
    this.espStatusLedMat.emissiveIntensity = statusIntensity;
    this.espStatusLight.intensity = 0.2 + this.espStatusFlash * 1.4;

    // 6. LED vermelho de alerta crítico do ESP32 interno
    if (this.criticalAlertActive) {
      const alertBlink = 0.5 + 0.5 * Math.sin(elapsedTime * 9.0);
      this.espAlertLedMat.emissiveIntensity = 0.8 + alertBlink * 3.2;
    } else {
      this.espAlertLedMat.emissiveIntensity = 0.08;
    }
  }

  private buildPedestalAndMast(): void {
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x1c252d,
      roughness: 0.88,
      metalness: 0.08,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x64748b,
      roughness: 0.35,
      metalness: 0.82,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.45,
      metalness: 0.72,
    });

    // Sapata de concreto chanfrada
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.46, 0.22, 8), concreteMat);
    plinth.position.y = 0.11;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    this.group.add(plinth);

    // Flange metálica com 4 parafusos
    const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.04, 24), darkMetalMat);
    flange.position.y = 0.24;
    flange.castShadow = true;
    this.group.add(flange);

    for (let i = 0; i < 4; i++) {
      const angle = (i * Math.PI) / 2 + Math.PI / 4;
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.035, 6), steelMat);
      bolt.position.set(Math.cos(angle) * 0.14, 0.27, Math.sin(angle) * 0.14);
      this.group.add(bolt);
    }

    // Mastro galvanizado principal
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.056, 2.65, 24), steelMat);
    mast.position.y = 1.56;
    mast.castShadow = true;
    mast.receiveShadow = true;
    this.group.add(mast);

    // Colar decorativo de fixação superior
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.09, 20), darkMetalMat);
    cap.position.y = 2.86;
    this.group.add(cap);
  }

  private buildHermeticEnclosure(): void {
    const enclosureGroup = new THREE.Group();
    enclosureGroup.position.set(0, 1.5, 0.2);

    const boxW = 0.78;
    const boxH = 0.94;
    const boxD = 0.34;
    const wallT = 0.038;

    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x1b2530,
      roughness: 0.48,
      metalness: 0.22,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x0f1720,
      roughness: 0.4,
      metalness: 0.45,
    });
    const gasketMat = new THREE.MeshStandardMaterial({
      color: 0x10b981,
      roughness: 0.6,
      metalness: 0.1,
      emissive: 0x064e3b,
      emissiveIntensity: 0.35,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.3,
      metalness: 0.85,
    });

    // Abraçadeiras traseiras prendendo o gabinete ao mastro
    for (const yOff of [-0.3, 0.3]) {
      const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.14), trimMat);
      bracket.position.set(0, yOff, -boxD / 2 - 0.07);
      bracket.castShadow = true;
      enclosureGroup.add(bracket);
    }

    // Parede traseira do gabinete
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(boxW, boxH, wallT), housingMat);
    backWall.position.z = -boxD / 2 + wallT / 2;
    backWall.castShadow = true;
    backWall.receiveShadow = true;
    enclosureGroup.add(backWall);

    // Paredes laterais, topo e fundo (formando a cavidade interna visível)
    const leftWall = new THREE.Mesh(new THREE.BoxGeometry(wallT, boxH, boxD), housingMat);
    leftWall.position.x = -boxW / 2 + wallT / 2;
    leftWall.castShadow = true;
    enclosureGroup.add(leftWall);

    const rightWall = new THREE.Mesh(new THREE.BoxGeometry(wallT, boxH, boxD), housingMat);
    rightWall.position.x = boxW / 2 - wallT / 2;
    rightWall.castShadow = true;
    enclosureGroup.add(rightWall);

    const topWall = new THREE.Mesh(new THREE.BoxGeometry(boxW, wallT, boxD), housingMat);
    topWall.position.y = boxH / 2 - wallT / 2;
    topWall.castShadow = true;
    enclosureGroup.add(topWall);

    const bottomWall = new THREE.Mesh(new THREE.BoxGeometry(boxW, wallT, boxD), housingMat);
    bottomWall.position.y = -boxH / 2 + wallT / 2;
    bottomWall.castShadow = true;
    enclosureGroup.add(bottomWall);

    // Borracha de vedação IP54 em verde esmeralda contornando a borda frontal
    const gasketFrameThickness = 0.016;
    const gasketTop = new THREE.Mesh(
      new THREE.BoxGeometry(boxW - 0.02, gasketFrameThickness, 0.018),
      gasketMat
    );
    gasketTop.position.set(0, boxH / 2 - 0.019, boxD / 2 + 0.004);
    enclosureGroup.add(gasketTop);

    const gasketBottom = gasketTop.clone();
    gasketBottom.position.y = -boxH / 2 + 0.019;
    enclosureGroup.add(gasketBottom);

    const gasketLeft = new THREE.Mesh(
      new THREE.BoxGeometry(gasketFrameThickness, boxH - 0.02, 0.018),
      gasketMat
    );
    gasketLeft.position.set(-boxW / 2 + 0.019, 0, boxD / 2 + 0.004);
    enclosureGroup.add(gasketLeft);

    const gasketRight = gasketLeft.clone();
    gasketRight.position.x = boxW / 2 - 0.019;
    enclosureGroup.add(gasketRight);

    // Dobradiças à esquerda e travas metálicas à direita
    for (const yOff of [-0.26, 0.26]) {
      const hinge = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.09, 12), trimMat);
      hinge.position.set(-boxW / 2 - 0.012, yOff, boxD / 2 - 0.02);
      enclosureGroup.add(hinge);

      const latch = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.11, 0.065), steelMat);
      latch.position.set(boxW / 2 + 0.014, yOff, boxD / 2 - 0.01);
      enclosureGroup.add(latch);
    }

    // 3 Prensa-cabos IP54 na base do gabinete
    for (const xOff of [-0.2, 0, 0.2]) {
      const gland = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.022, 0.08, 12), trimMat);
      gland.position.set(xOff, -boxH / 2 - 0.035, 0.0);
      enclosureGroup.add(gland);
    }

    // Chapa interna de montagem (backplate)
    const backplate = new THREE.Mesh(
      new THREE.BoxGeometry(boxW - 0.12, boxH - 0.12, 0.014),
      new THREE.MeshStandardMaterial({ color: 0x263442, roughness: 0.5, metalness: 0.65 })
    );
    backplate.position.set(0, 0, -boxD / 2 + wallT + 0.018);
    enclosureGroup.add(backplate);

    const innerZ = -boxD / 2 + wallT + 0.035;

    // === PLACA ESP32 DEVKIT V4 INTERNA ===
    const espGroup = new THREE.Group();
    espGroup.position.set(-0.14, 0.08, innerZ + 0.02);

    const espPcbTex = createEsp32PcbTexture();
    const espPcb = new THREE.Mesh(
      new THREE.BoxGeometry(0.25, 0.48, 0.018),
      new THREE.MeshStandardMaterial({ map: espPcbTex, roughness: 0.55, metalness: 0.15 })
    );
    espGroup.add(espPcb);

    // Blindagem metálica do módulo ESP-WROOM-32
    const rfCan = new THREE.Mesh(
      new THREE.BoxGeometry(0.15, 0.17, 0.028),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.25, metalness: 0.92 })
    );
    rfCan.position.set(0, 0.09, 0.02);
    espGroup.add(rfCan);

    // Porta Micro-USB na base do ESP32
    const usbPort = new THREE.Mesh(
      new THREE.BoxGeometry(0.068, 0.04, 0.024),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.9 })
    );
    usbPort.position.set(0, -0.225, 0.018);
    espGroup.add(usbPort);

    // Botões táteis EN e BOOT
    for (const bx of [-0.055, 0.055]) {
      const btn = new THREE.Mesh(
        new THREE.BoxGeometry(0.022, 0.022, 0.018),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.4, metalness: 0.5 })
      );
      btn.position.set(bx, -0.17, 0.016);
      espGroup.add(btn);
    }

    // Fileiras de pinos header pretos
    for (const hx of [-0.105, 0.105]) {
      const header = new THREE.Mesh(
        new THREE.BoxGeometry(0.02, 0.4, 0.032),
        new THREE.MeshStandardMaterial({ color: 0x090d12, roughness: 0.7 })
      );
      header.position.set(hx, 0, 0.022);
      espGroup.add(header);
    }

    // LED de Status MQTT (Ciano/Esmeralda emissivo)
    this.espStatusLedMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x10b981,
      emissiveIntensity: 1.0,
      roughness: 0.2,
    });
    const statusLed = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 12), this.espStatusLedMat);
    statusLed.position.set(0.045, -0.09, 0.022);
    espGroup.add(statusLed);

    // LED de Evento Crítico (Vermelho emissivo)
    this.espAlertLedMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xef4444,
      emissiveIntensity: 0.1,
      roughness: 0.2,
    });
    const alertLed = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 12), this.espAlertLedMat);
    alertLed.position.set(-0.045, -0.09, 0.022);
    espGroup.add(alertLed);

    // Luz pontual sutil dentro do gabinete para realçar a eletrônica ao piscar
    this.espStatusLight = new THREE.PointLight(0x10b981, 0.3, 0.9);
    this.espStatusLight.position.set(0.04, -0.06, 0.12);
    espGroup.add(this.espStatusLight);

    enclosureGroup.add(espGroup);

    // === MÓDULO SENSOR ATMOSFÉRICO (BME280 / SHT31) ===
    const sensorBoard = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.14, 0.016),
      new THREE.MeshStandardMaterial({ color: 0x3b2f63, roughness: 0.45, metalness: 0.25 })
    );
    sensorBoard.position.set(0.18, 0.23, innerZ + 0.018);
    enclosureGroup.add(sensorBoard);

    const sensorCap = new THREE.Mesh(
      new THREE.BoxGeometry(0.042, 0.042, 0.018),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.2, metalness: 0.92 })
    );
    sensorCap.position.set(0.18, 0.23, innerZ + 0.032);
    enclosureGroup.add(sensorCap);

    // === CONTROLADOR DE CARGA SOLAR MPPT ===
    const chargerBoard = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 0.14, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x065f46, roughness: 0.45, metalness: 0.2 })
    );
    chargerBoard.position.set(0.18, 0.0, innerZ + 0.02);
    enclosureGroup.add(chargerBoard);

    const chargeLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.011, 10, 10),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xf59e0b,
        emissiveIntensity: 1.5,
      })
    );
    chargeLed.position.set(0.23, 0.03, innerZ + 0.036);
    enclosureGroup.add(chargeLed);

    // === BATERIA LI-ION 18650 DUPLA ===
    const battHolder = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.16, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x0d131a, roughness: 0.7 })
    );
    battHolder.position.set(0.02, -0.27, innerZ + 0.045);
    enclosureGroup.add(battHolder);

    const cellMat = new THREE.MeshStandardMaterial({
      color: 0x0891b2,
      roughness: 0.35,
      metalness: 0.35,
    });
    for (const cy of [-0.24, -0.3]) {
      const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.48, 16), cellMat);
      cell.rotation.z = Math.PI / 2;
      cell.position.set(0.02, cy, innerZ + 0.055);
      enclosureGroup.add(cell);
    }

    // === CABEAMENTO / JUMPERS INTERNOS ===
    this.addJumperWire(
      enclosureGroup,
      [
        new THREE.Vector3(-0.03, 0.21, innerZ + 0.035),
        new THREE.Vector3(0.06, 0.25, innerZ + 0.065),
        new THREE.Vector3(0.12, 0.23, innerZ + 0.032),
      ],
      0x06b6d4
    );
    this.addJumperWire(
      enclosureGroup,
      [
        new THREE.Vector3(-0.03, 0.16, innerZ + 0.035),
        new THREE.Vector3(0.06, 0.19, innerZ + 0.06),
        new THREE.Vector3(0.12, 0.2, innerZ + 0.032),
      ],
      0x10b981
    );
    this.addJumperWire(
      enclosureGroup,
      [
        new THREE.Vector3(-0.03, 0.02, innerZ + 0.035),
        new THREE.Vector3(0.06, 0.0, innerZ + 0.062),
        new THREE.Vector3(0.11, 0.0, innerZ + 0.032),
      ],
      0xef4444
    );
    this.addJumperWire(
      enclosureGroup,
      [
        new THREE.Vector3(0.22, -0.06, innerZ + 0.035),
        new THREE.Vector3(0.26, -0.15, innerZ + 0.068),
        new THREE.Vector3(0.22, -0.23, innerZ + 0.065),
      ],
      0xf59e0b
    );

    // === TAMPA FRONTAL TRANSPARENTE (POLICARBONATO IP54) ===
    const lidZ = boxD / 2 + 0.018;
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xcffafe,
      transparent: true,
      opacity: 0.18,
      roughness: 0.08,
      metalness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      reflectivity: 0.9,
      depthWrite: false,
    });
    const frontGlass = new THREE.Mesh(
      new THREE.BoxGeometry(boxW - 0.04, boxH - 0.04, 0.014),
      glassMat
    );
    frontGlass.position.z = lidZ;
    enclosureGroup.add(frontGlass);

    // Moldura fina da tampa transparente para dar leitura nítida da porta
    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.35,
      metalness: 0.6,
    });
    const bw = 0.024;
    const topBezel = new THREE.Mesh(new THREE.BoxGeometry(boxW, bw, 0.022), bezelMat);
    topBezel.position.set(0, boxH / 2 - bw / 2, lidZ);
    enclosureGroup.add(topBezel);

    const botBezel = topBezel.clone();
    botBezel.position.y = -boxH / 2 + bw / 2;
    enclosureGroup.add(botBezel);

    const leftBezel = new THREE.Mesh(new THREE.BoxGeometry(bw, boxH, 0.022), bezelMat);
    leftBezel.position.set(-boxW / 2 + bw / 2, 0, lidZ);
    enclosureGroup.add(leftBezel);

    const rightBezel = leftBezel.clone();
    rightBezel.position.x = boxW / 2 - bw / 2;
    enclosureGroup.add(rightBezel);

    this.group.add(enclosureGroup);
  }

  private addJumperWire(parent: THREE.Group, points: THREE.Vector3[], color: number): void {
    const curve = new THREE.CatmullRomCurve3(points);
    const geometry = new THREE.TubeGeometry(curve, 16, 0.0055, 8, false);
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.55 });
    parent.add(new THREE.Mesh(geometry, material));
  }

  private buildRadiationShield(): void {
    const shieldGroup = new THREE.Group();
    shieldGroup.position.set(-0.56, 1.54, 0.06);

    const armMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.45,
      metalness: 0.7,
    });
    const plateMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.38,
      metalness: 0.12,
    });

    // Suporte lateral saindo do mastro
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.036, 0.036), armMat);
    arm.position.set(0.28, 0.14, -0.06);
    shieldGroup.add(arm);

    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 12), armMat);
    rod.position.y = 0;
    shieldGroup.add(rod);

    // 6 pratos empilhados do abrigo termométrico
    for (let i = 0; i < 6; i++) {
      const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.115, 0.016, 20), plateMat);
      plate.position.y = -0.11 + i * 0.044;
      plate.castShadow = true;
      shieldGroup.add(plate);
    }

    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.115, 0.028, 20), plateMat);
    topCap.position.y = 0.15;
    shieldGroup.add(topCap);

    this.group.add(shieldGroup);
  }

  private buildSolarPanel(): void {
    const solarAssembly = new THREE.Group();
    solarAssembly.position.set(0, 2.98, 0.04);
    solarAssembly.rotation.x = THREE.MathUtils.degToRad(26);

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.32,
      metalness: 0.85,
    });
    const backMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.7,
      metalness: 0.2,
    });
    const panelTex = createSolarPanelTexture();
    const cellMat = new THREE.MeshStandardMaterial({
      map: panelTex,
      roughness: 0.18,
      metalness: 0.35,
    });

    const w = 1.12;
    const d = 0.76;
    const h = 0.036;

    // Moldura de alumínio
    const frame = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), frameMat);
    frame.castShadow = true;
    frame.receiveShadow = true;
    solarAssembly.add(frame);

    // Superfície fotovoltaica com textura monocristalina
    const cells = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.06, d - 0.06), cellMat);
    cells.rotation.x = -Math.PI / 2;
    cells.position.y = h / 2 + 0.002;
    solarAssembly.add(cells);

    // Caixa de junção traseira
    const jBox = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.04, 0.14), backMat);
    jBox.position.set(0, -h / 2 - 0.02, -0.08);
    solarAssembly.add(jBox);

    // Suporte articulado ao mastro
    const mount = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.14), backMat);
    mount.position.set(0, -0.1, -0.02);
    solarAssembly.add(mount);

    this.group.add(solarAssembly);

    // Cabo de alimentação descendo do painel solar ao gabinete
    const powerCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.05, 2.88, -0.02),
      new THREE.Vector3(0.12, 2.52, -0.04),
      new THREE.Vector3(0.09, 2.15, 0.08),
      new THREE.Vector3(0.04, 1.98, 0.18),
    ]);
    const powerCable = new THREE.Mesh(
      new THREE.TubeGeometry(powerCurve, 20, 0.011, 8, false),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.7 })
    );
    this.group.add(powerCable);
  }

  private buildCrossArm(): void {
    const armMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      roughness: 0.38,
      metalness: 0.78,
    });
    const clampMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.5,
      metalness: 0.6,
    });

    // Barra horizontal transversal suportando anemômetro (esquerda) e pluviômetro (direita)
    const crossBar = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 1.94, 16), armMat);
    crossBar.rotation.z = Math.PI / 2;
    crossBar.position.set(0, 2.34, 0);
    crossBar.castShadow = true;
    this.group.add(crossBar);

    const centerClamp = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.11, 0.15), clampMat);
    centerClamp.position.set(0, 2.34, 0);
    this.group.add(centerClamp);
  }

  private buildAnemometer(): void {
    const baseGroup = new THREE.Group();
    baseGroup.position.set(-0.92, 2.34, 0);

    const housingMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.4,
      metalness: 0.65,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.25,
      metalness: 0.9,
    });
    const cupDarkMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.35,
      metalness: 0.45,
      side: THREE.DoubleSide,
    });
    const cupAccentMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x083344,
      emissiveIntensity: 0.4,
      roughness: 0.3,
      metalness: 0.35,
      side: THREE.DoubleSide,
    });

    // Corpo fixo com rolamento
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.052, 0.24, 16), housingMat);
    collar.position.y = 0.12;
    collar.castShadow = true;
    baseGroup.add(collar);

    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.12, 12), steelMat);
    shaft.position.y = 0.28;
    baseGroup.add(shaft);

    // Rotor giratório com 3 copos a 120°
    this.anemometerRotor = new THREE.Group();
    this.anemometerRotor.position.y = 0.33;

    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.055, 18), housingMat);
    hub.castShadow = true;
    this.anemometerRotor.add(hub);

    const hubCap = new THREE.Mesh(
      new THREE.SphereGeometry(0.046, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2),
      cupAccentMat
    );
    hubCap.position.y = 0.025;
    this.anemometerRotor.add(hubCap);

    for (let i = 0; i < 3; i++) {
      const armGroup = new THREE.Group();
      armGroup.rotation.y = (i * Math.PI * 2) / 3;

      // Haste horizontal
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.27, 10), steelMat);
      arm.rotation.z = Math.PI / 2;
      arm.position.x = 0.15;
      arm.castShadow = true;
      armGroup.add(arm);

      // Copo hemisférico (1 copo em ciano para referência visual clara da velocidade de rotação)
      const cupMat = i === 0 ? cupAccentMat : cupDarkMat;
      const cup = new THREE.Mesh(
        new THREE.SphereGeometry(0.075, 20, 14, 0, Math.PI),
        cupMat
      );
      cup.position.set(0.28, 0, 0);
      cup.rotation.y = Math.PI;
      cup.castShadow = true;
      armGroup.add(cup);

      this.anemometerRotor.add(armGroup);
    }

    baseGroup.add(this.anemometerRotor);
    this.group.add(baseGroup);
  }

  private buildRainGauge(): void {
    const gaugeGroup = new THREE.Group();
    gaugeGroup.position.set(0.92, 2.34, 0);

    const bodyDarkMat = new THREE.MeshStandardMaterial({
      color: 0x16202a,
      roughness: 0.42,
      metalness: 0.55,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.3,
      metalness: 0.85,
    });
    const clearWallMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.2,
      roughness: 0.08,
      metalness: 0.05,
      clearcoat: 1.0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const bucketMetalMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.28,
      metalness: 0.8,
    });
    const bucketDividerMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x083344,
      emissiveIntensity: 0.45,
      roughness: 0.3,
      metalness: 0.4,
    });

    // Plataforma inferior do pluviômetro
    const basePlate = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.22, 0.05, 28), bodyDarkMat);
    basePlate.position.y = 0.025;
    basePlate.castShadow = true;
    gaugeGroup.add(basePlate);

    // Cilindro transparente de inspeção (permite ver claramente a báscula interna)
    const housingWall = new THREE.Mesh(
      new THREE.CylinderGeometry(0.23, 0.23, 0.36, 32, 1, true),
      clearWallMat
    );
    housingWall.position.y = 0.23;
    gaugeGroup.add(housingWall);

    // Semicilindro traseiro escuro interno para dar alto contraste visual à gangorra
    const rearBaffle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.222, 0.222, 0.34, 24, 1, true, Math.PI * 0.72, Math.PI * 0.56),
      new THREE.MeshStandardMaterial({
        color: 0x0b1218,
        roughness: 0.75,
        side: THREE.DoubleSide,
      })
    );
    rearBaffle.position.y = 0.23;
    gaugeGroup.add(rearBaffle);

    // Colar superior e funil coletor
    const topRing = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.015, 12, 32), rimMat);
    topRing.rotation.x = Math.PI / 2;
    topRing.position.y = 0.41;
    gaugeGroup.add(topRing);

    const funnel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.232, 0.026, 0.17, 28, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        roughness: 0.35,
        metalness: 0.55,
        side: THREE.DoubleSide,
      })
    );
    funnel.position.y = 0.49;
    funnel.castShadow = true;
    gaugeGroup.add(funnel);

    // Borda superior do funil em anel metálico
    const funnelLip = new THREE.Mesh(new THREE.TorusGeometry(0.234, 0.012, 12, 32), rimMat);
    funnelLip.rotation.x = Math.PI / 2;
    funnelLip.position.y = 0.575;
    gaugeGroup.add(funnelLip);

    // Bico gotejador central
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.016, 0.06, 14), rimMat);
    nozzle.position.y = 0.38;
    gaugeGroup.add(nozzle);

    // Suportes do eixo da báscula + reed-switch
    for (const zOff of [-0.07, 0.07]) {
      const stand = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.12, 0.016), bodyDarkMat);
      stand.position.set(0, 0.1, zOff);
      gaugeGroup.add(stand);
    }

    // Sensor Reed-Switch abaixo do pivô com LED ciano de detecção de pulso
    this.rainSensorLedMat = new THREE.MeshStandardMaterial({
      color: 0x10b981,
      emissive: 0x06b6d4,
      emissiveIntensity: 0.25,
      roughness: 0.2,
    });
    const reedLed = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 12), this.rainSensorLedMat);
    reedLed.position.set(0, 0.07, 0.085);
    gaugeGroup.add(reedLed);

    // === GANGORRA / BÁSCULA INTERNA ARTICULADA ===
    this.rainBucketPivot = new THREE.Group();
    this.rainBucketPivot.position.set(0, 0.155, 0);
    this.rainBucketPivot.rotation.z = this.bucketCurrentAngle;

    // Eixo pivô central
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.17, 12), rimMat);
    axle.rotation.x = Math.PI / 2;
    this.rainBucketPivot.add(axle);

    // Base em V da gangorra (duas pás inclinadas)
    const leftFloor = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.012, 0.11), bucketMetalMat);
    leftFloor.position.set(-0.075, 0.015, 0);
    leftFloor.rotation.z = 0.16;
    this.rainBucketPivot.add(leftFloor);

    const rightFloor = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.012, 0.11), bucketMetalMat);
    rightFloor.position.set(0.075, 0.015, 0);
    rightFloor.rotation.z = -0.16;
    this.rainBucketPivot.add(rightFloor);

    // Paredes laterais (frente e fundo) da báscula
    for (const zOff of [-0.055, 0.055]) {
      const sideGuard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.075, 0.008), bucketMetalMat);
      sideGuard.position.set(0, 0.045, zOff);
      this.rainBucketPivot.add(sideGuard);
    }

    // Divisória central destacada em ciano (divide os dois reservatórios de 0.25 mm)
    const divider = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.105, 0.115), bucketDividerMat);
    divider.position.set(0, 0.06, 0);
    this.rainBucketPivot.add(divider);

    gaugeGroup.add(this.rainBucketPivot);
    this.group.add(gaugeGroup);

    // Gota animada (em coordenadas do grupo principal, alinhada ao eixo do pluviômetro)
    this.rainDropMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.022, 12, 12),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.9,
        roughness: 0.1,
      })
    );
    this.rainDropMesh.position.set(0.92, 2.66, 0);
    this.rainDropMesh.visible = false;
    this.group.add(this.rainDropMesh);
  }
}
