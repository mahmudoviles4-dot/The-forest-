import * as THREE from 'three';
import { clamp, fbm2, fbm3, ridged2, smoothstep } from './noise';

export const WORLD_RADIUS = 260;
export const PLAYABLE_RADIUS = 195;
export const LAKE_CENTER = new THREE.Vector2(24, -18);
export const LAKE_RADIUS = 19;
export const WATER_LEVEL = -0.35;
export const CAMP_CENTER = new THREE.Vector2(0, 4);

/**
 * Deterministic terrain heightfield combining fBm rolling hills, ridged mountain
 * rim (natural outdoor perimeter inspired by Tian-Shan / Chimgan), flat spawn
 * clearing, and depressed alpine lake basin.
 */
export function groundHeightAt(x: number, z: number, dispScale = 1.0): number {
  const distFromOrigin = Math.hypot(x, z);

  // Rolling forest floor with domain warp
  const warpX = fbm2(x * 0.011 + 17.3, z * 0.011 - 9.1, 3, 101) * 14.0;
  const warpZ = fbm2(x * 0.011 - 5.4, z * 0.011 + 22.8, 3, 211) * 14.0;
  const baseHills = fbm2((x + warpX) * 0.016, (z + warpZ) * 0.016, 5, 307) * 9.5;
  const microBumps = fbm2(x * 0.075, z * 0.075, 3, 503) * 0.65;

  // Natural mountain cliff perimeter surrounding the expanded playable valley
  const rimT = smoothstep(132, WORLD_RADIUS - 6, distFromOrigin);
  const rimRidges = ridged2(x * 0.017, z * 0.017, 4, 809);
  const mountainRim = rimT * rimT * (18 + rimRidges * 52);

  // Alpine lake basin depression
  const lakeDist = Math.hypot(x - LAKE_CENTER.x, z - LAKE_CENTER.y);
  const lakeNoise = fbm2(x * 0.08, z * 0.08, 3, 919) * 3.8;
  const lakeMask = 1 - smoothstep(LAKE_RADIUS * 0.42, LAKE_RADIUS + lakeNoise, lakeDist);
  const lakeBed = -lakeMask * 3.2;

  // Gentle flattened camp clearing near spawn so player & structures ground cleanly
  const campDist = Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.y);
  const campFlat = smoothstep(6, 22, campDist);

  let h = (baseHills + microBumps) * (0.28 + 0.72 * campFlat) + mountainRim;
  // Blend lake basin smoothly without lifting shoreline above meadow
  h = THREE.MathUtils.lerp(h, WATER_LEVEL - 2.1, lakeMask * 0.92);
  if (lakeDist < LAKE_RADIUS + 8 && lakeDist >= LAKE_RADIUS - 4) {
    const shoreT = smoothstep(LAKE_RADIUS + 8, LAKE_RADIUS - 3, lakeDist);
    h = THREE.MathUtils.lerp(h, Math.min(h, WATER_LEVEL + 0.35), shoreT * 0.45);
  }
  h += lakeBed * 0.25;

  // Keep camp center around y = 0.55..0.85
  h = h * dispScale + 0.65;
  return h;
}

export function groundNormalAt(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const e = 0.55;
  const hL = groundHeightAt(x - e, z);
  const hR = groundHeightAt(x + e, z);
  const hD = groundHeightAt(x, z - e);
  const hU = groundHeightAt(x, z + e);
  return out.set(hL - hR, 2 * e, hD - hU).normalize();
}

export function isInLake(x: number, z: number, margin = 0): boolean {
  return groundHeightAt(x, z) < WATER_LEVEL + margin;
}

/**
 * True Loop Subdivision Surface for closed or open triangular meshes.
 * Smooths silhouettes by placing odd edge vertices at weighted midpoint blends
 * (3/8(v0+v1) + 1/8(opp0+opp1)) and relaxing even vertices toward neighbors.
 * Returns a fresh indexed BufferGeometry with smooth normals and UVs.
 */
export function subdivideLoop(
  source: THREE.BufferGeometry,
  iterations = 1,
): THREE.BufferGeometry {
  // Weld coincident vertices first so non-indexed primitives (e.g. IcosahedronGeometry)
  // become closed manifold indexed meshes suitable for genuine Loop subdivision.
  let geo = (() => {
    const srcPos = source.attributes.position as THREE.BufferAttribute;
    const srcUv = source.attributes.uv as THREE.BufferAttribute | undefined;
    const srcIdx = source.index;
    const count = srcIdx ? srcIdx.count : srcPos.count;

    const map = new Map<string, number>();
    const weldedPos: number[] = [];
    const weldedUv: number[] = [];
    const newIndices: number[] = [];

    for (let i = 0; i < count; i++) {
      const vi = srcIdx ? srcIdx.getX(i) : i;
      const x = srcPos.getX(vi);
      const y = srcPos.getY(vi);
      const z = srcPos.getZ(vi);
      const key = `${Math.round(x * 10000)}_${Math.round(y * 10000)}_${Math.round(z * 10000)}`;
      let idx = map.get(key);
      if (idx === undefined) {
        idx = weldedPos.length / 3;
        map.set(key, idx);
        weldedPos.push(x, y, z);
        if (srcUv) weldedUv.push(srcUv.getX(vi), srcUv.getY(vi));
      }
      newIndices.push(idx);
    }

    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.Float32BufferAttribute(weldedPos, 3));
    if (srcUv) out.setAttribute('uv', new THREE.Float32BufferAttribute(weldedUv, 2));
    out.setIndex(newIndices);
    return out;
  })();

  for (let iter = 0; iter < iterations; iter++) {
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const uvAttr = geo.attributes.uv as THREE.BufferAttribute | undefined;
    const origVertCount = posAttr.count;

    const pos = new Float32Array(posAttr.array);
    const indexArr = Array.from(geo.index!.array);

    const triCount = Math.floor(indexArr.length / 3);
    const edgeKey = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);

    interface EdgeInfo {
      v0: number;
      v1: number;
      opposites: number[];
      midpointIndex: number;
    }

    const edges = new Map<string, EdgeInfo>();
    const neighbors: Set<number>[] = Array.from({ length: origVertCount }, () => new Set<number>());

    for (let t = 0; t < triCount; t++) {
      const a = indexArr[t * 3];
      const b = indexArr[t * 3 + 1];
      const c = indexArr[t * 3 + 2];

      neighbors[a].add(b);
      neighbors[a].add(c);
      neighbors[b].add(a);
      neighbors[b].add(c);
      neighbors[c].add(a);
      neighbors[c].add(b);

      const pairs: [number, number, number][] = [
        [a, b, c],
        [b, c, a],
        [c, a, b],
      ];
      for (const [v0, v1, opp] of pairs) {
        const key = edgeKey(v0, v1);
        let e = edges.get(key);
        if (!e) {
          e = { v0, v1, opposites: [], midpointIndex: -1 };
          edges.set(key, e);
        }
        e.opposites.push(opp);
      }
    }

    const newPositions: number[] = Array.from(pos);
    const newUVs: number[] = uvAttr ? Array.from(uvAttr.array) : [];

    // Relax even (original) vertices using Loop weights
    for (let i = 0; i < origVertCount; i++) {
      const nSet = neighbors[i];
      const k = nSet.size;
      if (k < 2) continue;
      // Check if boundary vertex? Simple check: smooth more gently when sparse
      const beta = k === 3 ? 3 / 16 : (1 / k) * (5 / 8 - Math.pow(3 / 8 + 0.25 * Math.cos((2 * Math.PI) / k), 2));
      let sx = 0;
      let sy = 0;
      let sz = 0;
      nSet.forEach((ni) => {
        sx += pos[ni * 3];
        sy += pos[ni * 3 + 1];
        sz += pos[ni * 3 + 2];
      });
      const keep = 1 - k * beta;
      newPositions[i * 3] = pos[i * 3] * keep + sx * beta;
      newPositions[i * 3 + 1] = pos[i * 3 + 1] * keep + sy * beta;
      newPositions[i * 3 + 2] = pos[i * 3 + 2] * keep + sz * beta;
    }

    // Create odd (edge midpoint) vertices using Loop stencil
    let nextIndex = origVertCount;
    edges.forEach((e) => {
      const { v0, v1, opposites } = e;
      e.midpointIndex = nextIndex++;

      let mx: number;
      let my: number;
      let mz: number;
      if (opposites.length === 2) {
        const o0 = opposites[0];
        const o1 = opposites[1];
        mx = 0.375 * (pos[v0 * 3] + pos[v1 * 3]) + 0.125 * (pos[o0 * 3] + pos[o1 * 3]);
        my = 0.375 * (pos[v0 * 3 + 1] + pos[v1 * 3 + 1]) + 0.125 * (pos[o0 * 3 + 1] + pos[o1 * 3 + 1]);
        mz = 0.375 * (pos[v0 * 3 + 2] + pos[v1 * 3 + 2]) + 0.125 * (pos[o0 * 3 + 2] + pos[o1 * 3 + 2]);
      } else {
        mx = 0.5 * (pos[v0 * 3] + pos[v1 * 3]);
        my = 0.5 * (pos[v0 * 3 + 1] + pos[v1 * 3 + 1]);
        mz = 0.5 * (pos[v0 * 3 + 2] + pos[v1 * 3 + 2]);
      }
      newPositions.push(mx, my, mz);

      if (uvAttr) {
        const u0 = uvAttr.getX(v0);
        const v0uv = uvAttr.getY(v0);
        const u1 = uvAttr.getX(v1);
        const v1uv = uvAttr.getY(v1);
        newUVs.push((u0 + u1) * 0.5, (v0uv + v1uv) * 0.5);
      }
    });

    // Split each triangle into 4 child triangles
    const newIndices: number[] = [];
    for (let t = 0; t < triCount; t++) {
      const a = indexArr[t * 3];
      const b = indexArr[t * 3 + 1];
      const c = indexArr[t * 3 + 2];
      const ab = edges.get(edgeKey(a, b))!.midpointIndex;
      const bc = edges.get(edgeKey(b, c))!.midpointIndex;
      const ca = edges.get(edgeKey(c, a))!.midpointIndex;

      newIndices.push(a, ab, ca);
      newIndices.push(b, bc, ab);
      newIndices.push(c, ca, bc);
      newIndices.push(ab, bc, ca);
    }

    const nextGeo = new THREE.BufferGeometry();
    nextGeo.setAttribute('position', new THREE.Float32BufferAttribute(newPositions, 3));
    if (uvAttr) {
      nextGeo.setAttribute('uv', new THREE.Float32BufferAttribute(newUVs, 2));
    }
    nextGeo.setIndex(newIndices);
    nextGeo.computeVertexNormals();
    if (iter > 0) geo.dispose();
    geo = nextGeo;
  }

  return geo;
}

/**
 * Generates a displaced, vertex-colored, AO-baked terrain mesh extending smoothly
 * to WORLD_RADIUS so outdoor horizons blend naturally into fog.
 */
export function buildTerrainGeometry(
  size = WORLD_RADIUS * 2.1,
  segments = 156,
  dispScale = 1.0,
): { geometry: THREE.BufferGeometry; baseHeights: Float32Array } {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const count = pos.count;
  const baseHeights = new Float32Array(count);
  const colors = new Float32Array(count * 3);

  // First pass: displace vertices
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = groundHeightAt(x, z, dispScale);
    pos.setY(i, h);
    baseHeights[i] = h - 0.65;
    // Tile UVs for rich micro normal/albedo detail
    uv.setXY(i, x * 0.14, z * 0.14);
  }

  geo.computeVertexNormals();
  const nrm = geo.attributes.normal as THREE.BufferAttribute;

  // Second pass: biome splat + baked horizon/cavity Ambient Occlusion into vertex colors
  const cMoss = new THREE.Color('#4a5f32');
  const cMeadow = new THREE.Color('#64763c');
  const cDirt = new THREE.Color('#6c563a');
  const cSand = new THREE.Color('#9d8f72');
  const cRock = new THREE.Color('#6a6c68');
  const cSnow = new THREE.Color('#d8dfe4');
  const tmp = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = nrm.getY(i);
    const slope = 1 - clamp(ny, 0, 1);

    // Local cavity AO by comparing against ring neighbors
    const avgAround =
      (groundHeightAt(x + 2.2, z, dispScale) +
        groundHeightAt(x - 2.2, z, dispScale) +
        groundHeightAt(x, z + 2.2, dispScale) +
        groundHeightAt(x, z - 2.2, dispScale)) *
      0.25;
    const concavity = clamp((avgAround - y) * 0.32, 0, 0.42);
    const ao = 1 - concavity;

    const patchNoise = fbm2(x * 0.055, z * 0.055, 3, 419) * 0.5 + 0.5;
    tmp.copy(cMoss).lerp(cMeadow, smoothstep(0.32, 0.72, patchNoise));

    // Dirt paths near camp clearing
    const campDist = Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.y);
    const campDirt = (1 - smoothstep(2.5, 11.5, campDist)) * 0.52;
    tmp.lerp(cDirt, campDirt);

    // Sandy gravel shoreline around lake
    const shoreMask = 1 - smoothstep(WATER_LEVEL - 0.5, WATER_LEVEL + 1.45, y);
    tmp.lerp(cSand, shoreMask * 0.85);

    // Exposed granite rock on steep slopes
    const rockMask = smoothstep(0.14, 0.36, slope);
    tmp.lerp(cRock, rockMask);

    // High-altitude Tian-Shan snow dusting on distant peaks
    const snowMask = smoothstep(18, 32, y) * (1 - rockMask * 0.45);
    tmp.lerp(cSnow, snowMask * 0.9);

    // Multiply baked vertex AO
    tmp.multiplyScalar(ao);

    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // Provide both uv1 and uv2 for aoMap compatibility across Three.js versions
  geo.setAttribute('uv1', uv.clone());
  geo.setAttribute('uv2', uv.clone());
  geo.computeBoundingSphere();

  return { geometry: geo, baseHeights };
}

/**
 * Generates a subdivided, procedurally displaced organic boulder geometry.
 */
export function buildSubdividedBoulder(radius = 1.0, seed = 17, subdivIterations = 2): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(radius, 0);
  const sub = subdivideLoop(base, subdivIterations);
  base.dispose();

  const pos = sub.attributes.position as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  const colors = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = fbm3(v.x * 1.15 + seed, v.y * 1.15, v.z * 1.15 - seed, 3, seed * 13);
    const ridge = Math.abs(fbm3(v.x * 2.1 - seed, v.y * 1.8, v.z * 2.1 + seed, 2, seed * 29));
    const scale = 1 + n * 0.24 - ridge * 0.1;
    v.multiplyScalar(scale);
    // Flatten underside slightly so boulders seat firmly into terrain
    if (v.y < -radius * 0.25) {
      v.y = -radius * 0.25 + (v.y + radius * 0.25) * 0.35;
    } else {
      v.y *= 0.78;
    }
    pos.setXYZ(i, v.x, v.y, v.z);

    // Spherical/planar UV projection for normal & AO mapping
    uvs[i * 2] = Math.atan2(v.z, v.x) / (Math.PI * 2) + 0.5;
    uvs[i * 2 + 1] = v.y / (radius * 2) + 0.5;

    // Subtle moss tint on upward faces + crevice AO on underside
    const bottomAO = smoothstep(-radius * 0.65, radius * 0.3, v.y);
    const moss = smoothstep(0.15, 0.75, v.y / radius) * 0.18;
    colors[i * 3] = (0.62 - moss * 0.3) * (0.58 + 0.42 * bottomAO);
    colors[i * 3 + 1] = (0.63 + moss * 0.5) * (0.58 + 0.42 * bottomAO);
    colors[i * 3 + 2] = (0.60 - moss * 0.4) * (0.58 + 0.42 * bottomAO);
  }

  sub.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  sub.setAttribute('uv1', new THREE.BufferAttribute(uvs.slice(), 2));
  sub.setAttribute('uv2', new THREE.BufferAttribute(uvs.slice(), 2));
  sub.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  sub.computeVertexNormals();
  // Shift pivot to bottom-center
  sub.computeBoundingBox();
  if (sub.boundingBox) {
    sub.translate(0, -sub.boundingBox.min.y * 0.65, 0);
  }
  return sub;
}

/**
 * Generates smooth tapered pine trunk geometry with flared roots.
 */
export function buildPineTrunkGeometry(height = 10, baseRadius = 0.38): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(baseRadius * 0.18, baseRadius, height, 10, 10, false);
  geo.translate(0, height * 0.5, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const t = y / height;
    const angle = Math.atan2(z, x);
    // Flared root buttresses near base
    const flare = Math.pow(1 - t, 5) * (0.38 + 0.22 * Math.sin(angle * 5));
    const swayX = Math.sin(t * Math.PI * 1.4) * 0.08;
    const bark = fbm2(angle * 2, y * 1.1, 2, 77) * 0.04;
    const rScale = 1 + flare + bark;
    pos.setXYZ(i, x * rScale + swayX, y, z * rScale);
  }
  geo.computeVertexNormals();
  geo.setAttribute('uv1', (geo.attributes.uv as THREE.BufferAttribute).clone());
  geo.setAttribute('uv2', (geo.attributes.uv as THREE.BufferAttribute).clone());
  return geo;
}

/**
 * Builds a lush tiered Tian-Shan spruce canopy mesh (merged multi-tier scalloped cones).
 */
export function buildSpruceCanopyGeometry(height = 9.5, maxRadius = 2.65): THREE.BufferGeometry {
  const tiers = [
    { y: height * 0.24, r: maxRadius * 1.0, h: height * 0.34, seg: 10 },
    { y: height * 0.42, r: maxRadius * 0.84, h: height * 0.31, seg: 10 },
    { y: height * 0.58, r: maxRadius * 0.66, h: height * 0.28, seg: 9 },
    { y: height * 0.72, r: maxRadius * 0.47, h: height * 0.25, seg: 8 },
    { y: height * 0.86, r: maxRadius * 0.28, h: height * 0.21, seg: 7 },
  ];

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vertOffset = 0;

  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti];
    const cone = new THREE.ConeGeometry(tier.r, tier.h, tier.seg, 2, false);
    const p = cone.attributes.position as THREE.BufferAttribute;
    const u = cone.attributes.uv as THREE.BufferAttribute;
    const idx = cone.index!;

    for (let i = 0; i < p.count; i++) {
      let x = p.getX(i);
      let y = p.getY(i);
      let z = p.getZ(i);
      const r = Math.hypot(x, z);
      const ang = Math.atan2(z, x);

      // Scalloped drooping spruce branches
      if (r > 0.05) {
        const droop = Math.sin(ang * (4 + (ti % 2)) + ti * 1.3) * 0.16 + 0.08;
        const radialJut = 0.88 + 0.24 * (0.5 + 0.5 * Math.cos(ang * 5 + ti * 2.1));
        x *= radialJut;
        z *= radialJut;
        y -= (r / tier.r) * (0.28 + droop);
      }

      positions.push(x, y + tier.y + tier.h * 0.35, z);
      uvs.push(u.getX(i) * 2, u.getY(i) * 2);

      // Baked self-AO: darker deep underneath tiers, brighter sunlit tips
      const tipLight = clamp(0.45 + 0.55 * (r / Math.max(tier.r, 0.01)), 0.35, 1.0);
      const tierShade = 0.72 + ti * 0.075;
      const shade = tipLight * tierShade;
      colors.push(shade * 0.88, shade * 1.04, shade * 0.86);
    }

    for (let i = 0; i < idx.count; i++) {
      indices.push(idx.getX(i) + vertOffset);
    }
    vertOffset += p.count;
    cone.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setAttribute('uv1', new THREE.Float32BufferAttribute(uvs.slice(), 2));
  merged.setAttribute('uv2', new THREE.Float32BufferAttribute(uvs.slice(), 2));
  merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  merged.setIndex(indices);
  merged.computeVertexNormals();
  return merged;
}

/**
 * Generates curved crossed grass blade tuft geometry for GPU-instanced wind meadow.
 */
export function buildGrassBladeGeometry(): THREE.BufferGeometry {
  const blades = 3;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let offset = 0;

  for (let b = 0; b < blades; b++) {
    const yaw = (b / blades) * Math.PI * 2 + 0.3;
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const ox = -dz * 0.08 * (b - 1);
    const oz = dx * 0.08 * (b - 1);
    const h = 0.55 + (b % 2) * 0.16;
    const w = 0.055;

    // 3-segment curved blade
    const pts: [number, number, number][] = [
      [ox - dx * w, 0, oz - dz * w],
      [ox + dx * w, 0, oz + dz * w],
      [ox - dx * w * 0.65 + dz * 0.04, h * 0.52, oz - dz * w * 0.65 - dx * 0.04],
      [ox + dx * w * 0.65 + dz * 0.04, h * 0.52, oz + dz * w * 0.65 - dx * 0.04],
      [ox + dz * 0.12, h, oz - dx * 0.12],
    ];
    for (let i = 0; i < pts.length; i++) {
      positions.push(pts[i][0], pts[i][1], pts[i][2]);
      const v = i < 2 ? 0 : i < 4 ? 0.55 : 1;
      uvs.push(i % 2, v);
      // Root AO darkening
      const ao = 0.38 + v * 0.68;
      colors.push(ao * 0.85, ao * 1.05, ao * 0.62);
    }
    indices.push(offset, offset + 1, offset + 2);
    indices.push(offset + 1, offset + 3, offset + 2);
    indices.push(offset + 2, offset + 3, offset + 4);
    offset += 5;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Generates composite A-frame timber shelter group pivoted at bottom center.
 */
export function buildShelterGroup(
  barkMat: THREE.Material,
  woodMat: THREE.Material,
  leafMat: THREE.Material,
  clothMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const logGeo = new THREE.CylinderGeometry(0.11, 0.13, 3.2, 8);
  const ridgeGeo = new THREE.CylinderGeometry(0.11, 0.12, 3.1, 8);
  ridgeGeo.rotateX(Math.PI / 2);

  // Ridge beam
  const ridge = new THREE.Mesh(ridgeGeo, barkMat);
  ridge.position.set(0, 2.05, 0);
  ridge.castShadow = true;
  ridge.receiveShadow = true;
  g.add(ridge);

  // A-frame support pairs
  for (const z of [-1.25, 0, 1.25]) {
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(logGeo, barkMat);
      pole.position.set(side * 0.82, 1.08, z);
      pole.rotation.z = side * 0.62;
      pole.castShadow = true;
      pole.receiveShadow = true;
      g.add(pole);
    }
  }

  // Timber sleeping platform inside
  const deckGeo = new THREE.BoxGeometry(2.3, 0.14, 2.55);
  const deck = new THREE.Mesh(deckGeo, woodMat);
  deck.position.set(0, 0.12, 0);
  deck.castShadow = true;
  deck.receiveShadow = true;
  g.add(deck);

  // Woven sleeping mat with warm Central-Asian kilim accent
  const matGeo = new THREE.BoxGeometry(1.15, 0.06, 2.05);
  const bed = new THREE.Mesh(matGeo, clothMat);
  bed.position.set(0, 0.22, 0);
  bed.receiveShadow = true;
  g.add(bed);

  // Sloped branch/thatch roof panels
  const roofGeo = new THREE.BoxGeometry(2.05, 0.13, 3.05);
  for (const side of [-1, 1]) {
    const roof = new THREE.Mesh(roofGeo, leafMat);
    roof.position.set(side * 0.78, 1.22, 0);
    roof.rotation.z = -side * 0.94;
    roof.castShadow = true;
    roof.receiveShadow = true;
    g.add(roof);
  }

  // Back log wall closing shelter rear
  const wallLogGeo = new THREE.CylinderGeometry(0.085, 0.095, 1.0, 7);
  wallLogGeo.rotateZ(Math.PI / 2);
  for (let row = 0; row < 6; row++) {
    const y = 0.28 + row * 0.24;
    const width = Math.max(0.5, 2.5 - row * 0.34);
    const wl = new THREE.Mesh(wallLogGeo, woodMat);
    wl.scale.set(1, width, 1);
    wl.position.set(0, y, -1.32);
    wl.castShadow = true;
    wl.receiveShadow = true;
    g.add(wl);
  }

  return g;
}

/**
 * Generates composite stone-ring campfire with crossed split logs & ash bed.
 */
export function buildCampfireGroup(
  stoneMat: THREE.Material,
  barkMat: THREE.Material,
  ashMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  // Ash mound base
  const ash = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.85, 0.12, 12), ashMat);
  ash.position.y = 0.05;
  ash.receiveShadow = true;
  g.add(ash);

  // Subdivided stone ring around campfire
  const stoneGeo = buildSubdividedBoulder(0.24, 31, 1);
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const s = new THREE.Mesh(stoneGeo, stoneMat);
    s.position.set(Math.cos(a) * 0.78, 0.0, Math.sin(a) * 0.78);
    s.rotation.y = a + i * 0.7;
    s.scale.set(0.95 + (i % 3) * 0.12, 0.78, 0.85);
    s.castShadow = true;
    s.receiveShadow = true;
    g.add(s);
  }

  // Crossed firewood logs in teepee formation
  const logGeo = new THREE.CylinderGeometry(0.065, 0.085, 0.95, 7);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.25;
    const log = new THREE.Mesh(logGeo, barkMat);
    log.position.set(Math.cos(a) * 0.2, 0.26, Math.sin(a) * 0.2);
    log.rotation.order = 'YXZ';
    log.rotation.y = -a + Math.PI / 2;
    log.rotation.x = 0.62;
    log.castShadow = true;
    log.receiveShadow = true;
    g.add(log);
  }

  return g;
}

/**
 * Generates composite defensive palisade wall section.
 */
export function buildPalisadeGroup(barkMat: THREE.Material, ropeMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const stakeGeo = new THREE.CylinderGeometry(0.03, 0.125, 2.35, 7);
  stakeGeo.translate(0, 1.17, 0);

  for (let i = 0; i < 7; i++) {
    const x = (i - 3) * 0.27;
    const stake = new THREE.Mesh(stakeGeo, barkMat);
    stake.position.set(x, 0, (i % 2) * 0.03);
    stake.scale.y = 0.92 + (i % 3) * 0.08;
    stake.castShadow = true;
    stake.receiveShadow = true;
    g.add(stake);
  }

  // Horizontal cross-beam lashed across stakes
  const railGeo = new THREE.CylinderGeometry(0.065, 0.065, 2.0, 6);
  railGeo.rotateZ(Math.PI / 2);
  for (const ry of [0.65, 1.45]) {
    const rail = new THREE.Mesh(railGeo, ropeMat);
    rail.position.set(0, ry, 0.11);
    rail.castShadow = true;
    g.add(rail);
  }

  return g;
}
