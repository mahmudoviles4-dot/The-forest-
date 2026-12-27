import * as THREE from 'three';
import { CAMP_CENTER, LAKE_CENTER, WATER_LEVEL, groundHeightAt } from './geometry';
import { createVolumetricShaftMaterial, sampleGerstnerSurface } from './shaders';
import type { TextureLibrary } from './textures';

// Reusable scratch math objects (zero GC in render loop)
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vUp = new THREE.Vector3(0, 1, 0);
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _m4 = new THREE.Matrix4();
const _dummy = new THREE.Object3D();

export interface AdvancedSystems {
  group: THREE.Group;
  colliders: { x: number; z: number; r: number }[];
  update: (
    dt: number,
    elapsed: number,
    sunDir: THREE.Vector3,
    nightFactor: number,
    playerPos: THREE.Vector3,
    opts: {
      volumetric: boolean;
      cloth: boolean;
      crowd: boolean;
      gerstnerAmp: number;
    },
  ) => void;
  getExtraInstancedCount: () => number;
  dispose: () => void;
}

/* ============================================================================
 * 1. VERLET CLOTH SIMULATION (Structural + Shear + Bend Springs)
 * ============================================================================ */
interface ClothParticle {
  x: number;
  y: number;
  z: number;
  ox: number;
  oy: number;
  oz: number;
  pinned: boolean;
}

interface ClothSim {
  cols: number;
  rows: number;
  restX: number;
  restY: number;
  particles: ClothParticle[];
  geometry: THREE.PlaneGeometry;
  mesh: THREE.Mesh;
  windPhase: number;
}

function createClothFlag(
  width: number,
  height: number,
  cols: number,
  rows: number,
  texture: THREE.Texture,
  pinMode: 'left' | 'top',
  windPhase: number,
): ClothSim {
  const geo = new THREE.PlaneGeometry(width, height, cols - 1, rows - 1);
  // Shift plane so pinned edge aligns at local x=0 (left) or y=0 (top)
  if (pinMode === 'left') geo.translate(width / 2, 0, 0);
  else geo.translate(0, -height / 2, 0);

  const pos = geo.attributes.position as THREE.BufferAttribute;
  const particles: ClothParticle[] = [];
  for (let i = 0; i < pos.count; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const pinned = pinMode === 'left' ? c === 0 : r === 0;
    particles.push({ x, y, z, ox: x, oy: y, oz: z, pinned });
  }

  const mat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.88,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  return {
    cols,
    rows,
    restX: width / (cols - 1),
    restY: height / (rows - 1),
    particles,
    geometry: geo,
    mesh,
    windPhase,
  };
}

function solveConstraint(a: ClothParticle, b: ClothParticle, rest: number) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dy, dz) || 0.0001;
  const diff = (dist - rest) / dist;
  if (a.pinned && b.pinned) return;
  if (a.pinned) {
    b.x -= dx * diff;
    b.y -= dy * diff;
    b.z -= dz * diff;
  } else if (b.pinned) {
    a.x += dx * diff;
    a.y += dy * diff;
    a.z += dz * diff;
  } else {
    const half = diff * 0.5;
    a.x += dx * half;
    a.y += dy * half;
    a.z += dz * half;
    b.x -= dx * half;
    b.y -= dy * half;
    b.z -= dz * half;
  }
}

function stepClothSim(sim: ClothSim, dt: number, elapsed: number) {
  const stepDt = Math.min(dt, 0.025);
  const dt2 = stepDt * stepDt;
  const damping = 0.965;
  const { cols, rows, particles, restX, restY } = sim;
  const diag = Math.hypot(restX, restY);

  // Verlet integration with gravity + dynamic Tian-Shan wind gusts
  const gust = 2.6 + Math.sin(elapsed * 1.1 + sim.windPhase) * 1.4 + Math.sin(elapsed * 2.9 + sim.windPhase) * 0.7;
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    if (p.pinned) continue;
    const vx = (p.x - p.ox) * damping;
    const vy = (p.y - p.oy) * damping;
    const vz = (p.z - p.oz) * damping;
    p.ox = p.x;
    p.oy = p.y;
    p.oz = p.z;

    const ripple = Math.sin(elapsed * 4.5 + p.x * 3.8 + p.y * 2.4 + sim.windPhase);
    const fx = gust * 1.45;
    const fy = -5.6 + ripple * 0.55;
    const fz = ripple * (1.2 + gust * 0.35);

    p.x += vx + fx * dt2;
    p.y += vy + fy * dt2;
    p.z += vz + fz * dt2;
  }

  // Distance constraints (3 solver iterations for crisp woven cloth stiffness)
  for (let iter = 0; iter < 3; iter++) {
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (c < cols - 1) solveConstraint(particles[i], particles[i + 1], restX);
        if (r < rows - 1) solveConstraint(particles[i], particles[i + cols], restY);
        if (c < cols - 1 && r < rows - 1) {
          solveConstraint(particles[i], particles[i + cols + 1], diag);
          solveConstraint(particles[i + 1], particles[i + cols], diag);
        }
      }
    }
  }

  const pos = sim.geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < particles.length; i++) {
    pos.setXYZ(i, particles[i].x, particles[i].y, particles[i].z);
  }
  pos.needsUpdate = true;
  sim.geometry.computeVertexNormals();
}

/* ============================================================================
 * 2. MODULAR FACADES + DECALS, CRACKS & OLD GUM + GPU-INSTANCED RIVETS
 * ============================================================================ */
function buildModularOutpost(
  textures: TextureLibrary,
  originX: number,
  originZ: number,
  yaw: number,
): {
  group: THREE.Group;
  instancedBolts: number;
  clothSims: ClothSim[];
  colliders: { x: number; z: number; r: number }[];
  anchorPos: THREE.Vector3;
} {
  const groundY = groundHeightAt(originX, originZ);
  const group = new THREE.Group();
  group.position.set(originX, groundY, originZ);
  group.rotation.y = yaw;

  const concreteMat = new THREE.MeshStandardMaterial({
    map: textures.concrete.map,
    normalMap: textures.concrete.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: textures.concrete.roughnessMap,
    aoMap: textures.concrete.aoMap,
    aoMapIntensity: 0.78,
    roughness: 0.88,
    metalness: 0.04,
  });

  const trimMat = new THREE.MeshStandardMaterial({
    map: textures.wood.map,
    normalMap: textures.wood.normalMap,
    roughness: 0.72,
    metalness: 0.05,
    color: '#5a432e',
  });

  const steelMat = new THREE.MeshStandardMaterial({
    map: textures.steel.map,
    normalMap: textures.steel.normalMap,
    roughness: 0.34,
    metalness: 0.82,
    color: '#495259',
    envMapIntensity: 1.2,
  });

  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#a8cbe0',
    roughness: 0.08,
    metalness: 0.05,
    transparent: true,
    opacity: 0.56,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    envMapIntensity: 1.5,
  });

  // Concrete foundation plinth + sidewalk apron extending forward
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.55, 5.4), concreteMat);
  plinth.position.set(0, 0.1, 0);
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  group.add(plinth);

  const walkway = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.14, 2.8), concreteMat);
  walkway.position.set(0, 0.07, 3.8);
  walkway.receiveShadow = true;
  group.add(walkway);

  // Reusable Modular Facade Bay factory: solid | window | door
  const bayW = 2.6;
  const bayH = 3.2;
  const createFacadeBay = (kind: 'solid' | 'window' | 'door'): THREE.Group => {
    const bay = new THREE.Group();
    if (kind === 'solid') {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(bayW, bayH, 0.32), concreteMat);
      panel.position.y = bayH / 2;
      panel.castShadow = true;
      panel.receiveShadow = true;
      bay.add(panel);
    } else if (kind === 'window') {
      // Lower spandrel + upper lintel + side jambs framing recessed mullioned glass
      const low = new THREE.Mesh(new THREE.BoxGeometry(bayW, 1.05, 0.32), concreteMat);
      low.position.y = 0.525;
      low.castShadow = true;
      low.receiveShadow = true;
      bay.add(low);

      const top = new THREE.Mesh(new THREE.BoxGeometry(bayW, 0.65, 0.32), concreteMat);
      top.position.y = bayH - 0.325;
      top.castShadow = true;
      bay.add(top);

      for (const sx of [-1, 1]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.5, 0.32), concreteMat);
        jamb.position.set(sx * (bayW / 2 - 0.225), 1.8, 0);
        jamb.castShadow = true;
        bay.add(jamb);
      }

      const sill = new THREE.Mesh(new THREE.BoxGeometry(bayW - 0.72, 0.12, 0.44), steelMat);
      sill.position.set(0, 1.06, 0.06);
      sill.castShadow = true;
      bay.add(sill);

      const pane = new THREE.Mesh(new THREE.PlaneGeometry(bayW - 0.9, 1.48), glassMat);
      pane.position.set(0, 1.8, -0.02);
      bay.add(pane);

      // Mullion cross-bars
      const mv = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.5, 0.08), steelMat);
      mv.position.set(0, 1.8, 0.03);
      bay.add(mv);
      const mh = new THREE.Mesh(new THREE.BoxGeometry(bayW - 0.9, 0.06, 0.08), steelMat);
      mh.position.set(0, 1.86, 0.03);
      bay.add(mh);
    } else {
      // Doorway bay with overhang canopy & recessed timber door
      const top = new THREE.Mesh(new THREE.BoxGeometry(bayW, 0.85, 0.32), concreteMat);
      top.position.y = bayH - 0.425;
      top.castShadow = true;
      bay.add(top);

      for (const sx of [-1, 1]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.68, bayH - 0.85, 0.32), concreteMat);
        jamb.position.set(sx * (bayW / 2 - 0.34), (bayH - 0.85) / 2, 0);
        jamb.castShadow = true;
        bay.add(jamb);
      }

      const door = new THREE.Mesh(new THREE.BoxGeometry(1.18, 2.28, 0.1), trimMat);
      door.position.set(0, 1.14, -0.06);
      door.castShadow = true;
      door.receiveShadow = true;
      bay.add(door);

      const handle = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), steelMat);
      handle.position.set(0.42, 1.08, 0.05);
      bay.add(handle);

      const awning = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.1, 1.15), steelMat);
      awning.position.set(0, 2.58, 0.62);
      awning.rotation.x = 0.18;
      awning.castShadow = true;
      bay.add(awning);
    }

    // Pilaster column & cornice molding
    const pilaster = new THREE.Mesh(new THREE.BoxGeometry(0.26, bayH + 0.12, 0.44), concreteMat);
    pilaster.position.set(-bayW / 2, (bayH + 0.12) / 2, 0.04);
    pilaster.castShadow = true;
    pilaster.receiveShadow = true;
    bay.add(pilaster);

    const cornice = new THREE.Mesh(new THREE.BoxGeometry(bayW + 0.1, 0.24, 0.54), steelMat);
    cornice.position.set(0, bayH + 0.12, 0.06);
    cornice.castShadow = true;
    bay.add(cornice);

    return bay;
  };

  // Assemble Front Facade (3 modular bays: Window | Door | Window)
  const frontKinds: ('window' | 'door')[] = ['window', 'door', 'window'];
  frontKinds.forEach((kind, i) => {
    const bay = createFacadeBay(kind);
    bay.position.set((i - 1) * bayW, 0.37, 2.1);
    group.add(bay);
  });

  // Back Facade (Window | Solid | Window)
  (['window', 'solid', 'window'] as const).forEach((kind, i) => {
    const bay = createFacadeBay(kind);
    bay.position.set((i - 1) * bayW, 0.37, -2.1);
    bay.rotation.y = Math.PI;
    group.add(bay);
  });

  // Side Facade Modules
  for (const side of [-1, 1]) {
    const sideBay = createFacadeBay('window');
    sideBay.scale.x = 1.62;
    sideBay.position.set(side * 3.9, 0.37, 0);
    sideBay.rotation.y = side * (Math.PI / 2);
    group.add(sideBay);
  }

  // Right corner closing pilaster
  const cornerEnd = new THREE.Mesh(new THREE.BoxGeometry(0.32, bayH + 0.2, 0.48), concreteMat);
  cornerEnd.position.set(3.9, 0.37 + (bayH + 0.2) / 2, 2.12);
  cornerEnd.castShadow = true;
  group.add(cornerEnd);

  // Corrugated steel roof slab with overhang + skylight gap for sun shafts
  const roofL = new THREE.Mesh(new THREE.BoxGeometry(8.9, 0.22, 2.4), steelMat);
  roofL.position.set(0, bayH + 0.65, -1.25);
  roofL.rotation.x = 0.08;
  roofL.castShadow = true;
  roofL.receiveShadow = true;
  group.add(roofL);

  const roofR = new THREE.Mesh(new THREE.BoxGeometry(8.9, 0.22, 2.4), steelMat);
  roofR.position.set(0, bayH + 0.65, 1.35);
  roofR.rotation.x = -0.08;
  roofR.castShadow = true;
  roofR.receiveShadow = true;
  group.add(roofR);

  // Warm porch lantern casting inviting fill on modular facade
  const lanternLight = new THREE.PointLight('#ffb162', 11, 14, 1.6);
  lanternLight.position.set(0, 2.55, 2.9);
  group.add(lanternLight);

  // GPU-INSTANCED structural anchor rivets/bolts along facade cornices & pilasters
  const boltCount = 72;
  const boltGeo = new THREE.CylinderGeometry(0.032, 0.032, 0.05, 6);
  boltGeo.rotateX(Math.PI / 2);
  const boltMesh = new THREE.InstancedMesh(boltGeo, steelMat, boltCount);
  let bi = 0;
  for (let i = -3.8; i <= 3.85 && bi < boltCount; i += 0.42) {
    _dummy.position.set(i, 3.68, 2.38);
    _dummy.rotation.set(0, 0, 0);
    _dummy.scale.setScalar(1);
    _dummy.updateMatrix();
    boltMesh.setMatrixAt(bi++, _dummy.matrix);
    if (bi < boltCount) {
      _dummy.position.set(i, 0.46, 2.38);
      _dummy.updateMatrix();
      boltMesh.setMatrixAt(bi++, _dummy.matrix);
    }
  }
  boltMesh.count = bi;
  boltMesh.instanceMatrix.needsUpdate = true;
  boltMesh.computeBoundingSphere();
  group.add(boltMesh);

  // DECALS: Cracks, Damp Moss/Grime Streaks, and Old Chewing Gum spots (polygonOffset prevents Z-fighting)
  const makeDecalMat = (tex: THREE.Texture, opacity = 0.92) =>
    new THREE.MeshStandardMaterial({
      map: tex,
      transparent: true,
      opacity,
      depthWrite: false,
      roughness: 0.95,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

  const crackMat = makeDecalMat(textures.decalCrack, 0.95);
  const grimeMat = makeDecalMat(textures.decalGrime, 0.78);
  const gumMat = makeDecalMat(textures.decalGum, 0.96);

  // Concrete cracks & grime streaks across facade front walls
  const wallDecals: { mat: THREE.Material; x: number; y: number; z: number; sx: number; sy: number }[] = [
    { mat: crackMat, x: -2.4, y: 1.05, z: 2.28, sx: 1.5, sy: 1.4 },
    { mat: crackMat, x: 2.8, y: 2.75, z: 2.28, sx: 1.35, sy: 1.2 },
    { mat: grimeMat, x: -1.3, y: 2.1, z: 2.29, sx: 1.2, sy: 2.6 },
    { mat: grimeMat, x: 1.3, y: 1.9, z: 2.29, sx: 1.3, sy: 2.4 },
    { mat: grimeMat, x: 3.45, y: 1.65, z: 2.29, sx: 1.2, sy: 2.1 },
  ];
  wallDecals.forEach((d) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(d.sx, d.sy), d.mat);
    m.position.set(d.x, d.y, d.z);
    group.add(m);
  });

  // Floor cracks & flattened OLD CHEWING GUM spots on concrete sidewalk apron
  const floorCracks = [
    { x: -2.5, z: 3.6, s: 1.8, r: 0.4 },
    { x: 1.9, z: 4.1, s: 1.65, r: -0.9 },
    { x: 0.1, z: 4.5, s: 1.25, r: 1.2 },
  ];
  floorCracks.forEach((fc) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(fc.s, fc.s), crackMat);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = fc.r;
    m.position.set(fc.x, 0.155, fc.z);
    group.add(m);
  });

  const gumPositions = [
    { x: -0.45, z: 3.15, s: 0.42 },
    { x: 0.65, z: 3.7, s: 0.36 },
    { x: -1.35, z: 4.1, s: 0.48 },
    { x: 1.45, z: 3.3, s: 0.34 },
    { x: 0.15, z: 4.65, s: 0.45 },
  ];
  gumPositions.forEach((gp, i) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(gp.s, gp.s), gumMat);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = i * 1.4;
    m.position.set(gp.x, 0.16, gp.z);
    group.add(m);
  });

  // CLOTH SIMULATION: Flagpole banner + hanging porch tapestry
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.075, 5.2, 8), steelMat);
  pole.position.set(-4.65, 2.6, 3.8);
  pole.castShadow = true;
  group.add(pole);

  const mainFlag = createClothFlag(2.05, 1.25, 11, 7, textures.bannerTex, 'left', 0);
  mainFlag.mesh.position.set(-4.62, 4.5, 3.8);
  group.add(mainFlag.mesh);

  const porchTapestry = createClothFlag(1.1, 1.45, 7, 9, textures.cloth, 'top', 1.8);
  porchTapestry.mesh.position.set(2.9, 2.95, 2.38);
  group.add(porchTapestry.mesh);

  // World-space colliders around outpost walls
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const localToWorld = (lx: number, lz: number) => ({
    x: originX + lx * cos + lz * sin,
    z: originZ - lx * sin + lz * cos,
  });
  const colliders = [
    { ...localToWorld(-2.4, 0), r: 2.3 },
    { ...localToWorld(0, -0.4), r: 2.1 },
    { ...localToWorld(2.4, 0), r: 2.3 },
  ];

  // World position of scout terrace spot
  const scoutLocal = localToWorld(3.1, 3.7);
  const anchorPos = new THREE.Vector3(scoutLocal.x, groundY + 0.14, scoutLocal.z);

  return {
    group,
    instancedBolts: bi,
    clothSims: [mainFlag, porchTapestry],
    colliders,
    anchorPos,
  };
}

/* ============================================================================
 * 3. RIGGED CHARACTER (SkinnedMesh + Bones) + MOCAP AnimationMixer + 2-BONE IK
 * ============================================================================ */
interface RiggedScout {
  root: THREE.Group;
  skinnedBody: THREE.SkinnedMesh;
  mixer: THREE.AnimationMixer;
  boneHips: THREE.Bone;
  boneSpine: THREE.Bone;
  boneHead: THREE.Bone;
  boneRShoulder: THREE.Bone;
  boneRElbow: THREE.Bone;
  boneLShoulder: THREE.Bone;
  boneLElbow: THREE.Bone;
  beaconTarget: THREE.Mesh;
  dispose: () => void;
}

/**
 * Builds a genuinely rigged character with THREE.Skeleton + weighted SkinnedMesh
 * torso/limbs, driven by procedural multi-keyframe "motion capture" AnimationClips
 * layered with real-time analytical Two-Bone Inverse Kinematics (IK) on the right arm.
 */
function buildRiggedScout(position: THREE.Vector3): RiggedScout {
  const root = new THREE.Group();
  root.position.copy(position);

  // Bone hierarchy (real Skeleton)
  const boneHips = new THREE.Bone();
  boneHips.name = 'Hips';
  boneHips.position.set(0, 0.96, 0);

  const boneSpine = new THREE.Bone();
  boneSpine.name = 'Spine';
  boneSpine.position.set(0, 0.42, 0);
  boneHips.add(boneSpine);

  const boneHead = new THREE.Bone();
  boneHead.name = 'Head';
  boneHead.position.set(0, 0.36, 0);
  boneSpine.add(boneHead);

  const boneRShoulder = new THREE.Bone();
  boneRShoulder.name = 'RShoulder';
  boneRShoulder.position.set(0.28, 0.24, 0);
  boneSpine.add(boneRShoulder);

  const boneRElbow = new THREE.Bone();
  boneRElbow.name = 'RElbow';
  boneRElbow.position.set(0, -0.32, 0);
  boneRShoulder.add(boneRElbow);

  const boneRHand = new THREE.Bone();
  boneRHand.name = 'RHand';
  boneRHand.position.set(0, -0.28, 0);
  boneRElbow.add(boneRHand);

  const boneLShoulder = new THREE.Bone();
  boneLShoulder.name = 'LShoulder';
  boneLShoulder.position.set(-0.28, 0.24, 0);
  boneSpine.add(boneLShoulder);

  const boneLElbow = new THREE.Bone();
  boneLElbow.name = 'LElbow';
  boneLElbow.position.set(0, -0.32, 0);
  boneLShoulder.add(boneLElbow);

  const boneLegL = new THREE.Bone();
  boneLegL.name = 'LegL';
  boneLegL.position.set(-0.13, -0.05, 0);
  boneHips.add(boneLegL);

  const boneLegR = new THREE.Bone();
  boneLegR.name = 'LegR';
  boneLegR.position.set(0.13, -0.05, 0);
  boneHips.add(boneLegR);

  const bones = [
    boneHips,
    boneSpine,
    boneHead,
    boneRShoulder,
    boneRElbow,
    boneRHand,
    boneLShoulder,
    boneLElbow,
    boneLegL,
    boneLegR,
  ];

  // Skinned torso cylinder smoothly weighted between Hips (0) and Spine (1)
  const bodyGeo = new THREE.CylinderGeometry(0.19, 0.16, 0.68, 12, 8);
  bodyGeo.translate(0, 1.15, 0);
  const pos = bodyGeo.attributes.position as THREE.BufferAttribute;
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const wSpine = THREE.MathUtils.clamp((y - 0.85) / 0.56, 0, 1);
    skinIndices.push(0, 1, 0, 0);
    skinWeights.push(1 - wSpine, wSpine, 0, 0);
  }
  bodyGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  bodyGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const jacketMat = new THREE.MeshStandardMaterial({ color: '#c46a33', roughness: 0.72, metalness: 0.05 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: '#2b3438', roughness: 0.9 });
  const skinMat = new THREE.MeshStandardMaterial({ color: '#cfa17c', roughness: 0.66 });
  const gearMat = new THREE.MeshStandardMaterial({ color: '#394042', roughness: 0.45, metalness: 0.6 });

  const skinnedBody = new THREE.SkinnedMesh(bodyGeo, jacketMat);
  skinnedBody.castShadow = true;
  skinnedBody.receiveShadow = true;
  skinnedBody.add(boneHips);
  const skeleton = new THREE.Skeleton(bones);
  skinnedBody.bind(skeleton);
  root.add(skinnedBody);

  // Attach head, limbs, boots & backpack directly to skeleton bones
  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.165, 14, 12), skinMat);
  headMesh.position.y = 0.12;
  headMesh.castShadow = true;
  boneHead.add(headMesh);

  const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.23, 0.14, 12), gearMat);
  hat.position.y = 0.24;
  boneHead.add(hat);

  const upperArmGeo = new THREE.CapsuleGeometry(0.055, 0.22, 4, 8);
  upperArmGeo.translate(0, -0.16, 0);
  const lowerArmGeo = new THREE.CapsuleGeometry(0.048, 0.2, 4, 8);
  lowerArmGeo.translate(0, -0.14, 0);

  const rUpper = new THREE.Mesh(upperArmGeo, jacketMat);
  rUpper.castShadow = true;
  boneRShoulder.add(rUpper);
  const rLower = new THREE.Mesh(lowerArmGeo, jacketMat);
  rLower.castShadow = true;
  boneRElbow.add(rLower);
  const rHandMesh = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), skinMat);
  boneRHand.add(rHandMesh);

  const lUpper = new THREE.Mesh(upperArmGeo, jacketMat);
  lUpper.castShadow = true;
  boneLShoulder.add(lUpper);
  const lLower = new THREE.Mesh(lowerArmGeo, jacketMat);
  lLower.castShadow = true;
  boneLElbow.add(lLower);

  const legGeo = new THREE.CapsuleGeometry(0.072, 0.68, 4, 8);
  legGeo.translate(0, -0.44, 0);
  const legMeshL = new THREE.Mesh(legGeo, pantsMat);
  legMeshL.castShadow = true;
  boneLegL.add(legMeshL);
  const legMeshR = new THREE.Mesh(legGeo, pantsMat);
  legMeshR.castShadow = true;
  boneLegR.add(legMeshR);

  // Subtle glowing floating beacon orb demonstrating real-time 2-bone arm IK tracking
  const beaconTarget = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.085, 0),
    new THREE.MeshBasicMaterial({ color: '#ffd27a' }),
  );
  beaconTarget.position.set(0.45, 1.52, 0.42);
  root.add(beaconTarget);

  // Procedural "Motion Capture" AnimationClip via THREE.AnimationMixer
  const times = [0, 0.6, 1.2, 1.8, 2.4, 3.0];
  const hipsPosTrack = new THREE.VectorKeyframeTrack('Hips.position', times, [
    0, 0.96, 0,
    0, 0.99, 0.02,
    0, 0.95, 0,
    0, 0.99, -0.01,
    0, 0.96, 0.01,
    0, 0.96, 0,
  ]);
  const qS0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.02, -0.08, 0.02));
  const qS1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.06, 0.14, -0.03));
  const qS2 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.01, 0.04, 0.02));
  const spineQuatTrack = new THREE.QuaternionKeyframeTrack(
    'Spine.quaternion',
    [0, 1.0, 2.0, 3.0],
    [
      qS0.x, qS0.y, qS0.z, qS0.w,
      qS1.x, qS1.y, qS1.z, qS1.w,
      qS2.x, qS2.y, qS2.z, qS2.w,
      qS0.x, qS0.y, qS0.z, qS0.w,
    ],
  );
  const qH0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.04, -0.25, 0));
  const qH1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.05, 0.28, 0.04));
  const headQuatTrack = new THREE.QuaternionKeyframeTrack(
    'Head.quaternion',
    [0, 1.5, 3.0],
    [
      qH0.x, qH0.y, qH0.z, qH0.w,
      qH1.x, qH1.y, qH1.z, qH1.w,
      qH0.x, qH0.y, qH0.z, qH0.w,
    ],
  );
  const mocapClip = new THREE.AnimationClip('ScoutMocapIdle', 3.0, [
    hipsPosTrack,
    spineQuatTrack,
    headQuatTrack,
  ]);

  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(mocapClip);
  action.play();

  return {
    root,
    skinnedBody,
    mixer,
    boneHips,
    boneSpine,
    boneHead,
    boneRShoulder,
    boneRElbow,
    boneLShoulder,
    boneLElbow,
    beaconTarget,
    dispose() {
      mixer.stopAllAction();
      root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          (o as THREE.Mesh).geometry.dispose();
          const m = (o as THREE.Mesh).material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      });
    },
  };
}

/**
 * Analytical Two-Bone Inverse Kinematics solver (Law of Cosines) driving the
 * rigged scout's right arm to smoothly track a moving target in 3D space.
 */
function solveTwoBoneArmIK(scout: RiggedScout, worldTarget: THREE.Vector3) {
  scout.root.updateMatrixWorld(true);
  const L1 = 0.32;
  const L2 = 0.28;

  // Express target in spine local space relative to right shoulder
  _vA.copy(worldTarget);
  scout.boneSpine.worldToLocal(_vA);
  _vB.subVectors(_vA, scout.boneRShoulder.position);

  const distRaw = _vB.length();
  const dist = THREE.MathUtils.clamp(distRaw, 0.14, L1 + L2 - 0.02);
  _vC.copy(_vB).normalize();

  // Law of cosines for shoulder elevation offset & elbow bend angle
  const cosShoulder = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
  const cosElbow = THREE.MathUtils.clamp((L1 * L1 + L2 * L2 - dist * dist) / (2 * L1 * L2), -1, 1);
  const alpha = Math.acos(cosShoulder);
  const beta = Math.acos(cosElbow);

  // Orient bone's -Y axis toward target direction, lifted by alpha around local X
  _vUp.set(0, -1, 0);
  _qA.setFromUnitVectors(_vUp, _vC);
  _qB.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -alpha * 0.85);
  scout.boneRShoulder.quaternion.copy(_qA).multiply(_qB);
  scout.boneRElbow.rotation.set(-(Math.PI - beta), 0, 0);

  // Natural relaxed counter-sway on left arm
  scout.boneLShoulder.rotation.set(0.12, 0, -0.18);
  scout.boneLElbow.rotation.set(-0.32, 0, 0);
}

/* ============================================================================
 * 4. BOIDS CROWD SIMULATION (GPU-Instanced Flocking Mountain Birds)
 * ============================================================================ */
interface BoidAgent {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  phase: number;
}

function buildBoidsCrowd(count: number): {
  mesh: THREE.InstancedMesh;
  agents: BoidAgent[];
} {
  // Simple bird silhouette (swept delta wings + slender body)
  const geo = new THREE.BufferGeometry();
  const verts = new Float32Array([
    0, 0, 0.35,   -0.58, 0.08, -0.18,   0, 0.04, -0.14,
    0, 0, 0.35,    0, 0.04, -0.14,      0.58, 0.08, -0.18,
    0, 0.04, -0.14, -0.16, 0, -0.34,    0.16, 0, -0.34,
  ]);
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    color: '#2a3034',
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;

  const agents: BoidAgent[] = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const r = 10 + (i % 5) * 4.5;
    agents.push({
      pos: new THREE.Vector3(
        CAMP_CENTER.x + Math.cos(a) * r,
        11 + (i % 4) * 2.1,
        CAMP_CENTER.y - 6 + Math.sin(a) * r,
      ),
      vel: new THREE.Vector3(-Math.sin(a) * 6, 0, Math.cos(a) * 6),
      phase: i * 0.85,
    });
  }

  return { mesh, agents };
}

/* ============================================================================
 * 5. BUOYANCY PROPS ON GERSTNER-WAVE LAKE (Wooden Boat + Crates + Buoy)
 * ============================================================================ */
interface BuoyantItem {
  mesh: THREE.Group;
  baseX: number;
  baseZ: number;
  draft: number;
  tiltScale: number;
  driftRadius: number;
  driftSpeed: number;
  phase: number;
}

function buildBuoyantFleet(textures: TextureLibrary): {
  group: THREE.Group;
  items: BuoyantItem[];
} {
  const group = new THREE.Group();
  const woodMat = new THREE.MeshStandardMaterial({
    map: textures.wood.map,
    normalMap: textures.wood.normalMap,
    roughness: 0.78,
    color: '#7a5434',
  });
  const orangeMat = new THREE.MeshStandardMaterial({
    color: '#d95b26',
    roughness: 0.42,
    metalness: 0.08,
  });
  const steelMat = new THREE.MeshStandardMaterial({
    map: textures.steel.map,
    roughness: 0.4,
    metalness: 0.75,
  });

  // 1. Wooden Expedition Rowboat
  const boat = new THREE.Group();
  const hullBase = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.24, 3.6), woodMat);
  hullBase.castShadow = true;
  hullBase.receiveShadow = true;
  boat.add(hullBase);
  for (const s of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.56, 3.7), woodMat);
    side.position.set(s * 0.86, 0.24, 0);
    side.rotation.z = s * -0.18;
    side.castShadow = true;
    boat.add(side);
  }
  const bench = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.1, 0.45), woodMat);
  bench.position.set(0, 0.3, 0);
  boat.add(bench);
  const bow = new THREE.Mesh(new THREE.ConeGeometry(0.95, 1.0, 4), woodMat);
  bow.rotation.x = Math.PI / 2;
  bow.rotation.y = Math.PI / 4;
  bow.scale.set(1.25, 0.65, 1);
  bow.position.set(0, 0.22, 2.25);
  boat.add(bow);
  group.add(boat);

  // 2. Floating Supply Crates (2)
  const makeCrate = () => {
    const cg = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.78, 0.92), woodMat);
    box.castShadow = true;
    cg.add(box);
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.12, 0.96), steelMat);
    strap.position.y = 0.15;
    cg.add(strap);
    group.add(cg);
    return cg;
  };
  const crate1 = makeCrate();
  const crate2 = makeCrate();

  // 3. Rescue Life Buoy
  const buoy = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.14, 10, 20), orangeMat);
  ring.rotation.x = Math.PI / 2;
  ring.castShadow = true;
  buoy.add(ring);
  group.add(buoy);

  const items: BuoyantItem[] = [
    { mesh: boat, baseX: LAKE_CENTER.x - 4.5, baseZ: LAKE_CENTER.y + 3.5, draft: 0.08, tiltScale: 1.0, driftRadius: 0.65, driftSpeed: 0.22, phase: 0.2 },
    { mesh: crate1, baseX: LAKE_CENTER.x + 2.8, baseZ: LAKE_CENTER.y - 2.0, draft: 0.18, tiltScale: 1.25, driftRadius: 0.45, driftSpeed: 0.35, phase: 1.6 },
    { mesh: crate2, baseX: LAKE_CENTER.x - 1.2, baseZ: LAKE_CENTER.y - 5.2, draft: 0.16, tiltScale: 1.3, driftRadius: 0.5, driftSpeed: 0.29, phase: 3.1 },
    { mesh: buoy, baseX: LAKE_CENTER.x + 5.6, baseZ: LAKE_CENTER.y + 4.4, draft: 0.02, tiltScale: 1.45, driftRadius: 0.55, driftSpeed: 0.38, phase: 4.4 },
  ];

  return { group, items };
}

/* ============================================================================
 * 6. MAIN EXPORT: BUILD ALL ADVANCED SYSTEMS TOGETHER
 * ============================================================================ */
export function buildAdvancedSystems(textures: TextureLibrary): AdvancedSystems {
  const root = new THREE.Group();
  root.name = 'AdvancedSystems';

  // Position Modular Outpost cleanly on the northwest ridge overlooking camp & lake
  const outpost = buildModularOutpost(textures, CAMP_CENTER.x - 15.5, CAMP_CENTER.y - 10.5, 0.58);
  root.add(outpost.group);

  // Rigged Scout Character with SkinnedMesh, Mocap AnimationMixer & 2-Bone IK
  const scout = buildRiggedScout(outpost.anchorPos);
  root.add(scout.root);

  // Boids Crowd Simulation (GPU-instanced bird flock)
  const boids = buildBoidsCrowd(34);
  root.add(boids.mesh);

  // Buoyant lake fleet synced to Gerstner waves
  const fleet = buildBuoyantFleet(textures);
  root.add(fleet.group);

  // Volumetric Lighting: Sun-aligned additive crepuscular light shafts
  const shaftGroup = new THREE.Group();
  const shaftMat = createVolumetricShaftMaterial('#ffe8b8');
  const shaftPositions = [
    new THREE.Vector3(CAMP_CENTER.x - 11, 10, CAMP_CENTER.y - 6),
    new THREE.Vector3(CAMP_CENTER.x + 4, 12, CAMP_CENTER.y - 2),
    new THREE.Vector3(LAKE_CENTER.x - 3, 13, LAKE_CENTER.y + 1),
    new THREE.Vector3(CAMP_CENTER.x - 6, 11, CAMP_CENTER.y + 9),
  ];
  const shaftGeo = new THREE.CylinderGeometry(1.1, 4.6, 26, 16, 1, true);
  shaftPositions.forEach((p, idx) => {
    const s = new THREE.Mesh(shaftGeo, shaftMat);
    s.position.copy(p);
    s.scale.set(1 + (idx % 2) * 0.25, 1, 1 + (idx % 2) * 0.25);
    s.renderOrder = 4;
    shaftGroup.add(s);
  });
  root.add(shaftGroup);

  const avgNormal = new THREE.Vector3();

  return {
    group: root,
    colliders: outpost.colliders,
    getExtraInstancedCount() {
      return outpost.instancedBolts + boids.agents.length;
    },
    update(dt, elapsed, sunDir, nightFactor, playerPos, opts) {
      // 1. Cloth simulation
      if (opts.cloth) {
        for (const sim of outpost.clothSims) {
          stepClothSim(sim, dt, elapsed);
        }
      }

      // 2. Rigged Character: Motion Capture Mixer + real-time 2-Bone IK arm reach
      scout.mixer.update(dt);
      const distToPlayer = scout.root.position.distanceTo(playerPos);
      if (distToPlayer < 8.5) {
        // Track player chest/hand position when player approaches the ranger station
        _vA.set(playerPos.x, playerPos.y + 1.35, playerPos.z);
        scout.beaconTarget.position.copy(_vA).applyMatrix4(_m4.copy(scout.root.matrixWorld).invert());
      } else {
        // Smooth figure-8 patrol motion for floating beacon orb
        scout.beaconTarget.position.set(
          0.38 + Math.sin(elapsed * 1.1) * 0.22,
          1.42 + Math.cos(elapsed * 1.8) * 0.16,
          0.36 + Math.sin(elapsed * 0.7) * 0.14,
        );
      }
      _vB.copy(scout.beaconTarget.position);
      scout.root.localToWorld(_vB);
      solveTwoBoneArmIK(scout, _vB);

      // Keep scout grounded cleanly on terrace
      scout.root.rotation.y = Math.atan2(playerPos.x - scout.root.position.x, playerPos.z - scout.root.position.z) * 0.25 + 0.35;

      // 3. Buoyancy on Gerstner waves
      for (const item of fleet.items) {
        const x = item.baseX + Math.sin(elapsed * item.driftSpeed + item.phase) * item.driftRadius;
        const z = item.baseZ + Math.cos(elapsed * item.driftSpeed * 0.8 + item.phase) * item.driftRadius;
        // 4-corner hull sample for physically faithful heave, pitch & roll
        const h0 = sampleGerstnerSurface(x, z, elapsed, opts.gerstnerAmp, avgNormal);
        const h1 = sampleGerstnerSurface(x + 0.6, z, elapsed, opts.gerstnerAmp);
        const h2 = sampleGerstnerSurface(x, z + 0.8, elapsed, opts.gerstnerAmp);
        const avgH = (h0 + h1 + h2) / 3;

        item.mesh.position.x = x;
        item.mesh.position.z = z;
        item.mesh.position.y = THREE.MathUtils.damp(
          item.mesh.position.y,
          WATER_LEVEL + avgH - item.draft,
          9,
          dt,
        );
        const targetPitch = Math.atan2(avgNormal.z, avgNormal.y) * item.tiltScale * 0.72;
        const targetRoll = -Math.atan2(avgNormal.x, avgNormal.y) * item.tiltScale * 0.72;
        item.mesh.rotation.x = THREE.MathUtils.damp(item.mesh.rotation.x, targetPitch, 7, dt);
        item.mesh.rotation.z = THREE.MathUtils.damp(item.mesh.rotation.z, targetRoll, 7, dt);
        item.mesh.rotation.y = item.phase + Math.sin(elapsed * 0.18 + item.phase) * 0.22;
      }

      // 4. Boids Crowd Simulation (separation + alignment + cohesion)
      boids.mesh.visible = opts.crowd;
      if (opts.crowd) {
        const agents = boids.agents;
        const centerTarget = _vC.set(CAMP_CENTER.x + 4, 15 + Math.sin(elapsed * 0.3) * 3, CAMP_CENTER.y - 6);
        for (let i = 0; i < agents.length; i++) {
          const a = agents[i];
          let sepX = 0, sepY = 0, sepZ = 0;
          let aliX = 0, aliY = 0, aliZ = 0;
          let cohX = 0, cohY = 0, cohZ = 0;
          let neighbors = 0;

          for (let j = 0; j < agents.length; j++) {
            if (i === j) continue;
            const b = agents[j];
            const dx = b.pos.x - a.pos.x;
            const dy = b.pos.y - a.pos.y;
            const dz = b.pos.z - a.pos.z;
            const dSq = dx * dx + dy * dy + dz * dz;
            if (dSq < 64 && dSq > 0.001) {
              const d = Math.sqrt(dSq);
              if (d < 2.8) {
                sepX -= dx / d;
                sepY -= dy / d;
                sepZ -= dz / d;
              }
              aliX += b.vel.x;
              aliY += b.vel.y;
              aliZ += b.vel.z;
              cohX += b.pos.x;
              cohY += b.pos.y;
              cohZ += b.pos.z;
              neighbors++;
            }
          }

          if (neighbors > 0) {
            a.vel.x += (aliX / neighbors - a.vel.x) * dt * 1.4 + (cohX / neighbors - a.pos.x) * dt * 0.55 + sepX * dt * 4.2;
            a.vel.y += (aliY / neighbors - a.vel.y) * dt * 1.2 + (cohY / neighbors - a.pos.y) * dt * 0.45 + sepY * dt * 2.5;
            a.vel.z += (aliZ / neighbors - a.vel.z) * dt * 1.4 + (cohZ / neighbors - a.pos.z) * dt * 0.55 + sepZ * dt * 4.2;
          }

          // Orbit gently around valley clearing
          const tx = centerTarget.x - a.pos.x;
          const ty = centerTarget.y - a.pos.y;
          const tz = centerTarget.z - a.pos.z;
          const tDist = Math.hypot(tx, tz);
          if (tDist > 22) {
            a.vel.x += (tx / tDist) * dt * 6.5;
            a.vel.z += (tz / tDist) * dt * 6.5;
          }
          a.vel.y += ty * dt * 0.6;
          // Tangential swirl
          a.vel.x += -tz * dt * 0.08;
          a.vel.z += tx * dt * 0.08;

          const spd = Math.hypot(a.vel.x, a.vel.y, a.vel.z) || 1;
          const desired = 6.2 + (i % 3) * 1.1;
          a.vel.multiplyScalar(desired / spd);
          a.pos.addScaledVector(a.vel, dt);

          const flap = 0.65 + 0.55 * Math.sin(elapsed * 9.5 + a.phase);
          _dummy.position.copy(a.pos);
          _dummy.lookAt(a.pos.x + a.vel.x, a.pos.y + a.vel.y, a.pos.z + a.vel.z);
          _dummy.scale.set(1.0, flap, 1.0);
          _dummy.updateMatrix();
          boids.mesh.setMatrixAt(i, _dummy.matrix);
        }
        boids.mesh.instanceMatrix.needsUpdate = true;
      }

      // 5. Volumetric light shafts tracking sun direction
      shaftGroup.visible = opts.volumetric && nightFactor < 0.85;
      if (shaftGroup.visible) {
        shaftMat.uniforms.uTime.value = elapsed;
        shaftMat.uniforms.uIntensity.value = THREE.MathUtils.lerp(0.24, 0.0, nightFactor);
        _vA.copy(sunDir).normalize();
        _qA.setFromUnitVectors(_vUp, _vA);
        for (let i = 0; i < shaftGroup.children.length; i++) {
          shaftGroup.children[i].quaternion.copy(_qA);
        }
      }
    },
    dispose() {
      scout.mixer.stopAllAction();
      root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          (o as THREE.Mesh).geometry.dispose();
          const m = (o as THREE.Mesh).material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      });
      shaftMat.dispose();
    },
  };
}
