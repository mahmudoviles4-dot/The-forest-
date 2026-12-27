import * as THREE from 'three';
import { subdivideLoop } from './geometry';
import { fbm3 } from './noise';
import type { PbrTextureSet } from './textures';
import type { ActiveTool } from './types';

/**
 * First-person skeletal hand/arm rig holding a composite forged survival axe
 * or a flickering torch. Driven by real THREE.Bone + THREE.AnimationMixer clips.
 */
export interface ViewModelRig {
  root: THREE.Group;
  axeGroup: THREE.Group;
  torchGroup: THREE.Group;
  torchLight: THREE.PointLight;
  torchFlame: THREE.Mesh;
  berryGroup: THREE.Group;
  meatGroup: THREE.Group;
  bowGroup: THREE.Group;
  nockedArrow: THREE.Group;
  mixer: THREE.AnimationMixer;
  setTool: (tool: ActiveTool) => void;
  setHasArrows: (hasArrows: boolean) => void;
  triggerSwing: () => void;
  update: (dt: number, speed: number, sprinting: boolean, elapsed: number) => void;
  dispose: () => void;
}

export function createViewModelRig(
  woodTex: PbrTextureSet,
  steelTex: PbrTextureSet,
  clothTex: THREE.Texture,
): ViewModelRig {
  const root = new THREE.Group();
  root.position.set(0.32, -0.34, -0.52);

  // Skeleton hierarchy for right arm: shoulder -> elbow -> wrist
  const shoulderBone = new THREE.Bone();
  shoulderBone.name = 'Shoulder';
  shoulderBone.position.set(0.18, -0.18, 0.25);

  const elbowBone = new THREE.Bone();
  elbowBone.name = 'Elbow';
  elbowBone.position.set(-0.08, 0.11, -0.22);
  shoulderBone.add(elbowBone);

  const wristBone = new THREE.Bone();
  wristBone.name = 'Wrist';
  wristBone.position.set(-0.08, 0.08, -0.18);
  elbowBone.add(wristBone);

  root.add(shoulderBone);

  const sleeveMat = new THREE.MeshStandardMaterial({
    color: '#3e4a3d',
    roughness: 0.9,
    metalness: 0.0,
    map: clothTex,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: '#cfa17c',
    roughness: 0.68,
    metalness: 0.0,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    map: woodTex.map,
    normalMap: woodTex.normalMap,
    roughnessMap: woodTex.roughnessMap,
    roughness: 0.72,
    metalness: 0.02,
  });
  const leatherMat = new THREE.MeshStandardMaterial({
    color: '#4e2f1e',
    roughness: 0.88,
    metalness: 0.04,
  });
  const steelMat = new THREE.MeshPhysicalMaterial({
    color: '#c9d0d6',
    map: steelTex.map,
    normalMap: steelTex.normalMap,
    roughnessMap: steelTex.roughnessMap,
    metalness: 0.92,
    roughness: 0.24,
    clearcoat: 0.28,
    clearcoatRoughness: 0.25,
  });

  // Skinned forearm sleeve mesh bound to shoulder/elbow/wrist bones
  const armGeo = new THREE.CylinderGeometry(0.052, 0.068, 0.44, 10, 6);
  armGeo.rotateX(Math.PI / 2);
  armGeo.translate(0, 0, -0.22);
  const posAttr = armGeo.attributes.position as THREE.BufferAttribute;
  const skinIndices: number[] = [];
  const skinWeights: number[] = [];
  for (let i = 0; i < posAttr.count; i++) {
    const z = posAttr.getZ(i);
    const t = THREE.MathUtils.clamp(-z / 0.44, 0, 1);
    if (t < 0.5) {
      const w = t * 2;
      skinIndices.push(0, 1, 0, 0);
      skinWeights.push(1 - w, w, 0, 0);
    } else {
      const w = (t - 0.5) * 2;
      skinIndices.push(1, 2, 0, 0);
      skinWeights.push(1 - w, w, 0, 0);
    }
  }
  armGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  armGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const skinnedArm = new THREE.SkinnedMesh(armGeo, sleeveMat);
  skinnedArm.castShadow = false;
  skinnedArm.receiveShadow = true;
  const skeleton = new THREE.Skeleton([shoulderBone, elbowBone, wristBone]);
  skinnedArm.add(shoulderBone);
  skinnedArm.bind(skeleton);
  root.add(skinnedArm);

  // Hand attached to Wrist bone
  const hand = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.072, 0.11), skinMat);
  hand.position.set(0, -0.01, -0.02);
  wristBone.add(hand);

  // Composite Survival Axe
  const axeGroup = new THREE.Group();
  axeGroup.position.set(0.0, 0.0, -0.04);
  axeGroup.rotation.set(0.18, 0.06, -0.08);

  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.022, 0.56, 8), woodMat);
  handle.position.set(0, 0.21, 0);
  axeGroup.add(handle);

  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.025, 0.18, 8), leatherMat);
  grip.position.set(0, 0.02, 0);
  axeGroup.add(grip);

  const pommel = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.03, 0.04, 8), leatherMat);
  pommel.position.set(0, -0.08, 0);
  axeGroup.add(pommel);

  const headShape = new THREE.Shape();
  headShape.moveTo(-0.02, -0.03);
  headShape.lineTo(0.055, -0.032);
  headShape.lineTo(0.06, 0.032);
  headShape.lineTo(-0.02, 0.03);
  headShape.quadraticCurveTo(-0.095, 0.065, -0.145, 0.078);
  headShape.quadraticCurveTo(-0.165, 0.0, -0.145, -0.072);
  headShape.quadraticCurveTo(-0.09, -0.05, -0.02, -0.03);

  const bladeGeo = new THREE.ExtrudeGeometry(headShape, {
    depth: 0.024,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
  });
  bladeGeo.center();
  const blade = new THREE.Mesh(bladeGeo, steelMat);
  blade.position.set(-0.04, 0.44, 0);
  blade.rotation.y = Math.PI / 2;
  axeGroup.add(blade);

  const lashing = new THREE.Mesh(new THREE.TorusGeometry(0.025, 0.007, 6, 12), leatherMat);
  lashing.rotation.x = Math.PI / 2;
  lashing.position.set(0, 0.39, 0);
  axeGroup.add(lashing);

  wristBone.add(axeGroup);

  // Composite Torch
  const torchGroup = new THREE.Group();
  torchGroup.position.set(0, -0.02, -0.06);
  torchGroup.rotation.set(0.28, 0, -0.06);
  const tShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.024, 0.52, 8), woodMat);
  tShaft.position.set(0, 0.2, 0);
  torchGroup.add(tShaft);

  const tWrap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.044, 0.032, 0.13, 10),
    new THREE.MeshStandardMaterial({ color: '#3b2416', roughness: 0.96 }),
  );
  tWrap.position.set(0, 0.44, 0);
  torchGroup.add(tWrap);

  const torchFlame = new THREE.Mesh(
    new THREE.ConeGeometry(0.055, 0.19, 8),
    new THREE.MeshBasicMaterial({
      color: '#ff9d2e',
      transparent: true,
      opacity: 0.9,
    }),
  );
  torchFlame.position.set(0, 0.57, 0);
  torchGroup.add(torchFlame);

  const torchLight = new THREE.PointLight('#ff9a3c', 0, 18, 1.5);
  torchLight.position.set(0, 0.65, -0.05);
  torchGroup.add(torchLight);
  torchGroup.visible = false;
  wristBone.add(torchGroup);

  // Held berry sprig
  const berryGroup = new THREE.Group();
  berryGroup.position.set(0, 0.06, -0.08);
  const bMat = new THREE.MeshStandardMaterial({ color: '#c4273e', roughness: 0.35 });
  for (let i = 0; i < 4; i++) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), bMat);
    b.position.set(Math.cos(i * 1.6) * 0.035, Math.sin(i * 1.4) * 0.02, (i % 2) * 0.025);
    berryGroup.add(b);
  }
  berryGroup.visible = false;
  wristBone.add(berryGroup);

  // Held cooked meat
  const meatGroup = new THREE.Group();
  meatGroup.position.set(0, 0.07, -0.08);
  const mMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, 0.06, 0.08),
    new THREE.MeshStandardMaterial({ color: '#8f4324', roughness: 0.62 }),
  );
  meatGroup.add(mMesh);
  meatGroup.visible = false;
  wristBone.add(meatGroup);

  // Recurve Hunting Bow ("Kamon")
  const bowGroup = new THREE.Group();
  bowGroup.position.set(-0.08, 0.08, -0.14);
  bowGroup.rotation.set(0.08, 0.14, 0.12);

  const bowCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.44, 0.09),
    new THREE.Vector3(0, -0.26, -0.05),
    new THREE.Vector3(0, 0, -0.1),
    new THREE.Vector3(0, 0.26, -0.05),
    new THREE.Vector3(0, 0.44, 0.09),
  ]);
  const bowLimb = new THREE.Mesh(new THREE.TubeGeometry(bowCurve, 18, 0.017, 7, false), woodMat);
  bowLimb.castShadow = false;
  bowGroup.add(bowLimb);

  const bowGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.14, 8), leatherMat);
  bowGrip.position.set(0, 0, -0.095);
  bowGroup.add(bowGrip);

  const bowStringMat = new THREE.MeshBasicMaterial({ color: '#dcd5c3' });
  const bowString = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.87, 5), bowStringMat);
  bowString.position.set(0, 0, 0.085);
  bowGroup.add(bowString);

  // Nocked arrow visible when player has arrows
  const nockedArrow = createArrowMesh(woodMat, steelMat);
  nockedArrow.position.set(0, 0.02, -0.02);
  bowGroup.add(nockedArrow);

  bowGroup.visible = false;
  wristBone.add(bowGroup);

  // AnimationMixer with skeletal AnimationClips
  const mixer = new THREE.AnimationMixer(root);
  const idleTimes = [0, 1.2, 2.4];
  const idlePos = new THREE.VectorKeyframeTrack(
    'Shoulder.position',
    idleTimes,
    [0.18, -0.18, 0.25, 0.18, -0.162, 0.25, 0.18, -0.18, 0.25],
  );
  const idleAction = mixer.clipAction(new THREE.AnimationClip('Idle', 2.4, [idlePos]));
  idleAction.play();

  const swingTimes = [0, 0.1, 0.22, 0.42];
  const qId = new THREE.Quaternion();
  const qWindupS = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.32, -0.25, -0.22));
  const qStrikeS = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.92, 0.35, 0.32));
  const qWristWind = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.38, 0, -0.15));
  const qWristHit = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.68, 0.15, 0.25));

  const swingAction = mixer.clipAction(
    new THREE.AnimationClip('Swing', 0.42, [
      new THREE.QuaternionKeyframeTrack('Shoulder.quaternion', swingTimes, [
        qId.x, qId.y, qId.z, qId.w,
        qWindupS.x, qWindupS.y, qWindupS.z, qWindupS.w,
        qStrikeS.x, qStrikeS.y, qStrikeS.z, qStrikeS.w,
        qId.x, qId.y, qId.z, qId.w,
      ]),
      new THREE.QuaternionKeyframeTrack('Wrist.quaternion', swingTimes, [
        qId.x, qId.y, qId.z, qId.w,
        qWristWind.x, qWristWind.y, qWristWind.z, qWristWind.w,
        qWristHit.x, qWristHit.y, qWristHit.z, qWristHit.w,
        qId.x, qId.y, qId.z, qId.w,
      ]),
    ]),
  );
  swingAction.setLoop(THREE.LoopOnce, 1);
  swingAction.clampWhenFinished = false;

  let activeTool: ActiveTool = 'axe';
  let bowRecoil = 0;

  return {
    root,
    axeGroup,
    torchGroup,
    torchLight,
    torchFlame,
    berryGroup,
    meatGroup,
    bowGroup,
    nockedArrow,
    mixer,
    setTool(tool) {
      activeTool = tool;
      axeGroup.visible = tool === 'axe';
      torchGroup.visible = tool === 'torch';
      berryGroup.visible = tool === 'berry';
      meatGroup.visible = tool === 'meat';
      bowGroup.visible = tool === 'bow';
      torchLight.intensity = tool === 'torch' ? 5.8 : 0;
    },
    setHasArrows(hasArrows) {
      nockedArrow.visible = hasArrows;
    },
    triggerSwing() {
      if (activeTool === 'bow') {
        bowRecoil = 1.0;
      } else {
        swingAction.reset().play();
      }
    },
    update(dt, speed, sprinting, elapsed) {
      mixer.update(dt);
      const bobFreq = sprinting ? 12.5 : 8.2;
      const bobAmp = Math.min(speed / 6, 1) * (sprinting ? 0.032 : 0.018);
      root.position.x = 0.32 + Math.cos(elapsed * bobFreq * 0.5) * bobAmp * 1.1;
      root.position.y = -0.34 + Math.sin(elapsed * bobFreq) * bobAmp;

      if (activeTool === 'bow') {
        bowRecoil = Math.max(0, bowRecoil - dt * 4.2);
        bowGroup.position.z = -0.14 + bowRecoil * 0.1;
        bowGroup.rotation.x = 0.08 - bowRecoil * 0.22;
        bowString.position.z = 0.085 - bowRecoil * 0.035;
      }

      if (activeTool === 'torch') {
        const flicker = 1 + Math.sin(elapsed * 19.3) * 0.14 + Math.sin(elapsed * 33.7) * 0.08;
        torchLight.intensity = 6.2 * flicker;
        torchFlame.scale.set(0.9 + 0.15 * flicker, flicker, 0.9 + 0.15 * flicker);
      }
    },
    dispose() {
      mixer.stopAllAction();
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
          const m = (obj as THREE.Mesh).material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      });
    },
  };
}

/**
 * Helper to create a Loop-subdivided, organically sculpted ellipsoid/fur clump
 * with spherical UVs for normal-mapped wolf anatomy.
 */
function buildOrganicLobe(
  rx: number,
  ry: number,
  rz: number,
  noiseAmp = 0.08,
  seed = 11,
  subdiv = 1,
): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1, 0);
  const sub = subdivideLoop(base, subdiv);
  base.dispose();

  const pos = sub.attributes.position as THREE.BufferAttribute;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const n = fbm3(x * 1.8 + seed, y * 1.8, z * 1.8 - seed, 2, seed * 7) * noiseAmp;
    x *= rx * (1 + n);
    y *= ry * (1 + n);
    z *= rz * (1 + n);
    pos.setXYZ(i, x, y, z);
    uvs[i * 2] = Math.atan2(z, x) / (Math.PI * 2) + 0.5;
    uvs[i * 2 + 1] = y / (ry * 2) + 0.5;
  }
  sub.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  sub.setAttribute('uv1', new THREE.BufferAttribute(uvs.slice(), 2));
  sub.setAttribute('uv2', new THREE.BufferAttribute(uvs.slice(), 2));
  sub.computeVertexNormals();
  return sub;
}

export interface WolfEntity {
  id: number;
  group: THREE.Group;
  mixer: THREE.AnimationMixer;
  hp: number;
  maxHp: number;
  state: 'patrol' | 'stalk' | 'chase' | 'flee' | 'dead';
  attackCooldown: number;
  hitFlash: number;
  patrolAngle: number;
  speed: number;
  bones: {
    pelvis: THREE.Bone;
    spine: THREE.Bone;
    neck: THREE.Bone;
    head: THREE.Bone;
    jaw: THREE.Bone;
    tail1: THREE.Bone;
    tail2: THREE.Bone;
    earL: THREE.Bone;
    earR: THREE.Bone;
    legFL: THREE.Bone;
    legFR: THREE.Bone;
    legBL: THREE.Bone;
    legBR: THREE.Bone;
    kneeFL: THREE.Bone;
    kneeFR: THREE.Bone;
    kneeBL: THREE.Bone;
    kneeBR: THREE.Bone;
  };
  eyeMat: THREE.MeshBasicMaterial;
  furMat: THREE.MeshStandardMaterial;
  walkPhase: number;
  contactShadow: THREE.Mesh;
}

/**
 * Upgraded anatomical Timber Wolf ("Tog' Bo'risi") with Loop-subdivided torso,
 * muscular chest & haunches, layered fur mane/ruff, tapered snout, canine fangs,
 * glowing amber eyes, articulated multi-segment legs & hocks, and fluffy tail.
 */
export function createWolfEntity(
  id: number,
  contactShadowTex: THREE.Texture,
  furTex: PbrTextureSet,
): WolfEntity {
  const group = new THREE.Group();

  const furMat = new THREE.MeshStandardMaterial({
    color: id % 2 === 0 ? '#7d756b' : '#5e5a54',
    map: furTex.map,
    normalMap: furTex.normalMap,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap: furTex.roughnessMap,
    aoMap: furTex.aoMap,
    aoMapIntensity: 0.72,
    roughness: 0.9,
    metalness: 0.0,
  });
  const darkBackMat = new THREE.MeshStandardMaterial({
    color: '#34302c',
    map: furTex.map,
    normalMap: furTex.normalMap,
    roughness: 0.94,
  });
  const bellyMat = new THREE.MeshStandardMaterial({
    color: '#b8afa0',
    map: furTex.map,
    roughness: 0.95,
  });
  const noseMat = new THREE.MeshStandardMaterial({
    color: '#161413',
    roughness: 0.25,
    metalness: 0.08,
  });
  const innerEarMat = new THREE.MeshStandardMaterial({
    color: '#5a3a36',
    roughness: 0.92,
  });
  const fangMat = new THREE.MeshStandardMaterial({
    color: '#f2ece0',
    roughness: 0.3,
  });
  const eyeMat = new THREE.MeshBasicMaterial({
    color: '#ffb442',
  });
  const pupilMat = new THREE.MeshBasicMaterial({
    color: '#150d05',
  });

  // Shared sculpted organic geometries
  const pelvisGeo = buildOrganicLobe(0.24, 0.22, 0.34, 0.07, 13, 2);
  const chestGeo = buildOrganicLobe(0.28, 0.27, 0.4, 0.08, 29, 2);
  const ruffGeo = buildOrganicLobe(0.31, 0.27, 0.26, 0.14, 47, 2);
  const headGeo = buildOrganicLobe(0.19, 0.17, 0.21, 0.06, 61, 2);
  const tailGeo1 = buildOrganicLobe(0.085, 0.085, 0.28, 0.1, 71, 1);
  const tailGeo2 = buildOrganicLobe(0.07, 0.065, 0.26, 0.12, 83, 1);

  // Full quadruped skeleton hierarchy
  const pelvis = new THREE.Bone();
  pelvis.position.set(0, 0.8, -0.38);

  const spine = new THREE.Bone();
  spine.position.set(0, 0.04, 0.42);
  pelvis.add(spine);

  const neck = new THREE.Bone();
  neck.position.set(0, 0.14, 0.44);
  spine.add(neck);

  const head = new THREE.Bone();
  head.position.set(0, 0.15, 0.24);
  neck.add(head);

  const jaw = new THREE.Bone();
  jaw.position.set(0, -0.06, 0.08);
  head.add(jaw);

  const tail1 = new THREE.Bone();
  tail1.position.set(0, 0.06, -0.26);
  pelvis.add(tail1);

  const tail2 = new THREE.Bone();
  tail2.position.set(0, -0.08, -0.28);
  tail1.add(tail2);

  // Haunches & dark dorsal stripe
  const haunchMesh = new THREE.Mesh(pelvisGeo, furMat);
  haunchMesh.castShadow = true;
  haunchMesh.receiveShadow = true;
  pelvis.add(haunchMesh);

  const lumbarBelt = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.34, 6, 10), bellyMat);
  lumbarBelt.rotation.x = Math.PI / 2;
  lumbarBelt.position.set(0, -0.03, 0.22);
  lumbarBelt.scale.set(0.95, 1.0, 0.86);
  pelvis.add(lumbarBelt);

  // Deep ribcage / chest & layered shoulder mane
  const chestMesh = new THREE.Mesh(chestGeo, furMat);
  chestMesh.position.set(0, 0.02, 0.14);
  chestMesh.castShadow = true;
  chestMesh.receiveShadow = true;
  spine.add(chestMesh);

  const dorsalSaddle = new THREE.Mesh(new THREE.CapsuleGeometry(0.18, 0.56, 6, 10), darkBackMat);
  dorsalSaddle.rotation.x = Math.PI / 2;
  dorsalSaddle.position.set(0, 0.15, 0.0);
  dorsalSaddle.scale.set(1.05, 1.0, 0.52);
  spine.add(dorsalSaddle);

  const ruffMesh = new THREE.Mesh(ruffGeo, bellyMat);
  ruffMesh.position.set(0, 0.02, -0.02);
  ruffMesh.castShadow = true;
  neck.add(ruffMesh);

  const neckCore = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.21, 0.34, 10), furMat);
  neckCore.rotation.x = Math.PI * 0.36;
  neckCore.position.set(0, 0.07, 0.1);
  neckCore.castShadow = true;
  neck.add(neckCore);

  // Shoulder hackle tufts
  for (let i = 0; i < 4; i++) {
    const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.22, 5), darkBackMat);
    tuft.position.set((i - 1.5) * 0.09, 0.24 - Math.abs(i - 1.5) * 0.03, -0.04);
    tuft.rotation.x = -0.85;
    neck.add(tuft);
  }

  // Anatomical wolf skull
  const skull = new THREE.Mesh(headGeo, furMat);
  skull.castShadow = true;
  skull.receiveShadow = true;
  head.add(skull);

  // Brow ridges for fierce predator silhouette
  for (const s of [-1, 1]) {
    const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.032, 0.09, 4, 6), darkBackMat);
    brow.position.set(s * 0.085, 0.075, 0.13);
    brow.rotation.z = s * 0.28;
    brow.rotation.y = s * 0.4;
    head.add(brow);

    // Cheek ruff flares
    const cheek = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.19, 5), bellyMat);
    cheek.position.set(s * 0.18, -0.02, 0.0);
    cheek.rotation.z = s * 1.15;
    cheek.rotation.x = -0.25;
    head.add(cheek);
  }

  // Tapered muzzle / upper jaw
  const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.105, 0.28, 8), furMat);
  muzzle.rotation.x = Math.PI / 2;
  muzzle.scale.set(0.95, 1.0, 0.78);
  muzzle.position.set(0, -0.015, 0.24);
  muzzle.castShadow = true;
  head.add(muzzle);

  // Wet black nose pad
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), noseMat);
  nose.scale.set(1.15, 0.78, 0.9);
  nose.position.set(0, 0.0, 0.38);
  head.add(nose);

  // Lower jaw + tongue + sharp canine fangs
  const jawMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.075, 0.23, 7), bellyMat);
  jawMesh.rotation.x = Math.PI / 2;
  jawMesh.scale.set(0.92, 1.0, 0.56);
  jawMesh.position.set(0, -0.015, 0.12);
  jaw.add(jawMesh);

  const fangGeo = new THREE.ConeGeometry(0.014, 0.055, 5);
  for (const s of [-1, 1]) {
    // Upper fangs
    const uFang = new THREE.Mesh(fangGeo, fangMat);
    uFang.rotation.x = Math.PI;
    uFang.position.set(s * 0.042, -0.058, 0.29);
    head.add(uFang);
    // Lower fangs
    const lFang = new THREE.Mesh(fangGeo, fangMat);
    lFang.position.set(s * 0.036, 0.022, 0.17);
    jaw.add(lFang);
  }

  // Glowing amber eyes with dark pupils
  for (const s of [-1, 1]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), eyeMat);
    eye.position.set(s * 0.095, 0.045, 0.14);
    head.add(eye);
    const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.014, 6, 6), pupilMat);
    pupil.position.set(s * 0.098, 0.045, 0.162);
    head.add(pupil);
  }

  // Pointed expressive ears with inner recessed dark pinna
  const makeEar = (s: number) => {
    const eb = new THREE.Bone();
    eb.position.set(s * 0.105, 0.15, -0.03);
    eb.rotation.z = -s * 0.22;
    eb.rotation.x = 0.18;
    const outer = new THREE.Mesh(new THREE.ConeGeometry(0.068, 0.2, 5), darkBackMat);
    outer.scale.set(0.95, 1.0, 0.55);
    outer.position.set(0, 0.08, 0);
    eb.add(outer);
    const inner = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.135, 4), innerEarMat);
    inner.scale.set(0.85, 1.0, 0.3);
    inner.position.set(0, 0.06, 0.024);
    eb.add(inner);
    head.add(eb);
    return eb;
  };
  const earL = makeEar(1);
  const earR = makeEar(-1);

  // Two-segment bushy wolf tail with dark tip
  const tailMesh1 = new THREE.Mesh(tailGeo1, furMat);
  tailMesh1.position.set(0, -0.04, -0.18);
  tailMesh1.rotation.x = 0.34;
  tailMesh1.castShadow = true;
  tail1.add(tailMesh1);

  const tailMesh2 = new THREE.Mesh(tailGeo2, darkBackMat);
  tailMesh2.position.set(0, -0.06, -0.15);
  tailMesh2.rotation.x = 0.26;
  tailMesh2.castShadow = true;
  tail2.add(tailMesh2);

  // Multi-jointed articulated legs (Hip/Shoulder -> Upper -> Knee/Hock -> Lower -> Paw)
  const makeLeg = (parent: THREE.Bone, x: number, y: number, z: number, isFront: boolean) => {
    const hip = new THREE.Bone();
    hip.position.set(x, y, z);
    parent.add(hip);

    const upper = new THREE.Mesh(
      new THREE.CylinderGeometry(isFront ? 0.088 : 0.105, 0.056, 0.42, 8),
      furMat,
    );
    upper.position.set(0, -0.19, 0);
    upper.castShadow = true;
    hip.add(upper);

    const knee = new THREE.Bone();
    knee.position.set(0, -0.38, isFront ? 0.01 : -0.04);
    hip.add(knee);

    const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.04, 0.4, 7), bellyMat);
    lower.position.set(0, -0.19, isFront ? 0.02 : 0.02);
    lower.castShadow = true;
    knee.add(lower);

    const paw = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.068, 0.165), noseMat);
    paw.position.set(0, -0.39, 0.055);
    paw.castShadow = true;
    knee.add(paw);

    return { hip, knee };
  };

  const fl = makeLeg(spine, 0.19, -0.05, 0.3, true);
  const fr = makeLeg(spine, -0.19, -0.05, 0.3, true);
  const bl = makeLeg(pelvis, 0.18, -0.03, -0.1, false);
  const br = makeLeg(pelvis, -0.18, -0.03, -0.1, false);

  // Soft contact shadow directly underneath wolf
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 2.35),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.56,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.04;
  group.add(contactShadow);

  group.add(pelvis);

  const mixer = new THREE.AnimationMixer(group);

  return {
    id,
    group,
    mixer,
    hp: 65,
    maxHp: 65,
    state: 'patrol',
    attackCooldown: 0,
    hitFlash: 0,
    patrolAngle: id * 2.1,
    speed: 2.2,
    bones: {
      pelvis,
      spine,
      neck,
      head,
      jaw,
      tail1,
      tail2,
      earL,
      earR,
      legFL: fl.hip,
      legFR: fr.hip,
      legBL: bl.hip,
      legBR: br.hip,
      kneeFL: fl.knee,
      kneeFR: fr.knee,
      kneeBL: bl.knee,
      kneeBR: br.knee,
    },
    eyeMat,
    furMat,
    walkPhase: id * 1.3,
    contactShadow,
  };
}

/**
 * Updates skeletal quadruped gait, hock flexion, jaw snarl, ear flicks, and tail wave.
 */
export function updateWolfAnimation(wolf: WolfEntity, dt: number, isNight: boolean, elapsed: number) {
  if (wolf.state === 'dead') return;
  wolf.mixer.update(dt);

  const b = wolf.bones;
  const speedRatio = THREE.MathUtils.clamp(wolf.speed / 6.2, 0.15, 1.35);
  wolf.walkPhase += dt * (4.0 + speedRatio * 7.8);
  const p = wolf.walkPhase;
  const swing = 0.56 * speedRatio;

  if (wolf.state === 'chase' || wolf.state === 'flee') {
    // Bounding gallop cycle
    b.legFL.rotation.x = Math.sin(p) * swing * 1.2;
    b.legFR.rotation.x = Math.sin(p + 0.4) * swing * 1.2;
    b.legBL.rotation.x = Math.sin(p + Math.PI) * swing * 1.18;
    b.legBR.rotation.x = Math.sin(p + Math.PI + 0.4) * swing * 1.18;

    b.kneeFL.rotation.x = Math.max(0, Math.cos(p)) * 0.65;
    b.kneeFR.rotation.x = Math.max(0, Math.cos(p + 0.4)) * 0.65;
    b.kneeBL.rotation.x = -Math.max(0, Math.cos(p + Math.PI)) * 0.58;
    b.kneeBR.rotation.x = -Math.max(0, Math.cos(p + Math.PI + 0.4)) * 0.58;

    b.spine.rotation.x = Math.sin(p) * 0.12;
    b.pelvis.position.y = 0.8 + Math.abs(Math.sin(p)) * 0.095;
    b.jaw.rotation.x = wolf.state === 'chase' ? 0.28 + Math.sin(elapsed * 9) * 0.08 : 0.06;
  } else {
    // Smooth stealthy trot
    b.legFL.rotation.x = Math.sin(p) * swing * 0.72;
    b.legFR.rotation.x = Math.sin(p + Math.PI) * swing * 0.72;
    b.legBL.rotation.x = Math.sin(p + Math.PI) * swing * 0.72;
    b.legBR.rotation.x = Math.sin(p) * swing * 0.72;

    b.kneeFL.rotation.x = Math.max(0, Math.cos(p)) * 0.35;
    b.kneeFR.rotation.x = Math.max(0, Math.cos(p + Math.PI)) * 0.35;
    b.kneeBL.rotation.x = -Math.max(0, Math.cos(p + Math.PI)) * 0.32;
    b.kneeBR.rotation.x = -Math.max(0, Math.cos(p)) * 0.32;

    b.spine.rotation.x = Math.sin(p * 2) * 0.03;
    b.pelvis.position.y = 0.8 + Math.abs(Math.sin(p)) * 0.035;
    b.jaw.rotation.x = 0.05;
  }

  b.neck.rotation.x = Math.sin(elapsed * 1.9 + wolf.id) * 0.05 - (wolf.state === 'chase' ? 0.18 : 0.0);
  b.head.rotation.y = Math.sin(elapsed * 0.9 + wolf.id * 2) * (wolf.state === 'chase' ? 0.04 : 0.14);
  b.tail1.rotation.y = Math.sin(elapsed * 4.2 + wolf.id) * 0.3;
  b.tail2.rotation.y = Math.sin(elapsed * 4.2 + wolf.id - 0.8) * 0.38;
  b.earL.rotation.x = 0.18 + Math.sin(elapsed * 3.1 + wolf.id) * 0.06;
  b.earR.rotation.x = 0.18 + Math.sin(elapsed * 2.7 + wolf.id + 1.2) * 0.06;

  wolf.eyeMat.color.set(isNight || wolf.state === 'chase' ? '#ffaa38' : '#73481f');

  if (wolf.hitFlash > 0) {
    wolf.hitFlash = Math.max(0, wolf.hitFlash - dt * 5);
    wolf.furMat.emissive.setRGB(wolf.hitFlash * 0.7, wolf.hitFlash * 0.15, wolf.hitFlash * 0.1);
  } else {
    wolf.furMat.emissive.setRGB(0, 0, 0);
  }
}

/**
 * Reusable procedural arrow mesh oriented forward along -Z.
 */
export function createArrowMesh(
  woodMat?: THREE.Material,
  steelMat?: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const sMat = woodMat ?? new THREE.MeshStandardMaterial({ color: '#7a5838', roughness: 0.78 });
  const tMat =
    steelMat ??
    new THREE.MeshStandardMaterial({ color: '#cbd2d8', metalness: 0.88, roughness: 0.25 });
  const featherMat = new THREE.MeshStandardMaterial({
    color: '#d9d2c0',
    roughness: 0.9,
    side: THREE.DoubleSide,
  });

  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.78, 6), sMat);
  shaft.rotation.x = Math.PI / 2;
  g.add(shaft);

  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.085, 4), tMat);
  tip.rotation.x = -Math.PI / 2;
  tip.position.z = -0.42;
  g.add(tip);

  for (let i = 0; i < 3; i++) {
    const fletch = new THREE.Mesh(new THREE.PlaneGeometry(0.042, 0.12), featherMat);
    fletch.rotation.x = Math.PI / 2;
    fletch.rotation.z = (i * Math.PI * 2) / 3;
    fletch.position.z = 0.31;
    g.add(fletch);
  }

  return g;
}

export interface BearEntity {
  id: number;
  group: THREE.Group;
  hp: number;
  maxHp: number;
  state: 'patrol' | 'warn' | 'chase' | 'flee' | 'dead';
  attackCooldown: number;
  roarCooldown: number;
  hitFlash: number;
  patrolAngle: number;
  homeX: number;
  homeZ: number;
  speed: number;
  respawnTimer: number;
  walkPhase: number;
  furMat: THREE.MeshStandardMaterial;
  bones: {
    body: THREE.Bone;
    neck: THREE.Bone;
    head: THREE.Bone;
    jaw: THREE.Bone;
    legFL: THREE.Bone;
    legFR: THREE.Bone;
    legBL: THREE.Bone;
    legBR: THREE.Bone;
    kneeFL: THREE.Bone;
    kneeFR: THREE.Bone;
    kneeBL: THREE.Bone;
    kneeBR: THREE.Bone;
  };
}

/**
 * Heavy muscular Brown Bear ("Qo'ng'ir Ayiq") with Loop-subdivided torso,
 * prominent shoulder hump, round ears, broad snout, thick legs, and swinging jaw.
 */
export function createBearEntity(
  id: number,
  contactShadowTex: THREE.Texture,
  furTex: PbrTextureSet,
  homeX: number,
  homeZ: number,
): BearEntity {
  const group = new THREE.Group();

  const furMat = new THREE.MeshStandardMaterial({
    color: id % 2 === 0 ? '#5b3922' : '#4a2e1b',
    map: furTex.map,
    normalMap: furTex.normalMap,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: furTex.roughnessMap,
    aoMap: furTex.aoMap,
    aoMapIntensity: 0.8,
    roughness: 0.94,
    metalness: 0.0,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: '#2e1b0f',
    map: furTex.map,
    roughness: 0.96,
  });
  const snoutMat = new THREE.MeshStandardMaterial({
    color: '#7a5236',
    map: furTex.map,
    roughness: 0.88,
  });
  const noseMat = new THREE.MeshStandardMaterial({
    color: '#171210',
    roughness: 0.28,
    metalness: 0.08,
  });
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#1b1109' });
  const clawMat = new THREE.MeshStandardMaterial({ color: '#bfb59f', roughness: 0.55 });

  const body = new THREE.Bone();
  body.position.set(0, 1.15, 0);

  // Broad muscular barrel torso + rear haunches
  const torso = new THREE.Mesh(buildOrganicLobe(0.56, 0.5, 0.88, 0.09, 101 + id, 2), furMat);
  torso.castShadow = true;
  torso.receiveShadow = true;
  body.add(torso);

  const rump = new THREE.Mesh(buildOrganicLobe(0.52, 0.48, 0.54, 0.08, 121 + id, 1), furMat);
  rump.position.set(0, -0.02, -0.58);
  rump.castShadow = true;
  body.add(rump);

  // Signature grizzly shoulder hump
  const hump = new THREE.Mesh(buildOrganicLobe(0.46, 0.4, 0.46, 0.1, 137 + id, 1), darkMat);
  hump.position.set(0, 0.34, 0.42);
  hump.castShadow = true;
  body.add(hump);

  // Stubby bear tail
  const tail = new THREE.Mesh(buildOrganicLobe(0.11, 0.11, 0.14, 0.08, 151, 1), darkMat);
  tail.position.set(0, 0.05, -1.04);
  body.add(tail);

  // Thick neck & wide skull
  const neck = new THREE.Bone();
  neck.position.set(0, 0.12, 0.72);
  body.add(neck);

  const neckMesh = new THREE.Mesh(buildOrganicLobe(0.38, 0.36, 0.34, 0.08, 163, 1), furMat);
  neckMesh.position.set(0, 0.02, 0.08);
  neckMesh.castShadow = true;
  neck.add(neckMesh);

  const head = new THREE.Bone();
  head.position.set(0, 0.08, 0.34);
  neck.add(head);

  const skull = new THREE.Mesh(buildOrganicLobe(0.3, 0.27, 0.3, 0.07, 179, 2), furMat);
  skull.castShadow = true;
  head.add(skull);

  // Broad lighter muzzle
  const snout = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.17, 0.3, 8), snoutMat);
  snout.rotation.x = Math.PI / 2;
  snout.scale.set(1.05, 1.0, 0.85);
  snout.position.set(0, -0.05, 0.28);
  snout.castShadow = true;
  head.add(snout);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), noseMat);
  nose.scale.set(1.2, 0.85, 0.9);
  nose.position.set(0, -0.02, 0.43);
  head.add(nose);

  const jaw = new THREE.Bone();
  jaw.position.set(0, -0.11, 0.14);
  head.add(jaw);

  const jawMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.12, 0.24, 7), snoutMat);
  jawMesh.rotation.x = Math.PI / 2;
  jawMesh.scale.set(1.0, 1.0, 0.58);
  jawMesh.position.set(0, -0.02, 0.11);
  jaw.add(jawMesh);

  // Small rounded ears & dark eyes
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.SphereGeometry(0.095, 8, 8), darkMat);
    ear.scale.set(1.0, 1.0, 0.55);
    ear.position.set(s * 0.22, 0.22, -0.04);
    head.add(ear);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 6), eyeMat);
    eye.position.set(s * 0.14, 0.06, 0.22);
    head.add(eye);
  }

  // Heavy articulated legs
  const makeLeg = (x: number, y: number, z: number) => {
    const hip = new THREE.Bone();
    hip.position.set(x, y, z);
    body.add(hip);

    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.14, 0.56, 8), furMat);
    upper.position.set(0, -0.26, 0);
    upper.castShadow = true;
    hip.add(upper);

    const knee = new THREE.Bone();
    knee.position.set(0, -0.5, 0);
    hip.add(knee);

    const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.115, 0.52, 8), darkMat);
    lower.position.set(0, -0.26, 0.01);
    lower.castShadow = true;
    knee.add(lower);

    const paw = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.11, 0.3), darkMat);
    paw.position.set(0, -0.52, 0.06);
    paw.castShadow = true;
    knee.add(paw);

    for (let c = -1; c <= 1; c++) {
      const claw = new THREE.Mesh(new THREE.ConeGeometry(0.02, 0.08, 4), clawMat);
      claw.rotation.x = Math.PI * 0.42;
      claw.position.set(c * 0.065, -0.54, 0.21);
      knee.add(claw);
    }

    return { hip, knee };
  };

  const fl = makeLeg(0.38, -0.1, 0.48);
  const fr = makeLeg(-0.38, -0.1, 0.48);
  const bl = makeLeg(0.36, -0.1, -0.52);
  const br = makeLeg(-0.36, -0.1, -0.52);

  // Soft contact shadow
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.7, 3.4),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.62,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.04;
  group.add(contactShadow);
  group.add(body);

  return {
    id,
    group,
    hp: 130,
    maxHp: 130,
    state: 'patrol',
    attackCooldown: 0,
    roarCooldown: 0,
    hitFlash: 0,
    patrolAngle: id * 1.9,
    homeX,
    homeZ,
    speed: 1.6,
    respawnTimer: 0,
    walkPhase: id * 2.1,
    furMat,
    bones: {
      body,
      neck,
      head,
      jaw,
      legFL: fl.hip,
      legFR: fr.hip,
      legBL: bl.hip,
      legBR: br.hip,
      kneeFL: fl.knee,
      kneeFR: fr.knee,
      kneeBL: bl.knee,
      kneeBR: br.knee,
    },
  };
}

export function updateBearAnimation(bear: BearEntity, dt: number, elapsed: number) {
  if (bear.state === 'dead') return;
  const b = bear.bones;
  const ratio = THREE.MathUtils.clamp(bear.speed / 5.4, 0.15, 1.35);
  bear.walkPhase += dt * (2.6 + ratio * 5.2);
  const p = bear.walkPhase;
  const swing = 0.48 * ratio;

  if (bear.state === 'chase' || bear.state === 'flee') {
    b.legFL.rotation.x = Math.sin(p) * swing * 1.15;
    b.legFR.rotation.x = Math.sin(p + 0.5) * swing * 1.15;
    b.legBL.rotation.x = Math.sin(p + Math.PI) * swing * 1.1;
    b.legBR.rotation.x = Math.sin(p + Math.PI + 0.5) * swing * 1.1;
    b.kneeFL.rotation.x = Math.max(0, Math.cos(p)) * 0.45;
    b.kneeFR.rotation.x = Math.max(0, Math.cos(p + 0.5)) * 0.45;
    b.body.position.y = 1.15 + Math.abs(Math.sin(p)) * 0.08;
    b.body.rotation.x = Math.sin(p) * 0.07;
    b.jaw.rotation.x = bear.state === 'chase' ? 0.32 + Math.sin(elapsed * 7.5) * 0.09 : 0.06;
    b.neck.rotation.x = -0.14;
  } else if (bear.state === 'warn') {
    b.body.position.y = 1.24 + Math.sin(elapsed * 4) * 0.04;
    b.body.rotation.x = -0.16;
    b.jaw.rotation.x = 0.38 + Math.sin(elapsed * 10) * 0.06;
    b.neck.rotation.x = -0.05;
  } else {
    // Lumbering bear walk
    b.legFL.rotation.x = Math.sin(p) * swing * 0.7;
    b.legFR.rotation.x = Math.sin(p + Math.PI) * swing * 0.7;
    b.legBL.rotation.x = Math.sin(p + Math.PI) * swing * 0.7;
    b.legBR.rotation.x = Math.sin(p) * swing * 0.7;
    b.kneeFL.rotation.x = Math.max(0, Math.cos(p)) * 0.28;
    b.kneeFR.rotation.x = Math.max(0, Math.cos(p + Math.PI)) * 0.28;
    b.body.position.y = 1.15 + Math.abs(Math.sin(p)) * 0.035;
    b.body.rotation.z = Math.sin(p) * 0.04;
    b.body.rotation.x = 0;
    b.jaw.rotation.x = 0.04;
    b.neck.rotation.x = 0.06 + Math.sin(elapsed * 1.4 + bear.id) * 0.04;
  }

  b.head.rotation.y = Math.sin(elapsed * 0.8 + bear.id * 2) * (bear.state === 'chase' ? 0.05 : 0.16);

  if (bear.hitFlash > 0) {
    bear.hitFlash = Math.max(0, bear.hitFlash - dt * 4.5);
    bear.furMat.emissive.setRGB(bear.hitFlash * 0.75, bear.hitFlash * 0.16, bear.hitFlash * 0.08);
  } else {
    bear.furMat.emissive.setRGB(0, 0, 0);
  }
}

export interface DeerEntity {
  id: number;
  group: THREE.Group;
  hp: number;
  maxHp: number;
  state: 'graze' | 'patrol' | 'flee' | 'dead';
  hitFlash: number;
  patrolAngle: number;
  homeX: number;
  homeZ: number;
  speed: number;
  grazeTimer: number;
  respawnTimer: number;
  walkPhase: number;
  furMat: THREE.MeshStandardMaterial;
  bones: {
    body: THREE.Bone;
    neck: THREE.Bone;
    head: THREE.Bone;
    tail: THREE.Bone;
    legFL: THREE.Bone;
    legFR: THREE.Bone;
    legBL: THREE.Bone;
    legBR: THREE.Bone;
    kneeFL: THREE.Bone;
    kneeFR: THREE.Bone;
    kneeBL: THREE.Bone;
    kneeBR: THREE.Bone;
  };
}

/**
 * Graceful Mountain Deer / Stag ("Tog' Kiyigi") with slender articulated legs,
 * pale underbelly, branching antlers, alert upright ears, and white bobbing tail.
 */
export function createDeerEntity(
  id: number,
  contactShadowTex: THREE.Texture,
  furTex: PbrTextureSet,
  homeX: number,
  homeZ: number,
): DeerEntity {
  const group = new THREE.Group();

  const furMat = new THREE.MeshStandardMaterial({
    color: id % 2 === 0 ? '#9c7146' : '#8b623c',
    map: furTex.map,
    normalMap: furTex.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: furTex.roughnessMap,
    roughness: 0.86,
    metalness: 0.0,
  });
  const bellyMat = new THREE.MeshStandardMaterial({
    color: '#dfd3be',
    roughness: 0.92,
  });
  const antlerMat = new THREE.MeshStandardMaterial({
    color: '#c9b796',
    roughness: 0.72,
  });
  const hoofMat = new THREE.MeshStandardMaterial({
    color: '#231d19',
    roughness: 0.5,
  });
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#140f0b' });

  const body = new THREE.Bone();
  body.position.set(0, 1.18, 0);

  // Sleek tapered deer torso
  const torso = new THREE.Mesh(buildOrganicLobe(0.27, 0.29, 0.62, 0.05, 211 + id, 2), furMat);
  torso.castShadow = true;
  torso.receiveShadow = true;
  body.add(torso);

  const belly = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.66, 6, 8), bellyMat);
  belly.rotation.x = Math.PI / 2;
  belly.scale.set(0.95, 1.0, 0.68);
  belly.position.set(0, -0.14, 0.0);
  body.add(belly);

  // White rump patch & bobbing tail
  const tail = new THREE.Bone();
  tail.position.set(0, 0.14, -0.58);
  body.add(tail);

  const tailMesh = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.22, 6), bellyMat);
  tailMesh.rotation.x = Math.PI * 0.82;
  tailMesh.position.set(0, -0.06, -0.08);
  tail.add(tailMesh);

  // Long elegant neck & alert head
  const neck = new THREE.Bone();
  neck.position.set(0, 0.18, 0.44);
  body.add(neck);

  const neckMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.16, 0.62, 8), furMat);
  neckMesh.rotation.x = 0.34;
  neckMesh.position.set(0, 0.26, 0.1);
  neckMesh.castShadow = true;
  neck.add(neckMesh);

  const head = new THREE.Bone();
  head.position.set(0, 0.56, 0.22);
  neck.add(head);

  const skull = new THREE.Mesh(buildOrganicLobe(0.13, 0.12, 0.18, 0.04, 241, 1), furMat);
  skull.castShadow = true;
  head.add(skull);

  const muzzle = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.082, 0.24, 7), furMat);
  muzzle.rotation.x = Math.PI / 2 + 0.18;
  muzzle.position.set(0, -0.04, 0.2);
  head.add(muzzle);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.036, 7, 7), hoofMat);
  nose.position.set(0, -0.06, 0.32);
  head.add(nose);

  // Alert upright ears, eyes & branching stag antlers
  const hasAntlers = id % 3 !== 2; // Most are stags, some does
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.19, 5), furMat);
    ear.scale.set(0.85, 1.0, 0.45);
    ear.position.set(s * 0.11, 0.12, -0.06);
    ear.rotation.z = -s * 0.52;
    ear.rotation.x = -0.18;
    head.add(ear);

    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.025, 6, 6), eyeMat);
    eye.position.set(s * 0.095, 0.03, 0.09);
    head.add(eye);

    if (hasAntlers) {
      const mainBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.026, 0.48, 6), antlerMat);
      mainBeam.position.set(s * 0.14, 0.28, -0.06);
      mainBeam.rotation.z = -s * 0.48;
      mainBeam.rotation.x = -0.22;
      mainBeam.castShadow = true;
      head.add(mainBeam);

      const tine1 = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.016, 0.24, 5), antlerMat);
      tine1.position.set(s * 0.19, 0.31, 0.04);
      tine1.rotation.x = 0.65;
      tine1.rotation.z = -s * 0.2;
      head.add(tine1);

      const tine2 = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.014, 0.22, 5), antlerMat);
      tine2.position.set(s * 0.29, 0.44, -0.08);
      tine2.rotation.z = -s * 0.72;
      head.add(tine2);

      const tine3 = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.013, 0.2, 5), antlerMat);
      tine3.position.set(s * 0.25, 0.49, 0.02);
      tine3.rotation.x = 0.45;
      head.add(tine3);
    }
  }

  // Slender long legs
  const makeLeg = (x: number, y: number, z: number) => {
    const hip = new THREE.Bone();
    hip.position.set(x, y, z);
    body.add(hip);

    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.042, 0.56, 7), furMat);
    upper.position.set(0, -0.26, 0);
    upper.castShadow = true;
    hip.add(upper);

    const knee = new THREE.Bone();
    knee.position.set(0, -0.52, 0);
    hip.add(knee);

    const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.03, 0.58, 6), bellyMat);
    lower.position.set(0, -0.29, 0);
    lower.castShadow = true;
    knee.add(lower);

    const hoof = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.07, 0.1), hoofMat);
    hoof.position.set(0, -0.59, 0.02);
    knee.add(hoof);

    return { hip, knee };
  };

  const fl = makeLeg(0.18, -0.06, 0.4);
  const fr = makeLeg(-0.18, -0.06, 0.4);
  const bl = makeLeg(0.17, -0.06, -0.4);
  const br = makeLeg(-0.17, -0.06, -0.4);

  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.75, 2.3),
    new THREE.MeshBasicMaterial({
      map: contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.48,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.04;
  group.add(contactShadow);
  group.add(body);

  return {
    id,
    group,
    hp: 45,
    maxHp: 45,
    state: 'graze',
    hitFlash: 0,
    patrolAngle: id * 1.4,
    homeX,
    homeZ,
    speed: 0,
    grazeTimer: 3 + id * 1.3,
    respawnTimer: 0,
    walkPhase: id * 1.7,
    furMat,
    bones: {
      body,
      neck,
      head,
      tail,
      legFL: fl.hip,
      legFR: fr.hip,
      legBL: bl.hip,
      legBR: br.hip,
      kneeFL: fl.knee,
      kneeFR: fr.knee,
      kneeBL: bl.knee,
      kneeBR: br.knee,
    },
  };
}

export function updateDeerAnimation(deer: DeerEntity, dt: number, elapsed: number) {
  if (deer.state === 'dead') return;
  const b = deer.bones;

  if (deer.state === 'flee') {
    deer.walkPhase += dt * 13.5;
    const p = deer.walkPhase;
    // Graceful bounding leap
    b.legFL.rotation.x = Math.sin(p) * 0.72;
    b.legFR.rotation.x = Math.sin(p + 0.25) * 0.72;
    b.legBL.rotation.x = Math.sin(p + Math.PI) * 0.75;
    b.legBR.rotation.x = Math.sin(p + Math.PI + 0.25) * 0.75;
    b.kneeFL.rotation.x = Math.max(0, Math.cos(p)) * 0.7;
    b.kneeFR.rotation.x = Math.max(0, Math.cos(p + 0.25)) * 0.7;
    b.kneeBL.rotation.x = -Math.max(0, Math.cos(p + Math.PI)) * 0.55;
    b.kneeBR.rotation.x = -Math.max(0, Math.cos(p + Math.PI + 0.25)) * 0.55;
    b.body.position.y = 1.18 + Math.abs(Math.sin(p)) * 0.28;
    b.body.rotation.x = Math.cos(p) * 0.14;
    b.neck.rotation.x = 0.22;
    b.tail.rotation.x = -0.75 + Math.sin(elapsed * 14) * 0.2;
  } else if (deer.state === 'patrol') {
    deer.walkPhase += dt * 4.8;
    const p = deer.walkPhase;
    b.legFL.rotation.x = Math.sin(p) * 0.34;
    b.legFR.rotation.x = Math.sin(p + Math.PI) * 0.34;
    b.legBL.rotation.x = Math.sin(p + Math.PI) * 0.34;
    b.legBR.rotation.x = Math.sin(p) * 0.34;
    b.kneeFL.rotation.x = Math.max(0, Math.cos(p)) * 0.22;
    b.kneeFR.rotation.x = Math.max(0, Math.cos(p + Math.PI)) * 0.22;
    b.body.position.y = 1.18 + Math.abs(Math.sin(p)) * 0.04;
    b.body.rotation.x = 0;
    b.neck.rotation.x = 0.04 + Math.sin(elapsed * 1.5 + deer.id) * 0.05;
    b.tail.rotation.x = Math.sin(elapsed * 2.5 + deer.id) * 0.12;
  } else {
    // Grazing head dip
    b.legFL.rotation.x = 0;
    b.legFR.rotation.x = 0;
    b.legBL.rotation.x = 0;
    b.legBR.rotation.x = 0;
    b.kneeFL.rotation.x = 0;
    b.kneeFR.rotation.x = 0;
    b.body.position.y = 1.18;
    b.body.rotation.x = 0;
    b.neck.rotation.x = 1.05 + Math.sin(elapsed * 2.2 + deer.id) * 0.08;
    b.head.rotation.y = Math.sin(elapsed * 1.1 + deer.id) * 0.12;
    b.tail.rotation.x = Math.sin(elapsed * 3.1 + deer.id) * 0.1;
  }

  if (deer.hitFlash > 0) {
    deer.hitFlash = Math.max(0, deer.hitFlash - dt * 5);
    deer.furMat.emissive.setRGB(deer.hitFlash * 0.72, deer.hitFlash * 0.18, deer.hitFlash * 0.1);
  } else {
    deer.furMat.emissive.setRGB(0, 0, 0);
  }
}

/**
 * Remote Multiplayer Survivor avatar with articulated limbs, backpack, floating
 * player name tag, held tool, and swing animation.
 */
export interface RemoteAvatar {
  group: THREE.Group;
  targetPos: THREE.Vector3;
  targetYaw: number;
  speed: number;
  walkPhase: number;
  swingTimer: number;
  legL: THREE.Mesh;
  legR: THREE.Mesh;
  armL: THREE.Mesh;
  armR: THREE.Group;
  axeMesh: THREE.Mesh;
  torchMesh: THREE.Group;
  nameSprite: THREE.Sprite;
  dispose: () => void;
}

function makeNameTagTexture(name: string, color: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 64);
  ctx.fillStyle = 'rgba(10, 15, 13, 0.78)';
  ctx.beginPath();
  ctx.roundRect(12, 12, 232, 40, 10);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = '#f2f5f0';
  ctx.font = 'bold 24px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name.slice(0, 16), 128, 33);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createRemotePlayerAvatar(
  name: string,
  color: string,
  contactShadowTex: THREE.Texture,
): RemoteAvatar {
  const group = new THREE.Group();

  const jacketMat = new THREE.MeshStandardMaterial({ color, roughness: 0.78 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: '#2f3530', roughness: 0.9 });
  const skinMat = new THREE.MeshStandardMaterial({ color: '#cfa17c', roughness: 0.7 });
  const packMat = new THREE.MeshStandardMaterial({ color: '#5c4632', roughness: 0.92 });

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.62, 0.28), jacketMat);
  torso.position.y = 1.15;
  torso.castShadow = true;
  group.add(torso);

  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.44, 0.18), packMat);
  pack.position.set(0, 1.18, 0.22);
  pack.castShadow = true;
  group.add(pack);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 12), skinMat);
  head.position.y = 1.66;
  head.castShadow = true;
  group.add(head);

  const beanie = new THREE.Mesh(
    new THREE.SphereGeometry(0.186, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
    new THREE.MeshStandardMaterial({ color: '#232b28', roughness: 0.92 }),
  );
  beanie.position.y = 1.69;
  group.add(beanie);

  const legGeo = new THREE.BoxGeometry(0.16, 0.78, 0.18);
  legGeo.translate(0, -0.39, 0);
  const legL = new THREE.Mesh(legGeo, pantsMat);
  legL.position.set(-0.13, 0.84, 0);
  legL.castShadow = true;
  group.add(legL);
  const legR = new THREE.Mesh(legGeo, pantsMat);
  legR.position.set(0.13, 0.84, 0);
  legR.castShadow = true;
  group.add(legR);

  const armGeo = new THREE.BoxGeometry(0.13, 0.58, 0.14);
  armGeo.translate(0, -0.25, 0);
  const armL = new THREE.Mesh(armGeo, jacketMat);
  armL.position.set(-0.31, 1.4, 0);
  armL.castShadow = true;
  group.add(armL);

  const armR = new THREE.Group();
  armR.position.set(0.31, 1.4, 0);
  const armRMesh = new THREE.Mesh(armGeo, jacketMat);
  armRMesh.castShadow = true;
  armR.add(armRMesh);

  const axeMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.55, 0.18),
    new THREE.MeshStandardMaterial({ color: '#9ba3ab', metalness: 0.85, roughness: 0.3 }),
  );
  axeMesh.position.set(0, -0.5, -0.18);
  axeMesh.rotation.x = 0.6;
  armR.add(axeMesh);

  const torchMesh = new THREE.Group();
  const tStick = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.5, 6), packMat);
  tStick.position.set(0, -0.35, -0.2);
  tStick.rotation.x = 0.9;
  torchMesh.add(tStick);
  const tGlow = new THREE.Mesh(
    new THREE.SphereGeometry(0.08, 8, 8),
    new THREE.MeshBasicMaterial({ color: '#ff9d2e' }),
  );
  tGlow.position.set(0, -0.16, -0.4);
  torchMesh.add(tGlow);
  torchMesh.visible = false;
  armR.add(torchMesh);
  group.add(armR);

  const tagTex = makeNameTagTexture(name, color);
  const nameSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tagTex, transparent: true, depthTest: false }),
  );
  nameSprite.scale.set(1.8, 0.45, 1);
  nameSprite.position.set(0, 2.28, 0);
  group.add(nameSprite);

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 1.1),
    new THREE.MeshBasicMaterial({ map: contactShadowTex, transparent: true, depthWrite: false, opacity: 0.45 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.04;
  group.add(shadow);

  return {
    group,
    targetPos: new THREE.Vector3(),
    targetYaw: 0,
    speed: 0,
    walkPhase: 0,
    swingTimer: 0,
    legL,
    legR,
    armL,
    armR,
    axeMesh,
    torchMesh,
    nameSprite,
    dispose() {
      tagTex.dispose();
      group.traverse((o) => {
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
