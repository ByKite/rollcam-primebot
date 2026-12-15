import * as THREE from 'three';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

export function createOakFloorTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#DCD1C0';
  ctx.fillRect(0, 0, 512, 512);

  const plankH = 64;
  for (let row = 0; row < 8; row += 1) {
    const y = row * plankH;
    const shade = 212 + ((row * 17) % 14) - 7;
    ctx.fillStyle = `rgb(${shade}, ${shade - 12}, ${shade - 29})`;
    ctx.fillRect(0, y, 512, plankH - 1);

    // Subtle wood grain fibers
    for (let g = 0; g < 18; g += 1) {
      const gy = y + 3 + (g / 18) * (plankH - 6);
      ctx.strokeStyle = g % 3 === 0 ? 'rgba(138, 112, 84, 0.14)' : 'rgba(255, 250, 240, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(170, gy + ((row + g) % 3) - 1, 340, gy - ((row + g) % 3) + 1, 512, gy);
      ctx.stroke();
    }

    // Staggered plank seam
    const seamX = ((row * 197 + 110) % 440) + 36;
    ctx.fillStyle = 'rgba(110, 92, 72, 0.25)';
    ctx.fillRect(0, y + plankH - 1, 512, 1);
    ctx.fillRect(seamX, y, 1, plankH);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3.4, 3.0);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createWalnutTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 256);
  const grad = ctx.createLinearGradient(0, 0, 512, 256);
  grad.addColorStop(0, '#5A3A27');
  grad.addColorStop(0.5, '#6B452F');
  grad.addColorStop(1, '#4E3120');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  for (let i = 0; i < 64; i += 1) {
    const y = (i / 64) * 256;
    ctx.strokeStyle = i % 4 === 0 ? 'rgba(32, 18, 10, 0.28)' : 'rgba(145, 98, 66, 0.14)';
    ctx.lineWidth = i % 5 === 0 ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(160, y + Math.sin(i * 0.6) * 4, 350, y - Math.cos(i * 0.4) * 4, 512, y);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createStudioWallTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#ECEAE5';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i += 1) {
    const x = (i * 73) % 256;
    const y = (i * 137) % 256;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(180, 174, 165, 0.08)' : 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(x, y, 2, 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
