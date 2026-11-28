import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CameraPreset } from '../types/telemetry';
import { createGroundGridTexture } from './textures';
import { WeatherStationModel } from './WeatherStationModel';

interface CameraTargetPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

const CAMERA_PRESETS: Record<CameraPreset, CameraTargetPose> = {
  overview: {
    position: new THREE.Vector3(2.85, 2.55, 3.85),
    target: new THREE.Vector3(0.0, 1.78, 0.05),
  },
  enclosure: {
    position: new THREE.Vector3(0.18, 1.56, 1.58),
    target: new THREE.Vector3(0.0, 1.5, 0.22),
  },
  rain: {
    position: new THREE.Vector3(1.15, 2.75, 1.28),
    target: new THREE.Vector3(0.92, 2.55, 0.0),
  },
  anemometer: {
    position: new THREE.Vector3(-1.35, 2.95, 1.35),
    target: new THREE.Vector3(-0.92, 2.65, 0.0),
  },
};

export class StationScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  public readonly station: WeatherStationModel;

  private readonly clock = new THREE.Clock();
  private rafId = 0;

  // Transição suave de presets de câmera
  private transitioningCamera = false;
  private desiredCamPos = new THREE.Vector3();
  private desiredCamTarget = new THREE.Vector3();

  // Efeitos atmosféricos 3D (vento e gotas de chuva ambiente)
  private windParticles!: THREE.Points;
  private windSpeedKmh = 8.0;
  private rainParticles!: THREE.Points;
  private rainIntensity = 0;
  private rainBurstTimer = 0;
  private continuousRain = false;

  constructor(container: HTMLElement) {
    this.container = container;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x070b0e);
    this.scene.fog = new THREE.FogExp2(0x070b0e, 0.055);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 60);
    this.camera.position.copy(CAMERA_PRESETS.overview.position);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.target.copy(CAMERA_PRESETS.overview.target);
    this.controls.minDistance = 1.05;
    this.controls.maxDistance = 9.5;
    this.controls.maxPolarAngle = Math.PI * 0.495;

    // Cancela transição automática caso o usuário manipule a órbita manualmente
    this.controls.addEventListener('start', () => {
      this.transitioningCamera = false;
    });

    this.setupLighting();
    this.setupGround();

    this.station = new WeatherStationModel();
    this.scene.add(this.station.group);

    this.setupWeatherParticles();
    this.setupResizeObserver();
    this.animate();
  }

  public setCameraPreset(preset: CameraPreset): void {
    const pose = CAMERA_PRESETS[preset];
    this.desiredCamPos.copy(pose.position);
    this.desiredCamTarget.copy(pose.target);
    this.transitioningCamera = true;
  }

  public setWindSpeed(kmh: number): void {
    this.windSpeedKmh = Math.max(0, kmh);
    this.station.setWindSpeed(kmh);
  }

  public setContinuousRain(enabled: boolean): void {
    this.continuousRain = enabled;
  }

  public triggerRainPulse(): void {
    this.station.triggerRainTip();
    this.rainBurstTimer = 1.35;
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    this.controls.dispose();
    this.renderer.dispose();
  }

  private setupLighting(): void {
    // Luz hemisférica para separação suave céu/solo
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x0b161b, 0.85);
    this.scene.add(hemiLight);

    // Luz direcional solar principal com sombras macias
    const sunLight = new THREE.DirectionalLight(0xfff7ed, 2.2);
    sunLight.position.set(4.5, 7.2, 4.2);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.near = 1;
    sunLight.shadow.camera.far = 18;
    sunLight.shadow.camera.left = -3.5;
    sunLight.shadow.camera.right = 3.5;
    sunLight.shadow.camera.top = 4.5;
    sunLight.shadow.camera.bottom = -1.5;
    sunLight.shadow.bias = -0.0005;
    this.scene.add(sunLight);

    // Rim light em ciano para destacar bordas metálicas e tampa transparente no modo escuro
    const cyanRim = new THREE.DirectionalLight(0x06b6d4, 1.15);
    cyanRim.position.set(-4.2, 3.6, -3.2);
    this.scene.add(cyanRim);

    // Luz de preenchimento suave frontal em esmeralda para iluminar o interior do gabinete IP54
    const frontFill = new THREE.PointLight(0x10b981, 0.9, 6.5);
    frontFill.position.set(0.3, 1.6, 2.1);
    this.scene.add(frontFill);
  }

  private setupGround(): void {
    const gridTex = createGroundGridTexture();

    const groundDisk = new THREE.Mesh(
      new THREE.CircleGeometry(4.4, 64),
      new THREE.MeshStandardMaterial({
        map: gridTex,
        roughness: 0.85,
        metalness: 0.15,
      })
    );
    groundDisk.rotation.x = -Math.PI / 2;
    groundDisk.receiveShadow = true;
    this.scene.add(groundDisk);

    // Anel luminoso sutil no perímetro do pad da estação
    const perimeterRing = new THREE.Mesh(
      new THREE.RingGeometry(4.36, 4.42, 64),
      new THREE.MeshBasicMaterial({
        color: 0x06b6d4,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide,
      })
    );
    perimeterRing.rotation.x = -Math.PI / 2;
    perimeterRing.position.y = 0.005;
    this.scene.add(perimeterRing);
  }

  private setupWeatherParticles(): void {
    // Partículas de fluxo de vento
    const windCount = 110;
    const windPos = new Float32Array(windCount * 3);
    for (let i = 0; i < windCount; i++) {
      windPos[i * 3] = (Math.random() - 0.5) * 7.0;
      windPos[i * 3 + 1] = 0.4 + Math.random() * 3.4;
      windPos[i * 3 + 2] = (Math.random() - 0.5) * 5.0;
    }
    const windGeo = new THREE.BufferGeometry();
    windGeo.setAttribute('position', new THREE.BufferAttribute(windPos, 3));
    const windMat = new THREE.PointsMaterial({
      color: 0x67e8f9,
      size: 0.032,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    this.windParticles = new THREE.Points(windGeo, windMat);
    this.scene.add(this.windParticles);

    // Partículas de chuva caindo sobre a estação
    const rainCount = 260;
    const rainPos = new Float32Array(rainCount * 3);
    for (let i = 0; i < rainCount; i++) {
      rainPos[i * 3] = (Math.random() - 0.5) * 4.8;
      rainPos[i * 3 + 1] = Math.random() * 4.5;
      rainPos[i * 3 + 2] = (Math.random() - 0.5) * 3.8;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
    const rainMat = new THREE.PointsMaterial({
      color: 0x38bdf8,
      size: 0.048,
      transparent: true,
      opacity: 0.0,
      depthWrite: false,
    });
    this.rainParticles = new THREE.Points(rainGeo, rainMat);
    this.scene.add(this.rainParticles);
  }

  private updateParticles(dt: number): void {
    // Fluxo de vento proporcional ao slider
    const windAttr = this.windParticles.geometry.getAttribute('position') as THREE.BufferAttribute;
    const windVel = 0.12 + this.windSpeedKmh * 0.065;
    for (let i = 0; i < windAttr.count; i++) {
      let x = windAttr.getX(i) + windVel * dt;
      if (x > 3.5) x = -3.5;
      windAttr.setX(i, x);
    }
    windAttr.needsUpdate = true;
    (this.windParticles.material as THREE.PointsMaterial).opacity = Math.min(
      0.55,
      0.08 + this.windSpeedKmh * 0.008
    );

    // Chuva visual quando chuva contínua está ativa ou logo após pulso manual
    if (this.rainBurstTimer > 0) {
      this.rainBurstTimer = Math.max(0, this.rainBurstTimer - dt);
    }
    const targetRain = this.continuousRain || this.rainBurstTimer > 0 ? 1 : 0;
    this.rainIntensity += (targetRain - this.rainIntensity) * Math.min(1, dt * 5.0);

    const rainMat = this.rainParticles.material as THREE.PointsMaterial;
    rainMat.opacity = this.rainIntensity * 0.65;

    if (this.rainIntensity > 0.02) {
      const rainAttr = this.rainParticles.geometry.getAttribute('position') as THREE.BufferAttribute;
      const driftX = this.windSpeedKmh * 0.025;
      for (let i = 0; i < rainAttr.count; i++) {
        let x = rainAttr.getX(i) + driftX * dt;
        let y = rainAttr.getY(i) - 5.2 * dt;
        if (y < 0.05) {
          y = 4.4;
          x = (Math.random() - 0.5) * 4.8;
        }
        rainAttr.setXYZ(i, x, y, rainAttr.getZ(i));
      }
      rainAttr.needsUpdate = true;
    }
  }

  private setupResizeObserver(): void {
    const observer = new ResizeObserver(() => {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w === 0 || h === 0) return;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    });
    observer.observe(this.container);
  }

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const elapsed = this.clock.elapsedTime;

    if (this.transitioningCamera) {
      const lerpAlpha = Math.min(1, dt * 5.5);
      this.camera.position.lerp(this.desiredCamPos, lerpAlpha);
      this.controls.target.lerp(this.desiredCamTarget, lerpAlpha);
      if (
        this.camera.position.distanceTo(this.desiredCamPos) < 0.02 &&
        this.controls.target.distanceTo(this.desiredCamTarget) < 0.02
      ) {
        this.transitioningCamera = false;
      }
    }

    this.station.update(dt, elapsed);
    this.updateParticles(dt);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };
}
