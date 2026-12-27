import * as THREE from 'three';
import { clamp, tileableFbm2 } from './noise';

export interface PbrTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  aoMap: THREE.DataTexture;
  displacementMap: THREE.DataTexture;
}

export interface TextureLibrary {
  ground: PbrTextureSet;
  bark: PbrTextureSet;
  rock: PbrTextureSet;
  wood: PbrTextureSet;
  steel: PbrTextureSet;
  fur: PbrTextureSet;
  concrete: PbrTextureSet;
  cloth: THREE.CanvasTexture;
  bannerTex: THREE.CanvasTexture;
  decalCrack: THREE.CanvasTexture;
  decalGrime: THREE.CanvasTexture;
  decalGum: THREE.CanvasTexture;
  waterNormal: THREE.DataTexture;
  contactShadow: THREE.CanvasTexture;
  flameSprite: THREE.CanvasTexture;
  smokeSprite: THREE.CanvasTexture;
  softDot: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

/**
 * Generates tangent-space Sobel normal map, cavity AO map, roughness map, and
 * displacement map from a tileable scalar heightfield [0..1].
 */
function buildMapsFromHeightfield(
  heights: Float32Array,
  size: number,
  normalStrength: number,
  roughMin: number,
  roughMax: number,
  repeatX: number,
  repeatY: number,
  anisotropy: number,
): Omit<PbrTextureSet, 'map'> {
  const normData = new Uint8Array(size * size * 4);
  const aoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);
  const dispData = new Uint8Array(size * size * 4);

  const sample = (x: number, y: number) => {
    const ix = ((x % size) + size) % size;
    const iy = ((y % size) + size) % size;
    return heights[iy * size + ix];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const h = sample(x, y);

      // Sobel filter for crisp normal map
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * normalStrength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * normalStrength;
      const dZ = 1.0;
      const invLen = 1 / Math.hypot(dX, dY, dZ);

      normData[idx] = Math.round((-dX * invLen * 0.5 + 0.5) * 255);
      normData[idx + 1] = Math.round((-dY * invLen * 0.5 + 0.5) * 255);
      normData[idx + 2] = Math.round((dZ * invLen * 0.5 + 0.5) * 255);
      normData[idx + 3] = 255;

      // Multi-radius cavity ambient occlusion
      const avgNear = (l + r + t + b) * 0.25;
      const avgFar =
        (sample(x - 3, y) + sample(x + 3, y) + sample(x, y - 3) + sample(x, y + 3)) * 0.25;
      const crevice = clamp((avgNear - h) * 3.0 + (avgFar - h) * 1.6, 0, 0.72);
      const aoVal = Math.round((1 - crevice) * 255);
      aoData[idx] = aoVal;
      aoData[idx + 1] = aoVal;
      aoData[idx + 2] = aoVal;
      aoData[idx + 3] = 255;

      // Roughness: crevices rougher, exposed ridges smoother
      const roughT = clamp(roughMin + (1 - h) * (roughMax - roughMin) + crevice * 0.14, 0, 1);
      const rv = Math.round(roughT * 255);
      roughData[idx] = rv;
      roughData[idx + 1] = rv;
      roughData[idx + 2] = rv;
      roughData[idx + 3] = 255;

      const dv = Math.round(clamp(h, 0, 1) * 255);
      dispData[idx] = dv;
      dispData[idx + 1] = dv;
      dispData[idx + 2] = dv;
      dispData[idx + 3] = 255;
    }
  }

  const makeTex = (data: Uint8Array) => {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    normalMap: makeTex(normData),
    aoMap: makeTex(aoData),
    roughnessMap: makeTex(roughData),
    displacementMap: makeTex(dispData),
  };
}

function finalizeColorTex(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  anisotropy: number,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function generateGroundSet(anisotropy: number): PbrTextureSet {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const coarse = tileableFbm2(u, v, 6, 4, 101);
      const mid = tileableFbm2(u, v, 14, 3, 211);
      const grit = tileableFbm2(u, v, 32, 2, 307);
      const h = clamp(coarse * 0.5 + mid * 0.35 + grit * 0.15, 0, 1);
      hField[y * size + x] = h;

      // Subtle forest floor tint (blends with vertex biome colors)
      const idx = (y * size + x) * 4;
      const needle = grit > 0.62 ? 12 : 0;
      img.data[idx] = clamp(168 + (h - 0.5) * 65 + needle, 100, 235);
      img.data[idx + 1] = clamp(174 + (coarse - 0.5) * 58, 105, 240);
      img.data[idx + 2] = clamp(152 + (mid - 0.5) * 42 - needle, 95, 220);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 1, 1, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 3.6, 0.72, 0.96, 1, 1, anisotropy),
  };
}

function generateBarkSet(anisotropy: number): PbrTextureSet {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Vertical furrowed bark plates
      const furrow = tileableFbm2(u * 2.0, v * 0.5, 10, 4, 419);
      const plate = Math.sin(u * Math.PI * 16 + furrow * 5.0) * 0.5 + 0.5;
      const fine = tileableFbm2(u, v, 24, 3, 521);
      const h = clamp(plate * 0.45 + furrow * 0.38 + fine * 0.17, 0, 1);
      hField[y * size + x] = h;

      const idx = (y * size + x) * 4;
      img.data[idx] = clamp(58 + h * 68, 32, 138);
      img.data[idx + 1] = clamp(42 + h * 48, 22, 102);
      img.data[idx + 2] = clamp(30 + h * 34, 16, 76);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 1, 3, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 5.2, 0.78, 0.98, 1, 3, anisotropy),
  };
}

function generateRockSet(anisotropy: number): PbrTextureSet {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const strata = tileableFbm2(u * 0.8, v * 2.2, 6, 4, 607);
      const crack = Math.abs(tileableFbm2(u, v, 10, 3, 709) * 2 - 1);
      const grit = tileableFbm2(u, v, 28, 2, 811);
      const h = clamp(strata * 0.52 + crack * 0.32 + grit * 0.16, 0, 1);
      hField[y * size + x] = h;

      const idx = (y * size + x) * 4;
      const lichen = strata > 0.68 ? 14 : 0;
      img.data[idx] = clamp(102 + h * 72 - lichen * 0.4, 58, 195);
      img.data[idx + 1] = clamp(106 + h * 72 + lichen * 0.7, 60, 200);
      img.data[idx + 2] = clamp(104 + h * 68 - lichen * 0.5, 58, 192);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 2, 2, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 4.6, 0.66, 0.96, 2, 2, anisotropy),
  };
}

function generateWoodSet(anisotropy: number): PbrTextureSet {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const warp = tileableFbm2(u, v, 6, 3, 907);
      const grain = Math.sin((u * 18 + warp * 3.5) * Math.PI * 2) * 0.5 + 0.5;
      const fiber = tileableFbm2(u * 4, v * 0.5, 16, 2, 991);
      const h = clamp(grain * 0.55 + fiber * 0.45, 0, 1);
      hField[y * size + x] = h;

      const idx = (y * size + x) * 4;
      img.data[idx] = clamp(128 + h * 58, 86, 198);
      img.data[idx + 1] = clamp(92 + h * 46, 56, 152);
      img.data[idx + 2] = clamp(56 + h * 30, 32, 102);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 1, 1, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 2.8, 0.58, 0.88, 1, 1, anisotropy),
  };
}

function generateSteelSet(anisotropy: number): PbrTextureSet {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const brush = tileableFbm2(u * 0.5, v * 4.0, 16, 3, 1213);
      const smudge = tileableFbm2(u, v, 6, 2, 1301);
      const h = clamp(brush * 0.6 + smudge * 0.4, 0, 1);
      hField[y * size + x] = h;

      const idx = (y * size + x) * 4;
      const base = Math.round(168 + h * 56);
      img.data[idx] = base;
      img.data[idx + 1] = base + 3;
      img.data[idx + 2] = clamp(base + 8, 0, 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 1, 1, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 1.8, 0.14, 0.38, 1, 1, anisotropy),
  };
}

function generateFurSet(anisotropy: number): PbrTextureSet {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Directional streaked guard-hair fur strands
      const clump = tileableFbm2(u * 2.5, v * 0.7, 8, 3, 2111);
      const strands = tileableFbm2(u * 9.0, v * 1.1, 14, 3, 2203);
      const fine = tileableFbm2(u * 16.0, v * 1.8, 18, 2, 2309);
      const h = clamp(clump * 0.32 + strands * 0.48 + fine * 0.2, 0, 1);
      hField[y * size + x] = h;

      // Timber wolf pelt: warm charcoal/grizzled silver-taupe blend
      const idx = (y * size + x) * 4;
      const tip = smoothstepVal(0.45, 0.9, h);
      img.data[idx] = clamp(72 + h * 76 + tip * 34, 42, 198);
      img.data[idx + 1] = clamp(66 + h * 68 + tip * 28, 38, 184);
      img.data[idx + 2] = clamp(58 + h * 58 + tip * 22, 34, 166);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 2, 2, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 4.4, 0.8, 0.98, 2, 2, anisotropy),
  };
}

function smoothstepVal(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function generateClothTexture(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  // Central Asian inspired woven kilim blanket (warm terracotta, indigo, ivory)
  ctx.fillStyle = '#7e2f24';
  ctx.fillRect(0, 0, size, size);

  ctx.fillStyle = '#1e3a4c';
  for (let y = 0; y < size; y += 64) {
    ctx.fillRect(0, y, size, 16);
  }
  ctx.fillStyle = '#d9c5a0';
  for (let y = 32; y < size; y += 64) {
    for (let x = 0; x < size; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x + 32, y - 14);
      ctx.lineTo(x + 50, y);
      ctx.lineTo(x + 32, y + 14);
      ctx.lineTo(x + 14, y);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#c4863c';
      ctx.beginPath();
      ctx.moveTo(x + 32, y - 7);
      ctx.lineTo(x + 41, y);
      ctx.lineTo(x + 32, y + 7);
      ctx.lineTo(x + 23, y);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#d9c5a0';
    }
  }
  // Subtle weave lines
  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  for (let i = 0; i < size; i += 4) {
    ctx.fillRect(i, 0, 1, size);
    ctx.fillRect(0, i, size, 1);
  }
  return finalizeColorTex(canvas, 1, 1, anisotropy);
}

function generateWaterNormal(): THREE.DataTexture {
  const size = 256;
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      heights[y * size + x] =
        tileableFbm2(u, v, 8, 4, 1511) * 0.65 +
        tileableFbm2(u + 0.37, v + 0.61, 16, 3, 1613) * 0.35;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number) => heights[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * 2.8;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * 2.8;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function generateRadialSprite(inner: string, mid: string, outer: string, size = 128): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, inner);
  g.addColorStop(0.42, mid);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function generateConcreteSet(anisotropy: number): PbrTextureSet {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);
  const hField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      // Architectural precast concrete panels with seam lines & weathered aggregate
      const agg = tileableFbm2(u, v, 18, 3, 3109);
      const stain = tileableFbm2(u * 0.8, v * 1.4, 5, 3, 3203);
      const pores = tileableFbm2(u, v, 36, 2, 3307);
      const seamX = Math.min(u, 1 - u, Math.abs(u - 0.5)) < 0.012 ? 0.25 : 0;
      const seamY = Math.min(v, 1 - v, Math.abs(v - 0.5)) < 0.012 ? 0.25 : 0;
      const seam = Math.max(seamX, seamY);
      const h = clamp(0.62 + (agg - 0.5) * 0.28 + (pores - 0.5) * 0.14 - seam, 0, 1);
      hField[y * size + x] = h;

      const idx = (y * size + x) * 4;
      const drip = smoothstepVal(0.45, 0.85, stain) * (1 - v) * 26;
      const base = 152 + (h - 0.5) * 54 - drip - seam * 85;
      img.data[idx] = clamp(base + 3, 52, 212);
      img.data[idx + 1] = clamp(base + 2, 52, 210);
      img.data[idx + 2] = clamp(base - 4, 48, 202);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    map: finalizeColorTex(canvas, 1, 1, anisotropy),
    ...buildMapsFromHeightfield(hField, size, 4.2, 0.68, 0.96, 1, 1, anisotropy),
  };
}

function generateCrackDecal(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);

  // Branching concrete fracture lines with soft dusty halo
  const branches: [number, number][][] = [
    [[128, 128], [108, 92], [96, 56], [78, 26]],
    [[128, 128], [156, 102], [182, 86], [218, 62]],
    [[128, 128], [142, 168], [126, 208], [138, 236]],
    [[128, 128], [88, 142], [52, 168], [26, 178]],
    [[108, 92], [74, 98], [46, 84]],
    [[156, 102], [174, 134], [206, 148]],
    [[142, 168], [176, 188], [198, 212]],
  ];

  // Outer dust / spalled shadow
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const pts of branches) {
    ctx.strokeStyle = 'rgba(26, 28, 24, 0.34)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }
  // Sharp dark fracture core
  for (const pts of branches) {
    ctx.strokeStyle = 'rgba(12, 13, 11, 0.9)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }
  // Pale chipped rim highlight along one side
  for (const pts of branches) {
    ctx.strokeStyle = 'rgba(218, 214, 204, 0.38)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x + 2, y + 1) : ctx.lineTo(x + 2, y + 1)));
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function generateGrimeDecal(anisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const [c, ctx] = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);

  // Damp moss & rain-streak grime blotch
  for (let i = 0; i < 42; i++) {
    const x = 44 + ((i * 53) % 168);
    const y = 32 + ((i * 71) % 172);
    const rx = 14 + (i % 5) * 8;
    const ry = 22 + (i % 4) * 14;
    const g = ctx.createRadialGradient(x, y, 2, x, y, ry);
    if (i % 3 === 0) {
      g.addColorStop(0, 'rgba(42, 62, 30, 0.45)');
      g.addColorStop(1, 'rgba(42, 62, 30, 0)');
    } else {
      g.addColorStop(0, 'rgba(22, 24, 20, 0.48)');
      g.addColorStop(1, 'rgba(22, 24, 20, 0)');
    }
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Vertical drip streaks
  for (let s = 0; s < 14; s++) {
    const sx = 28 + s * 15;
    const len = 70 + ((s * 37) % 130);
    const g = ctx.createLinearGradient(sx, 12, sx, 12 + len);
    g.addColorStop(0, 'rgba(20, 22, 18, 0.42)');
    g.addColorStop(1, 'rgba(20, 22, 18, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(sx, 12, 5 + (s % 4), len);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function generateOldGumDecal(anisotropy: number): THREE.CanvasTexture {
  const size = 128;
  const [c, ctx] = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);

  // Cluster of weathered flattened old sidewalk chewing gum spots
  const spots = [
    { x: 64, y: 64, r: 28, col: 'rgba(198, 178, 172, 0.9)' },
    { x: 46, y: 52, r: 16, col: 'rgba(162, 152, 148, 0.85)' },
    { x: 82, y: 72, r: 18, col: 'rgba(186, 176, 168, 0.85)' },
    { x: 62, y: 42, r: 12, col: 'rgba(145, 138, 134, 0.8)' },
  ];
  // Dirty soot halo around stepped-on old gum
  for (const s of spots) {
    const g = ctx.createRadialGradient(s.x, s.y, s.r * 0.4, s.x, s.y, s.r * 1.45);
    g.addColorStop(0, 'rgba(18, 18, 16, 0.65)');
    g.addColorStop(1, 'rgba(18, 18, 16, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r * 1.45, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const s of spots) {
    ctx.fillStyle = s.col;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.r, s.r * 0.78, s.x * 0.04, 0, Math.PI * 2);
    ctx.fill();
    // Cracked dark inner grime on aged gum
    ctx.fillStyle = 'rgba(42, 38, 36, 0.42)';
    ctx.beginPath();
    ctx.ellipse(s.x + 2, s.y + 1, s.r * 0.45, s.r * 0.25, 0.4, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

function generateBannerTexture(anisotropy: number): THREE.CanvasTexture {
  const w = 256;
  const h = 160;
  const [c, ctx] = makeCanvas(w);
  c.width = w;
  c.height = h;
  // Warm expedition pennant inspired by Central Asian textiles
  ctx.fillStyle = '#8b2f24';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#e6a85c';
  ctx.fillRect(0, 14, w, 12);
  ctx.fillRect(0, h - 26, w, 12);
  ctx.fillStyle = '#1b3a4b';
  ctx.fillRect(0, 26, w, 10);
  ctx.fillRect(0, h - 36, w, 10);
  // Stylized mountain emblem
  ctx.fillStyle = '#f2ead9';
  ctx.beginPath();
  ctx.moveTo(w * 0.28, h * 0.68);
  ctx.lineTo(w * 0.46, h * 0.36);
  ctx.lineTo(w * 0.56, h * 0.52);
  ctx.lineTo(w * 0.64, h * 0.40);
  ctx.lineTo(w * 0.76, h * 0.68);
  ctx.closePath();
  ctx.fill();
  // Subtle canvas weave
  ctx.fillStyle = 'rgba(0,0,0,0.09)';
  for (let i = 0; i < w; i += 4) ctx.fillRect(i, 0, 1, h);
  for (let j = 0; j < h; j += 4) ctx.fillRect(0, j, w, 1);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  return tex;
}

export function createTextureLibrary(renderer: THREE.WebGLRenderer): TextureLibrary {
  const anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);
  const ground = generateGroundSet(anisotropy);
  const bark = generateBarkSet(anisotropy);
  const rock = generateRockSet(anisotropy);
  const wood = generateWoodSet(anisotropy);
  const steel = generateSteelSet(anisotropy);
  const fur = generateFurSet(anisotropy);
  const concrete = generateConcreteSet(anisotropy);
  const cloth = generateClothTexture(anisotropy);
  const bannerTex = generateBannerTexture(anisotropy);
  const decalCrack = generateCrackDecal(anisotropy);
  const decalGrime = generateGrimeDecal(anisotropy);
  const decalGum = generateOldGumDecal(anisotropy);
  const waterNormal = generateWaterNormal();
  const contactShadow = generateRadialSprite(
    'rgba(8,10,8,0.62)',
    'rgba(8,10,8,0.24)',
    'rgba(8,10,8,0.0)',
  );
  const flameSprite = generateRadialSprite(
    'rgba(255,248,200,1)',
    'rgba(255,148,42,0.82)',
    'rgba(220,58,12,0)',
  );
  const smokeSprite = generateRadialSprite(
    'rgba(185,185,180,0.45)',
    'rgba(130,132,130,0.22)',
    'rgba(90,92,90,0)',
  );
  const softDot = generateRadialSprite(
    'rgba(255,255,255,1)',
    'rgba(255,246,210,0.65)',
    'rgba(255,235,160,0)',
    64,
  );

  const disposeSet = (s: PbrTextureSet) => {
    s.map.dispose();
    s.normalMap.dispose();
    s.aoMap.dispose();
    s.roughnessMap.dispose();
    s.displacementMap.dispose();
  };

  return {
    ground,
    bark,
    rock,
    wood,
    steel,
    fur,
    concrete,
    cloth,
    bannerTex,
    decalCrack,
    decalGrime,
    decalGum,
    waterNormal,
    contactShadow,
    flameSprite,
    smokeSprite,
    softDot,
    dispose() {
      disposeSet(ground);
      disposeSet(bark);
      disposeSet(rock);
      disposeSet(wood);
      disposeSet(steel);
      disposeSet(fur);
      disposeSet(concrete);
      cloth.dispose();
      bannerTex.dispose();
      decalCrack.dispose();
      decalGrime.dispose();
      decalGum.dispose();
      waterNormal.dispose();
      contactShadow.dispose();
      flameSprite.dispose();
      smokeSprite.dispose();
      softDot.dispose();
    },
  };
}
