import * as THREE from 'three';

/**
 * Gera textura procedural de painel solar monocristalino com células, linhas finas e barramentos prateados.
 */
export function createSolarPanelTexture(): THREE.CanvasTexture {
  const width = 512;
  const height = 384;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Fundo silício monocristalino azul-grafite profundo
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, '#071422');
  bg.addColorStop(0.5, '#0b2238');
  bg.addColorStop(1, '#06111c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const cols = 6;
  const rows = 4;
  const pad = 10;
  const gap = 6;
  const cellW = (width - pad * 2 - gap * (cols - 1)) / cols;
  const cellH = (height - pad * 2 - gap * (rows - 1)) / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = pad + c * (cellW + gap);
      const y = pad + r * (cellH + gap);
      const cut = 6;

      // Célula chanfrada (característica monocristalina)
      ctx.beginPath();
      ctx.moveTo(x + cut, y);
      ctx.lineTo(x + cellW - cut, y);
      ctx.lineTo(x + cellW, y + cut);
      ctx.lineTo(x + cellW, y + cellH - cut);
      ctx.lineTo(x + cellW - cut, y + cellH);
      ctx.lineTo(x + cut, y + cellH);
      ctx.lineTo(x, y + cellH - cut);
      ctx.lineTo(x, y + cut);
      ctx.closePath();

      const cellGrad = ctx.createLinearGradient(x, y, x + cellW, y + cellH);
      cellGrad.addColorStop(0, '#0d2b45');
      cellGrad.addColorStop(0.5, '#113a5c');
      cellGrad.addColorStop(1, '#0a2136');
      ctx.fillStyle = cellGrad;
      ctx.fill();

      // Finas linhas condutoras horizontais (fingers)
      ctx.strokeStyle = 'rgba(120, 210, 240, 0.16)';
      ctx.lineWidth = 1;
      for (let fy = y + 8; fy < y + cellH - 4; fy += 7) {
        ctx.beginPath();
        ctx.moveTo(x + 2, fy);
        ctx.lineTo(x + cellW - 2, fy);
        ctx.stroke();
      }

      // 2 barramentos verticais prateados (busbars)
      ctx.fillStyle = 'rgba(186, 230, 253, 0.55)';
      ctx.fillRect(x + cellW * 0.3, y + 1, 2, cellH - 2);
      ctx.fillRect(x + cellW * 0.7, y + 1, 2, cellH - 2);
    }
  }

  // Borda interna sutil em ciano
  ctx.strokeStyle = 'rgba(6, 182, 212, 0.25)';
  ctx.lineWidth = 3;
  ctx.strokeRect(4, 4, width - 8, height - 8);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Gera textura procedural da placa PCB do ESP32 DevKit v4 com trilhas, pads e serigrafia.
 */
export function createEsp32PcbTexture(): THREE.CanvasTexture {
  const width = 256;
  const height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Máscara de solda preta-grafite fosca (padrão DevKit v4)
  ctx.fillStyle = '#11181e';
  ctx.fillRect(0, 0, width, height);

  // Contorno de cobre/serigrafia
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, width - 16, height - 16);

  // Trilhas de cobre sutis
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.24)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 14; i++) {
    const y = 70 + i * 26;
    ctx.beginPath();
    ctx.moveTo(26, y);
    ctx.lineTo(70, y);
    ctx.lineTo(90, y + 10);
    ctx.lineTo(166, y + 10);
    ctx.lineTo(186, y);
    ctx.lineTo(230, y);
    ctx.stroke();
  }

  // Fileiras de pads dourados laterais (19 pinos cada lado)
  for (let i = 0; i < 19; i++) {
    const y = 42 + i * 23;
    for (const x of [20, width - 20]) {
      ctx.fillStyle = '#d4af37';
      ctx.beginPath();
      ctx.arc(x, y, 6.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#070b0e';
      ctx.beginPath();
      ctx.arc(x, y, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Área de antena PCB no topo
  ctx.strokeStyle = '#d4af37';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(76, 56);
  ctx.lineTo(76, 24);
  ctx.lineTo(106, 24);
  ctx.lineTo(106, 48);
  ctx.lineTo(136, 48);
  ctx.lineTo(136, 24);
  ctx.lineTo(176, 24);
  ctx.lineTo(176, 56);
  ctx.stroke();

  // Serigrafia
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 16px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('ESP32-DevKitC', width / 2, 315);

  ctx.fillStyle = '#06b6d4';
  ctx.font = 'bold 13px monospace';
  ctx.fillText('CLIMA SAFRA IoT', width / 2, 342);

  ctx.fillStyle = 'rgba(226, 232, 240, 0.65)';
  ctx.font = '11px monospace';
  ctx.fillText('MQTT • DELTA-T', width / 2, 364);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/**
 * Gera textura radial escura para a base técnica de solo onde a estação fica instalada.
 */
export function createGroundGridTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#080e12';
  ctx.fillRect(0, 0, size, size);

  // Grade cartesiana fina
  ctx.strokeStyle = 'rgba(16, 185, 129, 0.09)';
  ctx.lineWidth = 1;
  const step = 32;
  for (let i = 0; i <= size; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(size, i);
    ctx.stroke();
  }

  // Anéis concêntricos de telemetria
  const cx = size / 2;
  const cy = size / 2;
  for (const r of [64, 128, 192, 246]) {
    ctx.strokeStyle = r === 246 ? 'rgba(6, 182, 212, 0.25)' : 'rgba(6, 182, 212, 0.14)';
    ctx.lineWidth = r === 246 ? 2 : 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Marcadores cardinais sutis
  ctx.fillStyle = 'rgba(16, 185, 129, 0.5)';
  ctx.font = 'bold 16px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', cx, 22);
  ctx.fillText('S', cx, size - 22);
  ctx.fillText('L', size - 22, cy);
  ctx.fillText('O', 22, cy);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
