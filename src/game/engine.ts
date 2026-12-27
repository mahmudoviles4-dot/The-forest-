import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { type AdvancedSystems, buildAdvancedSystems } from './advancedSystems';
import { ForestAudio } from './audio';
import {
  type BearEntity,
  type DeerEntity,
  type RemoteAvatar,
  type ViewModelRig,
  type WolfEntity,
  createArrowMesh,
  createBearEntity,
  createDeerEntity,
  createRemotePlayerAvatar,
  createViewModelRig,
  createWolfEntity,
  updateBearAnimation,
  updateDeerAnimation,
  updateWolfAnimation,
} from './characters';
import {
  type ChatMessage,
  MultiplayerClient,
  type RemotePlayerState,
  type RemoteStructure,
} from './multiplayer';
import {
  CAMP_CENTER,
  LAKE_CENTER,
  LAKE_RADIUS,
  PLAYABLE_RADIUS,
  WATER_LEVEL,
  buildCampfireGroup,
  buildGrassBladeGeometry,
  buildPalisadeGroup,
  buildPineTrunkGeometry,
  buildShelterGroup,
  buildSpruceCanopyGeometry,
  buildSubdividedBoulder,
  buildTerrainGeometry,
  groundHeightAt,
} from './geometry';
import { clamp, mulberry32 } from './noise';
import {
  COLOR_GRADE_PRESETS,
  ColorGradingShader,
  createSkyDome,
  createWaterSurface,
} from './shaders';
import { type TextureLibrary, createTextureLibrary } from './textures';
import {
  ARROW_CRAFT_COST,
  type ActiveTool,
  BUILD_RECIPES,
  type BuildRecipeId,
  DEFAULT_GRAPHICS,
  type GamePhase,
  type GraphicsSettings,
  type HudSnapshot,
  type Inventory,
  type InventoryKey,
  type MpChatSummary,
  type MpPlayerSummary,
  canAfford,
} from './types';

interface ChoppableTree {
  id: number;
  group: THREE.Group;
  x: number;
  z: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  falling: boolean;
  fallAngle: number;
  fallDirX: number;
  fallDirZ: number;
  fallen: boolean;
  shake: number;
  shadow: THREE.Mesh;
}

interface Collectible {
  id: number;
  kind: 'wood' | 'stone' | 'stick' | 'berry' | 'rawMeat';
  mesh: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  picked: boolean;
  regrowTimer: number;
}

interface BuiltCampfire {
  id: number;
  group: THREE.Group;
  x: number;
  y: number;
  z: number;
  light: THREE.PointLight;
  flameMesh: THREE.Mesh;
  fuel: number; // seconds
}

interface BuiltStructure {
  id: number;
  kind: 'shelter' | 'palisade';
  group: THREE.Group;
  x: number;
  y: number;
  z: number;
}

interface Particle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  kind: 'chip' | 'spark' | 'smoke' | 'flame';
}

interface ArrowProjectile {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  stuck: boolean;
}

const BEST_DAYS_KEY = 'ormon_best_days_v1';

// Module-scope reusable scratch math objects (zero GC in animation loop)
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _sunColor = new THREE.Color();
const _horizonColor = new THREE.Color();
const _skyZenith = new THREE.Color();
const _tmpQuat = new THREE.Quaternion();

export class ForestGameEngine {
  private container: HTMLElement;
  private onHud: (snap: HudSnapshot) => void;

  private isSoftwareGl: boolean;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private gradePass: ShaderPass | null = null;

  private textures: TextureLibrary;
  private audio = new ForestAudio();

  private skyDome: THREE.Mesh;
  private waterMesh!: THREE.Mesh;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private fog: THREE.FogExp2;

  private terrainMesh!: THREE.Mesh;
  private terrainBaseHeights!: Float32Array;
  private terrainMat!: THREE.MeshStandardMaterial;
  private barkMat!: THREE.MeshStandardMaterial;
  private rockMat!: THREE.MeshStandardMaterial;
  private woodMat!: THREE.MeshStandardMaterial;
  private foliageMat!: THREE.MeshStandardMaterial;
  private grassMat!: THREE.MeshStandardMaterial;
  private clothMat!: THREE.MeshStandardMaterial;
  private ashMat!: THREE.MeshStandardMaterial;

  private grassShaderRef: THREE.WebGLProgramParametersWithUniforms | null = null;
  private viewModel: ViewModelRig;

  // World collections
  private choppableTrees: ChoppableTree[] = [];
  private collectibles: Collectible[] = [];
  private campfires: BuiltCampfire[] = [];
  private structures: BuiltStructure[] = [];
  private wolves: WolfEntity[] = [];
  private bears: BearEntity[] = [];
  private deer: DeerEntity[] = [];
  private arrows: ArrowProjectile[] = [];
  private colliders: { x: number; z: number; r: number }[] = [];
  private nextId = 1;
  private instancedCount = 0;
  private subdivTriangles = 0;

  // Particle systems
  private burstPoints!: THREE.Points;
  private burstPositions!: Float32Array;
  private burstColors!: Float32Array;
  private burstParticles: Particle[] = [];
  private maxBurstParticles = 240;

  private firePoints!: THREE.Points;
  private firePositions!: Float32Array;
  private fireColors!: Float32Array;
  private fireSeeds!: Float32Array;

  private smokePoints!: THREE.Points;
  private smokePositions!: Float32Array;
  private smokeSeeds!: Float32Array;

  private ambientPoints!: THREE.Points;
  private ambientPositions!: Float32Array;
  private ambientBaseY!: Float32Array;
  private ambientMat!: THREE.PointsMaterial;

  // Build preview ghost
  private ghostGroup: THREE.Group | null = null;
  private ghostKind: BuildRecipeId | null = null;
  private ghostValid = false;
  private ghostPos = new THREE.Vector3();

  // Player & game state
  private phase: GamePhase = 'title';
  private pointerLocked = false;
  private draggingLook = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  private playerPos = new THREE.Vector3(CAMP_CENTER.x, 2, CAMP_CENTER.y + 4.5);
  private playerVel = new THREE.Vector3();
  private playerYaw = Math.PI; // Facing camp & mountain lake
  private playerPitch = -0.06;
  private grounded = true;
  private eyeHeight = 1.72;
  private keys = new Set<string>();

  private health = 100;
  private hunger = 92;
  private thirst = 94;
  private stamina = 100;
  private warmth = 88;
  private day = 1;
  private bestDays = 1;
  private timeOfDay = 0.38; // Bright crisp late morning start
  private dayLengthSec = 175;
  private activeTool: ActiveTool = 'axe';
  private buildMode: BuildRecipeId | null = null;
  private inventory: Inventory = {
    wood: 2,
    stone: 1,
    stick: 2,
    berry: 2,
    rawMeat: 0,
    cookedMeat: 0,
    pelt: 0,
    arrows: 10,
  };
  private treesChopped = 0;
  private wolvesDefeated = 0;
  private bearsDefeated = 0;
  private deerHunted = 0;
  private hurtFlash = 0;
  private swingCooldown = 0;
  private footstepTimer = 0;
  private howlTimer = 28;
  private toast: string | null = null;
  private toastTimer = 0;
  private hudTimer = 0;
  private elapsed = 0;
  private lastFrameTime = 0;
  private frameId = 0;
  private disposed = false;
  private wolfWarning = false;
  private bearWarning = false;
  private crouching = false;
  private nearFire = false;

  private currentPrompt: HudSnapshot['prompt'] = null;
  private interactAction: (() => void) | null = null;
  private graphics: GraphicsSettings = { ...DEFAULT_GRAPHICS };

  // Opening intro ("The Forest"-style plane crash & wake-up sequence)
  private introTimer = 0;
  private introStage: 'plane' | 'impact' | 'wake' = 'plane';
  private introFadeBlack = 0;
  private introCaption = '';
  private introBlink = 0;
  private introImpactPlayed = false;
  private planeCabinGroup: THREE.Group | null = null;
  private planeAlarmLight: THREE.PointLight | null = null;

  // Touch / Mobile controls
  private touchMoveX = 0;
  private touchMoveY = 0;
  private touchSprinting = false;

  // Multiplayer client & remote player state
  private mp: MultiplayerClient;
  private mpStatus: 'offline' | 'connecting' | 'online' | 'error' = 'offline';
  private mpRoomId = 'asosiy';
  private mpSelfId: string | null = null;
  private mpPlayers: Map<string, MpPlayerSummary> = new Map();
  private mpChat: MpChatSummary[] = [];
  private remoteAvatars: Map<string, RemoteAvatar> = new Map();
  private syncedStructureIds = new Set<string>();
  private lastWorldName = 'Sayyoh';
  private advancedSystems!: AdvancedSystems;
  private lastSunDir = new THREE.Vector3(0.4, 0.55, 0.6).normalize();
  private lastNightFactor = 0;

  // Bound event listeners
  private onResizeBound: () => void;
  private onKeyDownBound: (e: KeyboardEvent) => void;
  private onKeyUpBound: (e: KeyboardEvent) => void;
  private onMouseMoveBound: (e: MouseEvent) => void;
  private onMouseDownBound: (e: MouseEvent) => void;
  private onMouseUpBound: () => void;
  private onPointerLockChangeBound: () => void;
  private onContextLostBound: (e: Event) => void;

  constructor(container: HTMLElement, onHud: (snap: HudSnapshot) => void) {
    this.container = container;
    this.onHud = onHud;

    try {
      const saved = localStorage.getItem(BEST_DAYS_KEY);
      if (saved) this.bestDays = Math.max(1, parseInt(saved, 10) || 1);
    } catch {
      // ignore storage errors
    }

    // Detect software WebGL strictly for rendering cost guards
    this.isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this.graphics.exposure;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl && this.graphics.shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.fog = new THREE.FogExp2('#8eaec2', 0.0044);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(68, width / height, 0.12, 680);
    this.scene.add(this.camera);

    // Zero-dependency PMREM studio environment reflection for metals & PBR specular
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Procedural PBR textures
    this.textures = createTextureLibrary(this.renderer);

    // Lighting rig: warm directional sun/moon + cool sky/ground hemisphere
    this.sunLight = new THREE.DirectionalLight('#fff2d6', 2.4);
    this.sunLight.position.set(42, 58, 34);
    this.sunLight.castShadow = !this.isSoftwareGl;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 165;
    const d = 44;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.028;
    this.sunLight.shadow.radius = 3;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight('#8cbbe0', '#3d4530', 0.82);
    this.scene.add(this.hemiLight);

    // Atmospheric scattering sky dome
    this.skyDome = createSkyDome();
    this.scene.add(this.skyDome);

    // Create shared PBR materials
    this.initMaterials();

    // Build terrain, water, camp, forest, instanced foliage, rocks, and wildlife
    this.buildWorld();

    // First-person skeletal arm & tools attached to camera
    this.viewModel = createViewModelRig(this.textures.wood, this.textures.steel, this.textures.cloth);
    this.camera.add(this.viewModel.root);
    this.viewModel.root.visible = false;

    // Post-processing Color Grading + subtle bloom (hardware GPUs)
    if (!this.isSoftwareGl) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(width, height),
        0.22,
        0.45,
        0.88,
      );
      this.composer.addPass(this.bloomPass);
      this.gradePass = new ShaderPass(ColorGradingShader);
      this.composer.addPass(this.gradePass);
      this.applyColorGradePreset(this.graphics.colorGrade);
    }

    // Place player at camp clearing facing the lake
    this.playerPos.set(CAMP_CENTER.x - 1.5, groundHeightAt(CAMP_CENTER.x - 1.5, CAMP_CENTER.y + 6), CAMP_CENTER.y + 6);
    this.updateSunAndAtmosphere(0);

    // Initialize real-time multiplayer client
    this.mp = new MultiplayerClient({
      onStatus: (status, roomId, selfId) => {
        this.mpStatus = status;
        if (roomId) this.mpRoomId = roomId;
        this.mpSelfId = selfId;
        if (status === 'offline') {
          this.clearRemoteAvatars();
          this.mpPlayers.clear();
        }
        this.pushHud();
      },
      onInit: (players, choppedTreeIds, structures) => {
        this.mpPlayers.clear();
        this.clearRemoteAvatars();
        for (const p of players) {
          this.mpPlayers.set(p.id, {
            id: p.id,
            name: p.name,
            color: p.color,
            health: p.health,
          });
          if (p.id !== this.mpSelfId) {
            this.spawnRemoteAvatar(p);
          }
        }
        for (const treeId of choppedTreeIds) {
          const t = this.choppableTrees.find((tr) => tr.id === treeId);
          if (t && !t.fallen) {
            t.fallen = true;
            t.falling = false;
            t.hp = 0;
            t.group.visible = false;
            const ci = this.colliders.findIndex((c) => Math.hypot(c.x - t.x, c.z - t.z) < 0.8);
            if (ci !== -1) this.colliders.splice(ci, 1);
          }
        }
        for (const s of structures) {
          this.applyRemoteStructure(s);
        }
        this.showToast(`"${this.mpRoomId}" xonasiga ulandingiz (${players.length} o'yinchi).`);
        this.pushHud();
      },
      onPlayerJoined: (player) => {
        this.mpPlayers.set(player.id, {
          id: player.id,
          name: player.name,
          color: player.color,
          health: player.health,
        });
        if (player.id !== this.mpSelfId) {
          this.spawnRemoteAvatar(player);
          this.showToast(`${player.name} xonaga qo'shildi!`);
        }
        this.pushHud();
      },
      onPlayerMoved: (p) => {
        const existing = this.mpPlayers.get(p.id);
        if (existing) {
          existing.health = p.health;
        }
        const av = this.remoteAvatars.get(p.id);
        if (av) {
          av.targetPos.set(p.x, p.y, p.z);
          av.targetYaw = p.yaw;
          av.speed = p.speed;
          av.axeMesh.visible = p.tool === 'axe';
          av.torchMesh.visible = p.tool === 'torch';
        }
      },
      onPlayerSwung: (id) => {
        const av = this.remoteAvatars.get(id);
        if (av) av.swingTimer = 0.36;
      },
      onPlayerLeft: (id) => {
        const info = this.mpPlayers.get(id);
        this.mpPlayers.delete(id);
        const av = this.remoteAvatars.get(id);
        if (av) {
          this.scene.remove(av.group);
          av.dispose();
          this.remoteAvatars.delete(id);
        }
        if (info) this.showToast(`${info.name} xonadan chiqdi.`);
        this.pushHud();
      },
      onTreeChopped: (treeId, dirX, dirZ) => {
        const t = this.choppableTrees.find((tr) => tr.id === treeId);
        if (t && !t.fallen && !t.falling) {
          t.hp = 0;
          t.falling = true;
          t.fallDirX = dirX;
          t.fallDirZ = dirZ;
          const ci = this.colliders.findIndex((c) => Math.hypot(c.x - t.x, c.z - t.z) < 0.8);
          if (ci !== -1) this.colliders.splice(ci, 1);
          this.audio.playTreeFall();
        }
      },
      onStructureBuilt: (s) => {
        this.applyRemoteStructure(s);
      },
      onChat: (msg: ChatMessage) => {
        this.mpChat.push({
          id: msg.id,
          fromName: msg.fromName,
          color: msg.color,
          text: msg.text,
        });
        if (this.mpChat.length > 25) {
          this.mpChat.splice(0, this.mpChat.length - 25);
        }
        this.pushHud();
      },
      onError: (message) => {
        this.showToast(message);
      },
    });

    // Pre-compile shaders on hardware GPUs
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Event bindings
    this.onResizeBound = () => this.handleResize();
    this.onKeyDownBound = (e) => this.handleKeyDown(e);
    this.onKeyUpBound = (e) => this.keys.delete(e.code);
    this.onMouseMoveBound = (e) => this.handleMouseMove(e);
    this.onMouseDownBound = (e) => this.handleMouseDown(e);
    this.onMouseUpBound = () => {
      this.draggingLook = false;
    };
    this.onPointerLockChangeBound = () => {
      this.pointerLocked = document.pointerLockElement === this.renderer.domElement;
      this.pushHud();
    };
    this.onContextLostBound = (e) => {
      e.preventDefault();
    };

    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    this.renderer.domElement.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeBound);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLostBound);

    this.lastFrameTime = performance.now();
    this.pushHud();
    this.tick();
  }

  private initMaterials() {
    this.terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.textures.ground.map,
      normalMap: this.textures.ground.normalMap,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: this.textures.ground.roughnessMap,
      aoMap: this.textures.ground.aoMap,
      aoMapIntensity: 0.72,
      roughness: 0.94,
      metalness: 0.0,
    });

    this.barkMat = new THREE.MeshStandardMaterial({
      map: this.textures.bark.map,
      normalMap: this.textures.bark.normalMap,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: this.textures.bark.roughnessMap,
      aoMap: this.textures.bark.aoMap,
      aoMapIntensity: 0.8,
      roughness: 0.92,
      metalness: 0.0,
    });

    this.rockMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: this.textures.rock.map,
      normalMap: this.textures.rock.normalMap,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: this.textures.rock.roughnessMap,
      aoMap: this.textures.rock.aoMap,
      aoMapIntensity: 0.85,
      roughness: 0.88,
      metalness: 0.05,
    });

    this.woodMat = new THREE.MeshStandardMaterial({
      map: this.textures.wood.map,
      normalMap: this.textures.wood.normalMap,
      roughnessMap: this.textures.wood.roughnessMap,
      aoMap: this.textures.wood.aoMap,
      aoMapIntensity: 0.65,
      roughness: 0.82,
      metalness: 0.02,
    });

    this.foliageMat = new THREE.MeshStandardMaterial({
      color: '#345230',
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.0,
      side: THREE.FrontSide,
    });

    this.clothMat = new THREE.MeshStandardMaterial({
      map: this.textures.cloth,
      roughness: 0.9,
      metalness: 0.0,
    });

    this.ashMat = new THREE.MeshStandardMaterial({
      color: '#2b2826',
      roughness: 0.98,
      metalness: 0.0,
    });

    // Wind-animated grass material extended via onBeforeCompile
    this.grassMat = new THREE.MeshStandardMaterial({
      color: '#6b8544',
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    this.grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = { value: 0 };
      this.grassShaderRef = shader;
      shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float windH = clamp(position.y * 1.4, 0.0, 1.0);
        vec3 instWorld = vec3(0.0);
        #ifdef USE_INSTANCING
          instWorld = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        float gust = sin(uTime * 1.8 + instWorld.x * 0.25 + instWorld.z * 0.2) * 0.14
                   + sin(uTime * 3.4 + instWorld.x * 0.7) * 0.05;
        transformed.x += gust * windH * windH;
        transformed.z += gust * 0.55 * windH * windH;
        `,
      );
    };
  }

  private buildWorld() {
    const rng = mulberry32(202607);

    // 1. Displaced & AO-baked Terrain Mesh (Expanded 530x530m alpine valley)
    const { geometry: terrainGeo, baseHeights } = buildTerrainGeometry(530, 196, 1.0);
    this.terrainBaseHeights = baseHeights;
    this.terrainMesh = new THREE.Mesh(terrainGeo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.castShadow = false;
    this.scene.add(this.terrainMesh);

    // 2. Alpine Lake Water Surface
    this.waterMesh = createWaterSurface(this.textures.waterNormal, LAKE_RADIUS + 4.5);
    this.waterMesh.position.set(LAKE_CENTER.x, WATER_LEVEL, LAKE_CENTER.y);
    this.scene.add(this.waterMesh);

    // 3. Starter Expedition Clearing Landmark (weathered crate + torn tent + glowing ember campfire)
    const campY = groundHeightAt(CAMP_CENTER.x, CAMP_CENTER.y);
    this.spawnCampfire(CAMP_CENTER.x, CAMP_CENTER.y, 120);

    // Expedition supply crate near camp
    const crateGroup = new THREE.Group();
    const crateBody = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.72, 0.78), this.woodMat);
    crateBody.position.y = 0.36;
    crateBody.castShadow = true;
    crateBody.receiveShadow = true;
    crateGroup.add(crateBody);
    const strapMat = new THREE.MeshStandardMaterial({ color: '#2b2d30', metalness: 0.78, roughness: 0.36 });
    for (const sx of [-0.36, 0.36]) {
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.75, 0.81), strapMat);
      strap.position.set(sx, 0.37, 0);
      crateGroup.add(strap);
    }
    const crateX = CAMP_CENTER.x - 3.6;
    const crateZ = CAMP_CENTER.y - 1.2;
    crateGroup.position.set(crateX, groundHeightAt(crateX, crateZ), crateZ);
    crateGroup.rotation.y = 0.42;
    this.scene.add(crateGroup);
    this.colliders.push({ x: crateX, z: crateZ, r: 0.75 });

    // Expedition canvas lean-to tent behind clearing
    const tentGroup = new THREE.Group();
    const tentCanvasMat = new THREE.MeshStandardMaterial({
      color: '#a8916f',
      roughness: 0.94,
      side: THREE.DoubleSide,
    });
    const poleGeo = new THREE.CylinderGeometry(0.045, 0.055, 2.3, 6);
    const poleL = new THREE.Mesh(poleGeo, this.barkMat);
    poleL.position.set(-1.1, 0.85, 0);
    poleL.rotation.z = -0.35;
    poleL.castShadow = true;
    tentGroup.add(poleL);
    const poleR = new THREE.Mesh(poleGeo, this.barkMat);
    poleR.position.set(1.1, 0.85, 0);
    poleR.rotation.z = 0.35;
    poleR.castShadow = true;
    tentGroup.add(poleR);
    const tarp = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.4), tentCanvasMat);
    tarp.position.set(0, 1.02, -0.15);
    tarp.rotation.x = -0.82;
    tarp.castShadow = true;
    tarp.receiveShadow = true;
    tentGroup.add(tarp);
    const kilimBed = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, 1.85), this.clothMat);
    kilimBed.position.set(0, 0.04, 0.3);
    kilimBed.receiveShadow = true;
    tentGroup.add(kilimBed);
    const tentX = CAMP_CENTER.x - 5.2;
    const tentZ = CAMP_CENTER.y + 3.2;
    tentGroup.position.set(tentX, groundHeightAt(tentX, tentZ), tentZ);
    tentGroup.rotation.y = 0.82;
    this.scene.add(tentGroup);

    // Subtle trail marker stones leading toward lake
    const markerGeo = buildSubdividedBoulder(0.32, 83, 1);
    this.subdivTriangles += markerGeo.index ? markerGeo.index.count / 3 : 0;
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      const mx = THREE.MathUtils.lerp(CAMP_CENTER.x + 2.5, LAKE_CENTER.x - 15.5, t) + (rng() - 0.5) * 1.4;
      const mz = THREE.MathUtils.lerp(CAMP_CENTER.y - 1.5, LAKE_CENTER.y + 10.5, t) + (rng() - 0.5) * 1.4;
      const m = new THREE.Mesh(markerGeo, this.rockMat);
      m.position.set(mx, groundHeightAt(mx, mz) - 0.06, mz);
      m.scale.setScalar(0.75 + rng() * 0.45);
      m.rotation.y = rng() * Math.PI * 2;
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
    }

    // 4. Shared Tree Geometries (for both hero choppable trees & instanced forest)
    const trunkGeo = buildPineTrunkGeometry(10.5, 0.38);
    const canopyGeo = buildSpruceCanopyGeometry(10.2, 2.75);
    const heroShadowGeo = new THREE.PlaneGeometry(3.8, 3.8);
    heroShadowGeo.rotateX(-Math.PI / 2);
    const heroShadowMat = new THREE.MeshBasicMaterial({
      map: this.textures.contactShadow,
      transparent: true,
      depthWrite: false,
      opacity: 0.42,
    });

    // Place 64 interactive choppable hero pine trees across the expanded valley
    let placedHero = 0;
    for (let attempt = 0; attempt < 540 && placedHero < 64; attempt++) {
      const ang = rng() * Math.PI * 2;
      const dist = 10 + Math.sqrt(rng()) * 112;
      const x = CAMP_CENTER.x + Math.cos(ang) * dist;
      const z = CAMP_CENTER.y + Math.sin(ang) * dist;
      const y = groundHeightAt(x, z);
      if (y < WATER_LEVEL + 0.55) continue;
      if (Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.y) < 8.5) continue;
      if (this.colliders.some((c) => Math.hypot(c.x - x, c.z - z) < 3.6)) continue;

      const scale = 0.85 + rng() * 0.42;
      const tg = new THREE.Group();
      const trunk = new THREE.Mesh(trunkGeo, this.barkMat);
      trunk.scale.setScalar(scale);
      trunk.castShadow = true;
      trunk.receiveShadow = true;
      tg.add(trunk);

      const canopyTint = this.foliageMat.clone();
      canopyTint.color.setHSL(0.31 + (rng() - 0.5) * 0.04, 0.32 + rng() * 0.08, 0.25 + rng() * 0.07);
      const canopy = new THREE.Mesh(canopyGeo, canopyTint);
      canopy.scale.setScalar(scale);
      canopy.castShadow = true;
      canopy.receiveShadow = true;
      tg.add(canopy);

      const shadow = new THREE.Mesh(heroShadowGeo, heroShadowMat);
      shadow.position.y = 0.06;
      shadow.scale.setScalar(scale);
      tg.add(shadow);

      tg.position.set(x, y - 0.08, z);
      tg.rotation.y = rng() * Math.PI * 2;
      this.scene.add(tg);

      this.choppableTrees.push({
        id: this.nextId++,
        group: tg,
        x,
        z,
        y,
        radius: 0.55 * scale,
        hp: 4,
        maxHp: 4,
        falling: false,
        fallAngle: 0,
        fallDirX: 1,
        fallDirZ: 0,
        fallen: false,
        shake: 0,
        shadow,
      });
      this.colliders.push({ x, z, r: 0.58 * scale });
      placedHero++;
    }

    // 5. GPU-Instanced Outer Tian-Shan Pine Forest (560 multi-part trees)
    const forestCount = 560;
    const trunkInst = new THREE.InstancedMesh(trunkGeo, this.barkMat, forestCount);
    const canopyInst = new THREE.InstancedMesh(canopyGeo, this.foliageMat, forestCount);
    trunkInst.castShadow = false;
    trunkInst.receiveShadow = true;
    canopyInst.castShadow = false;
    canopyInst.receiveShadow = true;

    let fIdx = 0;
    for (let attempt = 0; attempt < 2600 && fIdx < forestCount; attempt++) {
      const ang = rng() * Math.PI * 2;
      const dist = 34 + Math.sqrt(rng()) * 175;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      const y = groundHeightAt(x, z);
      if (y < WATER_LEVEL + 0.65 || y > 34) continue;
      if (Math.hypot(x - LAKE_CENTER.x, z - LAKE_CENTER.y) < LAKE_RADIUS + 3.2) continue;

      const s = 0.8 + rng() * 0.65;
      _dummy.position.set(x, y - 0.14, z);
      _dummy.rotation.set((rng() - 0.5) * 0.05, rng() * Math.PI * 2, (rng() - 0.5) * 0.05);
      _dummy.scale.set(s * (0.9 + rng() * 0.2), s * (0.9 + rng() * 0.25), s * (0.9 + rng() * 0.2));
      _dummy.updateMatrix();
      trunkInst.setMatrixAt(fIdx, _dummy.matrix);
      canopyInst.setMatrixAt(fIdx, _dummy.matrix);

      // Subtle per-instance foliage color variation (deep emerald to golden-olive spruce)
      _color.setHSL(0.28 + (rng() - 0.45) * 0.08, 0.3 + rng() * 0.14, 0.45 + rng() * 0.25);
      canopyInst.setColorAt(fIdx, _color);
      _color.setScalar(0.85 + rng() * 0.25);
      trunkInst.setColorAt(fIdx, _color);
      fIdx++;
    }
    trunkInst.count = fIdx;
    canopyInst.count = fIdx;
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.instanceMatrix.needsUpdate = true;
    if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    if (trunkInst.instanceColor) trunkInst.instanceColor.needsUpdate = true;
    trunkInst.computeBoundingSphere();
    canopyInst.computeBoundingSphere();
    this.scene.add(trunkInst, canopyInst);
    this.instancedCount += fIdx;

    // 6. Subdivided & Displaced Instanced Granite Boulders (300 instances)
    const boulderGeo = buildSubdividedBoulder(1.0, 19, 2);
    const boulderCount = 300;
    this.subdivTriangles += (boulderGeo.index ? boulderGeo.index.count / 3 : 0) * boulderCount;
    const boulderInst = new THREE.InstancedMesh(boulderGeo, this.rockMat, boulderCount);
    boulderInst.castShadow = !this.isSoftwareGl;
    boulderInst.receiveShadow = true;

    let bIdx = 0;
    for (let attempt = 0; attempt < 1200 && bIdx < boulderCount; attempt++) {
      const ang = rng() * Math.PI * 2;
      const dist = 7 + Math.sqrt(rng()) * 195;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      const y = groundHeightAt(x, z);
      if (Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.y) < 5.2) continue;

      const s = 0.35 + Math.pow(rng(), 2.1) * 1.9;
      _dummy.position.set(x, y - 0.18 * s, z);
      _dummy.rotation.set((rng() - 0.5) * 0.25, rng() * Math.PI * 2, (rng() - 0.5) * 0.25);
      _dummy.scale.set(s * (0.85 + rng() * 0.4), s * (0.65 + rng() * 0.4), s * (0.85 + rng() * 0.4));
      _dummy.updateMatrix();
      boulderInst.setMatrixAt(bIdx, _dummy.matrix);
      _color.setHSL(0.08 + rng() * 0.14, 0.06, 0.72 + rng() * 0.35);
      boulderInst.setColorAt(bIdx, _color);
      if (s > 1.25 && dist < PLAYABLE_RADIUS) {
        this.colliders.push({ x, z, r: s * 0.85 });
      }
      bIdx++;
    }
    boulderInst.count = bIdx;
    boulderInst.instanceMatrix.needsUpdate = true;
    if (boulderInst.instanceColor) boulderInst.instanceColor.needsUpdate = true;
    boulderInst.computeBoundingSphere();
    this.scene.add(boulderInst);
    this.instancedCount += bIdx;

    // 7. Wind-Animated GPU-Instanced Grass Meadow (3,000 tufts)
    const grassGeo = buildGrassBladeGeometry();
    const grassCount = 3000;
    const grassInst = new THREE.InstancedMesh(grassGeo, this.grassMat, grassCount);
    grassInst.castShadow = false;
    grassInst.receiveShadow = true;

    let gIdx = 0;
    for (let attempt = 0; attempt < 7200 && gIdx < grassCount; attempt++) {
      const ang = rng() * Math.PI * 2;
      const dist = 3 + Math.sqrt(rng()) * 135;
      const x = CAMP_CENTER.x + Math.cos(ang) * dist;
      const z = CAMP_CENTER.y + Math.sin(ang) * dist;
      const y = groundHeightAt(x, z);
      if (y < WATER_LEVEL + 0.25 || y > 18) continue;
      if (Math.hypot(x - CAMP_CENTER.x, z - CAMP_CENTER.y) < 2.2) continue;

      const s = 0.75 + rng() * 0.85;
      _dummy.position.set(x, y - 0.04, z);
      _dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      _dummy.scale.set(s, s * (0.75 + rng() * 0.65), s);
      _dummy.updateMatrix();
      grassInst.setMatrixAt(gIdx, _dummy.matrix);
      _color.setHSL(0.22 + rng() * 0.09, 0.36 + rng() * 0.14, 0.72 + rng() * 0.32);
      grassInst.setColorAt(gIdx, _color);
      gIdx++;
    }
    grassInst.count = gIdx;
    grassInst.instanceMatrix.needsUpdate = true;
    if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
    grassInst.computeBoundingSphere();
    this.scene.add(grassInst);
    this.instancedCount += gIdx;

    // 8. Collectible Resources (Stones, Sticks, Wild Berry Bushes)
    const smallStoneGeo = buildSubdividedBoulder(0.24, 41, 1);
    for (let i = 0; i < 48; i++) {
      const p = this.findClearSpot(rng, 6, 128);
      const m = new THREE.Mesh(smallStoneGeo, this.rockMat);
      m.position.set(p.x, p.y - 0.02, p.z);
      m.scale.setScalar(0.85 + rng() * 0.55);
      m.rotation.y = rng() * Math.PI * 2;
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
      this.collectibles.push({
        id: this.nextId++,
        kind: 'stone',
        mesh: m,
        x: p.x,
        y: p.y,
        z: p.z,
        picked: false,
        regrowTimer: 0,
      });
    }

    const stickGeo = new THREE.CylinderGeometry(0.032, 0.04, 1.05, 6);
    stickGeo.rotateZ(Math.PI / 2);
    for (let i = 0; i < 48; i++) {
      const p = this.findClearSpot(rng, 5, 126);
      const m = new THREE.Mesh(stickGeo, this.barkMat);
      m.position.set(p.x, p.y + 0.05, p.z);
      m.rotation.set(0.05, rng() * Math.PI * 2, 0.04);
      m.castShadow = true;
      this.scene.add(m);
      this.collectibles.push({
        id: this.nextId++,
        kind: 'stick',
        mesh: m,
        x: p.x,
        y: p.y,
        z: p.z,
        picked: false,
        regrowTimer: 0,
      });
    }

    const bushLeafGeo = new THREE.DodecahedronGeometry(0.55, 1);
    const bushMat = new THREE.MeshStandardMaterial({ color: '#395b2f', roughness: 0.9 });
    const berryMat = new THREE.MeshStandardMaterial({ color: '#cf2a42', roughness: 0.35 });
    const berryDotGeo = new THREE.SphereGeometry(0.065, 6, 6);
    for (let i = 0; i < 36; i++) {
      const p = this.findClearSpot(rng, 7, 130);
      const bg = new THREE.Group();
      const leaf = new THREE.Mesh(bushLeafGeo, bushMat);
      leaf.scale.set(1.1, 0.72, 1.05);
      leaf.position.y = 0.28;
      leaf.castShadow = true;
      leaf.receiveShadow = true;
      bg.add(leaf);
      for (let b = 0; b < 6; b++) {
        const ba = (b / 6) * Math.PI * 2 + rng() * 0.4;
        const dot = new THREE.Mesh(berryDotGeo, berryMat);
        dot.position.set(Math.cos(ba) * 0.42, 0.36 + (b % 2) * 0.16, Math.sin(ba) * 0.42);
        bg.add(dot);
      }
      bg.position.set(p.x, p.y, p.z);
      this.scene.add(bg);
      this.collectibles.push({
        id: this.nextId++,
        kind: 'berry',
        mesh: bg,
        x: p.x,
        y: p.y,
        z: p.z,
        picked: false,
        regrowTimer: 0,
      });
    }

    // 9. Upgraded Sculpted Timber Wolves with Fur PBR Maps (6 wolves across expanded valley)
    for (let i = 0; i < 6; i++) {
      const wolf = createWolfEntity(i, this.textures.contactShadow, this.textures.fur);
      const ang = (i / 6) * Math.PI * 2 + 0.6;
      const dist = 34 + (i % 3) * 26;
      const wx = CAMP_CENTER.x + Math.cos(ang) * dist;
      const wz = CAMP_CENTER.y + Math.sin(ang) * dist;
      wolf.group.position.set(wx, groundHeightAt(wx, wz), wz);
      this.scene.add(wolf.group);
      this.wolves.push(wolf);
    }

    // 9a. Territorial Brown Bears ("Qo'ng'ir Ayiq") spread across deep outer forest
    const bearSpawns = [
      { ang: 0.9, dist: 52 },
      { ang: 2.1, dist: 96 },
      { ang: 3.15, dist: 68 },
      { ang: 4.5, dist: 112 },
      { ang: 5.4, dist: 82 },
    ];
    bearSpawns.forEach((sp, i) => {
      const bx = CAMP_CENTER.x + Math.cos(sp.ang) * sp.dist;
      const bz = CAMP_CENTER.y + Math.sin(sp.ang) * sp.dist;
      const bear = createBearEntity(i, this.textures.contactShadow, this.textures.fur, bx, bz);
      bear.group.position.set(bx, groundHeightAt(bx, bz), bz);
      this.scene.add(bear.group);
      this.bears.push(bear);
    });

    // 9a2. Skittish Mountain Deer ("Tog' Kiyigi") across wide valley meadows
    const deerSpawns = [
      { ang: -0.5, dist: 26 },
      { ang: 0.15, dist: 38 },
      { ang: 1.05, dist: 74 },
      { ang: 1.75, dist: 34 },
      { ang: 2.65, dist: 88 },
      { ang: 3.65, dist: 46 },
      { ang: 4.25, dist: 102 },
      { ang: 5.05, dist: 62 },
      { ang: 5.75, dist: 118 },
    ];
    deerSpawns.forEach((sp, i) => {
      let dx = CAMP_CENTER.x + Math.cos(sp.ang) * sp.dist;
      let dz = CAMP_CENTER.y + Math.sin(sp.ang) * sp.dist;
      if (Math.hypot(dx - LAKE_CENTER.x, dz - LAKE_CENTER.y) < LAKE_RADIUS + 4) {
        dx += 10;
      }
      const deer = createDeerEntity(i, this.textures.contactShadow, this.textures.fur, dx, dz);
      deer.group.position.set(dx, groundHeightAt(dx, dz), dz);
      this.scene.add(deer.group);
      this.deer.push(deer);
    });

    // 9b. Crashed Expedition Airplane Wreckage near camp (The Forest-style landmark)
    this.buildCrashedPlaneWreckage();

    // 9c. Plane Cabin Shell for opening cutscene
    this.buildIntroCabin();

    // 9d. Modular Outpost, Decals/Cracks/Old Gum, Rigged Scout (Mocap+IK), Cloth, Buoyancy, Boids & Volumetric Shafts
    this.advancedSystems = buildAdvancedSystems(this.textures);
    this.scene.add(this.advancedSystems.group);
    this.colliders.push(...this.advancedSystems.colliders);
    this.instancedCount += this.advancedSystems.getExtraInstancedCount();

    // 10. Multi-Layer GPU Particle Systems
    this.initParticles(rng);

    // Ensure starter campHeight is logged cleanly
    void campY;
  }

  private findClearSpot(rng: () => number, minD: number, maxD: number) {
    for (let i = 0; i < 80; i++) {
      const ang = rng() * Math.PI * 2;
      const dist = minD + rng() * (maxD - minD);
      const x = CAMP_CENTER.x + Math.cos(ang) * dist;
      const z = CAMP_CENTER.y + Math.sin(ang) * dist;
      const y = groundHeightAt(x, z);
      if (y > WATER_LEVEL + 0.35 && y < 14) {
        return { x, y, z };
      }
    }
    return { x: CAMP_CENTER.x + 8, y: groundHeightAt(CAMP_CENTER.x + 8, CAMP_CENTER.y), z: CAMP_CENTER.y };
  }

  private buildCrashedPlaneWreckage() {
    const wx = CAMP_CENTER.x + 16;
    const wz = CAMP_CENTER.y - 12;
    const wy = groundHeightAt(wx, wz);

    const group = new THREE.Group();
    group.position.set(wx, wy, wz);
    group.rotation.y = -0.72;
    group.rotation.z = 0.14;

    const hullMat = new THREE.MeshStandardMaterial({
      color: '#cfd5d8',
      metalness: 0.72,
      roughness: 0.42,
      envMapIntensity: 1.1,
    });
    const stripeMat = new THREE.MeshStandardMaterial({
      color: '#9e2b25',
      metalness: 0.35,
      roughness: 0.55,
    });
    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: '#2c3135',
      metalness: 0.68,
      roughness: 0.62,
    });
    const seatMat = new THREE.MeshStandardMaterial({
      color: '#243a4d',
      roughness: 0.88,
    });

    // Broken main fuselage cylinder
    const hull = new THREE.Mesh(
      new THREE.CylinderGeometry(1.48, 1.55, 7.6, 16, 1, true),
      hullMat,
    );
    hull.material.side = THREE.DoubleSide;
    hull.rotation.x = Math.PI / 2;
    hull.position.set(0, 1.25, 0);
    hull.castShadow = true;
    hull.receiveShadow = true;
    group.add(hull);

    // Red expedition stripe band
    const stripe = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 1.56, 7.55, 16, 1, true, 0.85, 0.25),
      stripeMat,
    );
    stripe.rotation.x = Math.PI / 2;
    stripe.position.set(0, 1.25, 0);
    group.add(stripe);

    const stripe2 = stripe.clone();
    stripe2.rotation.z = Math.PI;
    group.add(stripe2);

    // Tapered tail cone section
    const tailCone = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 1.48, 4.2, 14),
      hullMat,
    );
    tailCone.rotation.x = Math.PI / 2;
    tailCone.position.set(0, 1.32, -5.8);
    tailCone.castShadow = true;
    tailCone.receiveShadow = true;
    group.add(tailCone);

    // Vertical tail fin
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.7, 2.2), stripeMat);
    fin.position.set(0, 2.75, -6.5);
    fin.rotation.x = -0.38;
    fin.castShadow = true;
    group.add(fin);

    // Tilted broken wing stub
    const wing = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.22, 2.1), hullMat);
    wing.position.set(-3.4, 0.9, -0.5);
    wing.rotation.z = -0.22;
    wing.rotation.y = 0.24;
    wing.castShadow = true;
    wing.receiveShadow = true;
    group.add(wing);

    // Detached right wing resting on the ground nearby
    const wingR = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.22, 1.85), hullMat);
    wingR.position.set(3.9, 0.35, 1.8);
    wingR.rotation.z = 0.08;
    wingR.rotation.y = -0.45;
    wingR.castShadow = true;
    wingR.receiveShadow = true;
    group.add(wingR);

    // Torn floor & passenger seats inside fuselage
    const floor = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.16, 7.2), darkMetalMat);
    floor.position.set(0, 0.42, 0);
    floor.receiveShadow = true;
    group.add(floor);

    for (let row = -2; row <= 2; row += 1.4) {
      for (const sx of [-0.62, 0.62]) {
        const seat = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.62, 0.52), seatMat);
        seat.position.set(sx, 0.82, row);
        seat.rotation.z = (row * sx) * 0.08;
        seat.castShadow = true;
        group.add(seat);
      }
    }

    // Scorched engine turbine cowling & warm emergency light
    const engine = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.62, 1.45, 12), darkMetalMat);
    engine.rotation.x = Math.PI / 2;
    engine.position.set(-3.1, 0.55, 0.55);
    engine.castShadow = true;
    group.add(engine);

    const emberLight = new THREE.PointLight('#ff6a2b', 9, 14, 1.6);
    emberLight.position.set(0.4, 1.4, 3.6);
    group.add(emberLight);

    // Contact shadow grounding
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(13.5, 14),
      new THREE.MeshBasicMaterial({
        map: this.textures.contactShadow,
        transparent: true,
        depthWrite: false,
        opacity: 0.58,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0, 0.08, -1.5);
    group.add(shadow);

    this.scene.add(group);
    // Add wreckage colliders along fuselage length
    this.colliders.push({ x: wx, z: wz, r: 2.3 });
    this.colliders.push({ x: wx + 2.8, z: wz - 2.6, r: 2.0 });
    this.colliders.push({ x: wx - 2.5, z: wz + 2.2, r: 1.9 });
  }

  private buildIntroCabin() {
    const cabin = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({
      color: '#cfd5d8',
      roughness: 0.68,
      metalness: 0.2,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: '#20262b',
      roughness: 0.85,
    });
    const winFrameMat = new THREE.MeshStandardMaterial({
      color: '#5a6369',
      roughness: 0.5,
      metalness: 0.4,
    });

    // Side cabin ribs and overhead luggage bins framing the forward view
    for (const s of [-1, 1]) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.2, 4.4), wallMat);
      side.position.set(s * 1.18, 0.1, -1.4);
      cabin.add(side);

      const bin = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.36, 4.4), wallMat);
      bin.position.set(s * 0.84, 0.92, -1.4);
      bin.rotation.z = s * -0.25;
      cabin.add(bin);

      for (const wz of [-0.6, -1.65, -2.7]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.56, 0.42), winFrameMat);
        frame.position.set(s * 1.07, 0.16, wz);
        cabin.add(frame);
      }

      const seatBack = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.86, 0.14), darkMat);
      seatBack.position.set(s * 0.52, -0.35, -1.25);
      cabin.add(seatBack);
    }

    // Ceiling & floor framing
    const ceil = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.2, 4.4), darkMat);
    ceil.position.set(0, 1.12, -1.4);
    cabin.add(ceil);

    const floor = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.18, 4.4), darkMat);
    floor.position.set(0, -0.92, -1.4);
    cabin.add(floor);

    // Blinking red emergency warning light inside cabin
    this.planeAlarmLight = new THREE.PointLight('#ff2e24', 0, 7, 1.5);
    this.planeAlarmLight.position.set(0, 0.85, -1.1);
    cabin.add(this.planeAlarmLight);

    cabin.visible = false;
    this.planeCabinGroup = cabin;
    this.camera.add(cabin);
  }

  private initParticles(rng: () => number) {
    // Burst particles (wood chips, sparks)
    this.burstPositions = new Float32Array(this.maxBurstParticles * 3);
    this.burstColors = new Float32Array(this.maxBurstParticles * 3);
    const burstGeo = new THREE.BufferGeometry();
    burstGeo.setAttribute('position', new THREE.BufferAttribute(this.burstPositions, 3));
    burstGeo.setAttribute('color', new THREE.BufferAttribute(this.burstColors, 3));
    const burstMat = new THREE.PointsMaterial({
      size: 0.24,
      map: this.textures.softDot,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      alphaTest: 0.05,
    });
    this.burstPoints = new THREE.Points(burstGeo, burstMat);
    this.burstPoints.frustumCulled = false;
    this.scene.add(this.burstPoints);

    // Campfire flame/ember particles
    const fireCount = 72;
    this.firePositions = new Float32Array(fireCount * 3);
    this.fireColors = new Float32Array(fireCount * 3);
    this.fireSeeds = new Float32Array(fireCount);
    for (let i = 0; i < fireCount; i++) {
      this.fireSeeds[i] = rng();
      this.fireColors[i * 3] = 1.0;
      this.fireColors[i * 3 + 1] = 0.45 + rng() * 0.45;
      this.fireColors[i * 3 + 2] = 0.08 + rng() * 0.12;
    }
    const fireGeo = new THREE.BufferGeometry();
    fireGeo.setAttribute('position', new THREE.BufferAttribute(this.firePositions, 3));
    fireGeo.setAttribute('color', new THREE.BufferAttribute(this.fireColors, 3));
    const fireMat = new THREE.PointsMaterial({
      size: 0.46,
      map: this.textures.flameSprite,
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.firePoints = new THREE.Points(fireGeo, fireMat);
    this.firePoints.frustumCulled = false;
    this.scene.add(this.firePoints);

    // Rising smoke plume
    const smokeCount = 34;
    this.smokePositions = new Float32Array(smokeCount * 3);
    this.smokeSeeds = new Float32Array(smokeCount);
    for (let i = 0; i < smokeCount; i++) this.smokeSeeds[i] = rng();
    const smokeGeo = new THREE.BufferGeometry();
    smokeGeo.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    const smokeMat = new THREE.PointsMaterial({
      size: 1.85,
      map: this.textures.smokeSprite,
      color: '#c2c4be',
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    this.smokePoints = new THREE.Points(smokeGeo, smokeMat);
    this.smokePoints.frustumCulled = false;
    this.scene.add(this.smokePoints);

    // Floating forest pollen (day) / glowing fireflies (night)
    const ambCount = 160;
    this.ambientPositions = new Float32Array(ambCount * 3);
    this.ambientBaseY = new Float32Array(ambCount);
    for (let i = 0; i < ambCount; i++) {
      const a = rng() * Math.PI * 2;
      const d = 2 + Math.sqrt(rng()) * 38;
      const x = CAMP_CENTER.x + Math.cos(a) * d;
      const z = CAMP_CENTER.y + Math.sin(a) * d;
      const y = groundHeightAt(x, z) + 0.6 + rng() * 4.5;
      this.ambientPositions[i * 3] = x;
      this.ambientPositions[i * 3 + 1] = y;
      this.ambientPositions[i * 3 + 2] = z;
      this.ambientBaseY[i] = y;
    }
    const ambGeo = new THREE.BufferGeometry();
    ambGeo.setAttribute('position', new THREE.BufferAttribute(this.ambientPositions, 3));
    this.ambientMat = new THREE.PointsMaterial({
      size: 0.22,
      map: this.textures.softDot,
      color: '#fff4c2',
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ambientPoints = new THREE.Points(ambGeo, this.ambientMat);
    this.ambientPoints.frustumCulled = false;
    this.scene.add(this.ambientPoints);
  }

  private spawnBurst(x: number, y: number, z: number, count: number, kind: 'chip' | 'spark') {
    if (!this.graphics.particlesEnabled) return;
    for (let i = 0; i < count; i++) {
      if (this.burstParticles.length >= this.maxBurstParticles) this.burstParticles.shift();
      this.burstParticles.push({
        x: x + (Math.random() - 0.5) * 0.2,
        y: y + (Math.random() - 0.5) * 0.2,
        z: z + (Math.random() - 0.5) * 0.2,
        vx: (Math.random() - 0.5) * 4.2,
        vy: 1.8 + Math.random() * 3.4,
        vz: (Math.random() - 0.5) * 4.2,
        life: 0,
        maxLife: 0.45 + Math.random() * 0.45,
        size: kind === 'chip' ? 0.2 : 0.14,
        kind,
      });
    }
  }

  private spawnCampfire(x: number, z: number, fuel = 180) {
    const y = groundHeightAt(x, z);
    const group = buildCampfireGroup(this.rockMat, this.barkMat, this.ashMat);
    group.position.set(x, y, z);

    const flameMesh = new THREE.Mesh(
      new THREE.ConeGeometry(0.32, 0.92, 8),
      new THREE.MeshBasicMaterial({
        color: '#ff962c',
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      }),
    );
    flameMesh.position.y = 0.52;
    group.add(flameMesh);

    const light = new THREE.PointLight('#ff8f34', 18, 22, 1.45);
    light.position.set(0, 1.35, 0);
    group.add(light);

    this.scene.add(group);
    this.campfires.push({ id: this.nextId++, group, x, y, z, light, flameMesh, fuel });
  }

  private spawnWoodLog(x: number, z: number) {
    const y = groundHeightAt(x, z);
    const log = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 1.35, 8), this.barkMat);
    log.rotation.z = Math.PI / 2;
    log.rotation.y = Math.random() * Math.PI;
    log.position.set(x, y + 0.14, z);
    log.castShadow = true;
    log.receiveShadow = true;
    this.scene.add(log);
    this.collectibles.push({
      id: this.nextId++,
      kind: 'wood',
      mesh: log,
      x,
      y,
      z,
      picked: false,
      regrowTimer: 0,
    });
  }

  private showToast(msg: string) {
    this.toast = msg;
    this.toastTimer = 2.8;
    this.pushHud();
  }

  // Public API called from React UI
  startGame(skipCutscene = false) {
    this.audio.unlock();
    if (this.phase === 'dead') {
      this.restartGame();
      return;
    }
    if (skipCutscene) {
      this.finishIntro();
      return;
    }
    this.phase = 'intro';
    this.introTimer = 0;
    this.introStage = 'plane';
    this.introFadeBlack = 0;
    this.introBlink = 0;
    this.introImpactPlayed = false;
    this.introCaption = "Tyan-Shan tog'lari ustida parvoz...";
    this.viewModel.root.visible = false;
    if (this.planeCabinGroup) this.planeCabinGroup.visible = true;
    this.audio.playIntroPlane();
    this.pushHud();
  }

  skipIntro() {
    if (this.phase !== 'intro') return;
    this.finishIntro();
  }

  private finishIntro() {
    if (this.planeCabinGroup) this.planeCabinGroup.visible = false;
    this.introFadeBlack = 0;
    this.introBlink = 0;
    this.introCaption = '';
    this.phase = 'playing';
    this.viewModel.root.visible = true;
    this.playerPos.set(
      CAMP_CENTER.x - 1.5,
      groundHeightAt(CAMP_CENTER.x - 1.5, CAMP_CENTER.y + 6),
      CAMP_CENTER.y + 6,
    );
    this.playerYaw = Math.PI;
    this.playerPitch = -0.06;
    this.requestLock();
    this.showToast("Xush kelibsiz! Qorong'u tushmasdan boshpana quring.");
    this.pushHud();
  }

  restartGame() {
    this.audio.unlock();
    this.health = 100;
    this.hunger = 95;
    this.thirst = 95;
    this.stamina = 100;
    this.warmth = 92;
    this.day = 1;
    this.timeOfDay = 0.38;
    this.treesChopped = 0;
    this.wolvesDefeated = 0;
    this.bearsDefeated = 0;
    this.deerHunted = 0;
    this.hurtFlash = 0;
    this.crouching = false;
    this.bearWarning = false;
    this.wolfWarning = false;
    this.inventory = { wood: 2, stone: 1, stick: 2, berry: 2, rawMeat: 0, cookedMeat: 0, pelt: 0, arrows: 10 };
    this.activeTool = 'axe';
    this.viewModel.setTool('axe');
    this.viewModel.setHasArrows(true);
    this.setBuildMode(null);
    this.playerPos.set(CAMP_CENTER.x - 1.5, groundHeightAt(CAMP_CENTER.x - 1.5, CAMP_CENTER.y + 6), CAMP_CENTER.y + 6);
    this.playerYaw = Math.PI;
    this.playerPitch = -0.06;

    // Clear active arrows
    this.clearArrows();

    // Reset wolves away from camp
    this.wolves.forEach((w, i) => {
      const ang = (i / this.wolves.length) * Math.PI * 2 + 0.6;
      const wx = CAMP_CENTER.x + Math.cos(ang) * (32 + i * 4);
      const wz = CAMP_CENTER.y + Math.sin(ang) * (32 + i * 4);
      w.group.position.set(wx, groundHeightAt(wx, wz), wz);
      w.group.visible = true;
      w.hp = w.maxHp;
      w.state = 'patrol';
    });

    // Reset bears
    this.bears.forEach((b) => {
      b.group.position.set(b.homeX, groundHeightAt(b.homeX, b.homeZ), b.homeZ);
      b.group.visible = true;
      b.hp = b.maxHp;
      b.state = 'patrol';
      b.respawnTimer = 0;
    });

    // Reset deer
    this.deer.forEach((d) => {
      d.group.position.set(d.homeX, groundHeightAt(d.homeX, d.homeZ), d.homeZ);
      d.group.visible = true;
      d.hp = d.maxHp;
      d.state = 'graze';
      d.respawnTimer = 0;
    });

    this.campfires.forEach((f) => {
      f.fuel = Math.max(f.fuel, 120);
    });

    this.phase = 'playing';
    this.viewModel.root.visible = true;
    this.requestLock();
    this.showToast('Yangi kun boshlandi. Omon qoling!');
    this.pushHud();
  }

  requestLock() {
    try {
      this.renderer.domElement.requestPointerLock?.();
    } catch {
      // Fallback drag-to-look remains active
    }
  }

  releasePointerLock() {
    try {
      if (document.pointerLockElement) document.exitPointerLock?.();
    } catch {
      // ignore
    }
  }

  setTool(tool: ActiveTool) {
    this.activeTool = tool;
    this.setBuildMode(null);
    this.viewModel.setTool(tool);
    this.viewModel.setHasArrows(this.inventory.arrows > 0);
    this.pushHud();
  }

  craftArrows() {
    if (!canAfford(this.inventory, ARROW_CRAFT_COST)) {
      this.showToast("O'q yasash uchun Shox (2) va Tosh (1) kerak.");
      return;
    }
    this.inventory.stick -= ARROW_CRAFT_COST.stick ?? 0;
    this.inventory.stone -= ARROW_CRAFT_COST.stone ?? 0;
    this.inventory.arrows += 5;
    this.viewModel.setHasArrows(true);
    this.audio.playBuild();
    this.showToast("+5 ta o'q yasaldi! Kamon [5] tayyor.");
    this.pushHud();
  }

  private clearArrows() {
    for (const a of this.arrows) {
      this.scene.remove(a.mesh);
      a.mesh.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
          const m = (obj as THREE.Mesh).material;
          if (Array.isArray(m)) m.forEach((x) => x.dispose());
          else m.dispose();
        }
      });
    }
    this.arrows = [];
  }

  // Interactive Inventory actions (desktop & mobile)
  useInventoryItem(key: InventoryKey) {
    if (this.inventory[key] <= 0) return;
    if (key === 'berry') {
      this.inventory.berry--;
      this.hunger = Math.min(100, this.hunger + 16);
      this.thirst = Math.min(100, this.thirst + 8);
      this.health = Math.min(100, this.health + 5);
      this.audio.playGather();
      this.showToast('Meva yeyildi (+16 Ochlik, +8 Tashnalik)');
    } else if (key === 'cookedMeat') {
      this.inventory.cookedMeat--;
      this.hunger = Math.min(100, this.hunger + 38);
      this.health = Math.min(100, this.health + 18);
      this.audio.playGather();
      this.showToast("Qovurilgan go'sht yeyildi (+38 Ochlik, +18 Sog'liq)");
    } else if (key === 'rawMeat') {
      if (this.nearFire) {
        this.inventory.rawMeat--;
        this.inventory.cookedMeat++;
        this.audio.playGather();
        this.showToast("Go'sht gulxanda pishirildi!");
      } else {
        this.showToast("Pishirish uchun gulxan yoniga boring.");
      }
    } else if (key === 'arrows') {
      this.setTool('bow');
    } else if (key === 'pelt') {
      this.warmth = Math.min(100, this.warmth + 15);
      this.showToast("Qalin teri issiqlikni saqlashga yordam beradi.");
    }
    this.pushHud();
  }

  dropInventoryItem(key: InventoryKey) {
    if (this.inventory[key] <= 0) return;
    if (key === 'cookedMeat' || key === 'arrows' || key === 'pelt') {
      this.showToast("Bu buyumni tashlab bo'lmaydi.");
      return;
    }
    this.inventory[key]--;
    this.camera.getWorldDirection(_forward);
    const dx = this.playerPos.x + _forward.x * 2.0;
    const dz = this.playerPos.z + _forward.z * 2.0;
    const dy = groundHeightAt(dx, dz);
    const mat = key === 'stone' ? this.rockMat : key === 'berry' ? new THREE.MeshStandardMaterial({ color: '#c4273e' }) : this.barkMat;
    const geo = key === 'stone' ? buildSubdividedBoulder(0.22, 43, 1) : key === 'wood' ? new THREE.CylinderGeometry(0.12, 0.14, 1.1, 7) : new THREE.CylinderGeometry(0.035, 0.04, 0.9, 6);
    if (key === 'wood' || key === 'stick') geo.rotateZ(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(dx, dy + 0.12, dz);
    mesh.castShadow = true;
    this.scene.add(mesh);
    this.collectibles.push({
      id: this.nextId++,
      kind: key as Collectible['kind'],
      mesh,
      x: dx,
      y: dy,
      z: dz,
      picked: false,
      regrowTimer: 0,
    });
    this.showToast("Buyum yerga tashlandi.");
    this.pushHud();
  }

  // Mobile / Touch API
  setTouchMove(x: number, y: number) {
    this.touchMoveX = clamp(x, -1, 1);
    this.touchMoveY = clamp(y, -1, 1);
  }

  applyTouchLook(dx: number, dy: number) {
    if (this.phase !== 'playing') return;
    this.playerYaw -= dx * 0.0055;
    this.playerPitch = clamp(this.playerPitch - dy * 0.0048, -1.28, 1.28);
  }

  setTouchSprint(sprinting: boolean) {
    this.touchSprinting = sprinting;
  }

  triggerPrimary() {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    if (this.buildMode) {
      this.tryPlaceBuild();
    } else if (this.activeTool === 'berry' || this.activeTool === 'meat') {
      this.consumeFood();
    } else {
      this.performPrimaryAction();
    }
  }

  triggerInteract() {
    if (this.phase !== 'playing') return;
    if (this.interactAction) this.interactAction();
  }

  triggerJump() {
    if (this.phase !== 'playing') return;
    if (this.grounded && this.stamina > 12) {
      this.playerVel.y = 6.2;
      this.grounded = false;
      this.stamina = Math.max(0, this.stamina - 10);
    }
  }

  // Multiplayer public API
  connectMultiplayer(roomId: string, playerName: string) {
    this.lastWorldName = playerName.trim() || 'Sayyoh';
    this.mpRoomId = roomId.trim() || 'asosiy';
    this.mp.connect(this.mpRoomId, this.lastWorldName, {
      x: this.playerPos.x,
      y: this.playerPos.y,
      z: this.playerPos.z,
      yaw: this.playerYaw,
      pitch: this.playerPitch,
      tool: this.activeTool,
      health: this.health,
    });
  }

  disconnectMultiplayer() {
    this.mp.disconnect();
    this.clearRemoteAvatars();
    this.mpPlayers.clear();
    this.pushHud();
  }

  sendChat(text: string) {
    if (!text.trim()) return;
    this.mp.sendChat(text);
  }

  private clearRemoteAvatars() {
    this.remoteAvatars.forEach((a) => {
      this.scene.remove(a.group);
      a.dispose();
    });
    this.remoteAvatars.clear();
  }

  private spawnRemoteAvatar(p: RemotePlayerState) {
    if (p.id === this.mpSelfId || this.remoteAvatars.has(p.id)) return;
    const avatar = createRemotePlayerAvatar(p.name, p.color, this.textures.contactShadow);
    avatar.group.position.set(p.x, p.y, p.z);
    avatar.targetPos.set(p.x, p.y, p.z);
    avatar.targetYaw = p.yaw;
    this.scene.add(avatar.group);
    this.remoteAvatars.set(p.id, avatar);
  }

  private applyRemoteStructure(s: RemoteStructure) {
    if (this.syncedStructureIds.has(s.id)) return;
    this.syncedStructureIds.add(s.id);
    if (s.kind === 'campfire') {
      this.spawnCampfire(s.x, s.z, 210);
    } else if (s.kind === 'shelter') {
      const sh = buildShelterGroup(this.barkMat, this.woodMat, this.foliageMat, this.clothMat);
      sh.position.set(s.x, groundHeightAt(s.x, s.z), s.z);
      sh.rotation.y = s.yaw;
      this.scene.add(sh);
      this.structures.push({ id: this.nextId++, kind: 'shelter', group: sh, x: s.x, y: s.y, z: s.z });
      this.colliders.push({ x: s.x, z: s.z, r: 1.5 });
    } else if (s.kind === 'palisade') {
      const pal = buildPalisadeGroup(this.barkMat, this.woodMat);
      pal.position.set(s.x, groundHeightAt(s.x, s.z), s.z);
      pal.rotation.y = s.yaw;
      this.scene.add(pal);
      this.structures.push({ id: this.nextId++, kind: 'palisade', group: pal, x: s.x, y: s.y, z: s.z });
      this.colliders.push({ x: s.x, z: s.z, r: 1.1 });
    }
  }

  setBuildMode(kind: BuildRecipeId | null) {
    this.buildMode = kind;
    if (this.ghostGroup) {
      this.scene.remove(this.ghostGroup);
      this.ghostGroup = null;
      this.ghostKind = null;
    }
    if (kind) {
      const ghostMat = new THREE.MeshBasicMaterial({
        color: '#4de38f',
        transparent: true,
        opacity: 0.42,
        wireframe: false,
      });
      if (kind === 'campfire') {
        this.ghostGroup = buildCampfireGroup(ghostMat, ghostMat, ghostMat);
      } else if (kind === 'shelter') {
        this.ghostGroup = buildShelterGroup(ghostMat, ghostMat, ghostMat, ghostMat);
      } else {
        this.ghostGroup = buildPalisadeGroup(ghostMat, ghostMat);
      }
      this.ghostKind = kind;
      this.scene.add(this.ghostGroup);
    }
    this.pushHud();
  }

  setTimeOfDay(t: number) {
    this.timeOfDay = ((t % 1) + 1) % 1;
    this.updateSunAndAtmosphere(0);
    this.pushHud();
  }

  updateGraphics(patch: Partial<GraphicsSettings>) {
    this.graphics = { ...this.graphics, ...patch };
    this.renderer.toneMappingExposure = this.graphics.exposure;

    if (patch.shadowsEnabled !== undefined) {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl && this.graphics.shadowsEnabled;
      this.sunLight.castShadow = !this.isSoftwareGl && this.graphics.shadowsEnabled;
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (m && m.isMeshStandardMaterial) m.needsUpdate = true;
      });
    }

    if (patch.normalMapsEnabled !== undefined) {
      const on = this.graphics.normalMapsEnabled;
      this.terrainMat.normalMap = on ? this.textures.ground.normalMap : null;
      this.barkMat.normalMap = on ? this.textures.bark.normalMap : null;
      this.rockMat.normalMap = on ? this.textures.rock.normalMap : null;
      this.woodMat.normalMap = on ? this.textures.wood.normalMap : null;
      this.terrainMat.needsUpdate = true;
      this.barkMat.needsUpdate = true;
      this.rockMat.needsUpdate = true;
      this.woodMat.needsUpdate = true;
    }

    if (patch.aoEnabled !== undefined) {
      const intensity = this.graphics.aoEnabled ? 0.8 : 0.0;
      this.terrainMat.aoMapIntensity = intensity;
      this.barkMat.aoMapIntensity = intensity;
      this.rockMat.aoMapIntensity = intensity;
      this.woodMat.aoMapIntensity = intensity * 0.85;
    }

    if (patch.displacementScale !== undefined) {
      this.applyTerrainDisplacement(this.graphics.displacementScale);
    }

    if (patch.colorGrade !== undefined) {
      this.applyColorGradePreset(this.graphics.colorGrade);
    }

    if (patch.muted !== undefined) {
      this.audio.setMuted(this.graphics.muted);
    }

    if (patch.particlesEnabled !== undefined) {
      const v = this.graphics.particlesEnabled;
      this.firePoints.visible = v;
      this.smokePoints.visible = v;
      this.ambientPoints.visible = v;
      this.burstPoints.visible = v;
    }

    this.pushHud();
  }

  private applyTerrainDisplacement(scale: number) {
    const pos = this.terrainMesh.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, this.terrainBaseHeights[i] * scale + 0.65);
    }
    pos.needsUpdate = true;
    this.terrainMesh.geometry.computeVertexNormals();
  }

  private applyColorGradePreset(preset: GraphicsSettings['colorGrade']) {
    if (!this.gradePass) return;
    const p = COLOR_GRADE_PRESETS[preset];
    this.gradePass.uniforms.uLift.value.copy(p.lift);
    this.gradePass.uniforms.uGamma.value.copy(p.gamma);
    this.gradePass.uniforms.uGain.value.copy(p.gain);
    this.gradePass.uniforms.uSaturation.value = p.saturation;
    this.gradePass.uniforms.uContrast.value = p.contrast;
    this.gradePass.uniforms.uVignette.value = p.vignette;
  }

  private handleResize() {
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.composer) this.composer.setSize(w, h);
    if (this.bloomPass) this.bloomPass.resolution.set(w, h);
  }

  private handleKeyDown(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      this.keys.clear();
      return;
    }
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
      e.preventDefault();
    }
    this.keys.add(e.code);

    if (this.phase !== 'playing') return;

    if (e.code === 'Digit1') this.setTool('axe');
    else if (e.code === 'Digit2') this.setTool('torch');
    else if (e.code === 'Digit3') this.setTool('berry');
    else if (e.code === 'Digit4') this.setTool('meat');
    else if (e.code === 'Digit5') this.setTool('bow');
    else if (e.code === 'KeyC') {
      this.crouching = !this.crouching;
      this.showToast(this.crouching ? 'Yashirin rejim yoqildi' : 'Tik turish');
      this.pushHud();
    } else if (e.code === 'KeyE') {
      if (this.interactAction) {
        this.interactAction();
      }
    } else if (e.code === 'KeyF') {
      this.consumeFood();
    } else if (e.code === 'Escape' && this.buildMode) {
      this.setBuildMode(null);
    }
  }

  private consumeFood() {
    if (this.activeTool === 'meat' && this.inventory.cookedMeat > 0) {
      this.inventory.cookedMeat--;
      this.hunger = Math.min(100, this.hunger + 38);
      this.health = Math.min(100, this.health + 18);
      this.audio.playGather();
      this.showToast("Qovurilgan go'sht yeyildi (+38 Ochlik, +18 Sog'liq)");
    } else if (this.inventory.berry > 0) {
      this.inventory.berry--;
      this.hunger = Math.min(100, this.hunger + 16);
      this.thirst = Math.min(100, this.thirst + 8);
      this.health = Math.min(100, this.health + 5);
      this.audio.playGather();
      this.showToast('Meva yeyildi (+16 Ochlik, +8 Tashnalik)');
    } else if (this.inventory.cookedMeat > 0) {
      this.inventory.cookedMeat--;
      this.hunger = Math.min(100, this.hunger + 38);
      this.health = Math.min(100, this.health + 18);
      this.audio.playGather();
      this.showToast("Qovurilgan go'sht yeyildi (+38 Ochlik)");
    }
    this.pushHud();
  }

  private handleMouseMove(e: MouseEvent) {
    if (this.phase !== 'playing') return;
    if (this.pointerLocked) {
      this.playerYaw -= e.movementX * 0.0022;
      this.playerPitch = clamp(this.playerPitch - e.movementY * 0.0022, -1.28, 1.28);
    } else if (this.draggingLook) {
      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.playerYaw -= dx * 0.004;
      this.playerPitch = clamp(this.playerPitch - dy * 0.004, -1.28, 1.28);
    }
  }

  private handleMouseDown(e: MouseEvent) {
    if (this.phase !== 'playing') return;
    this.audio.unlock();

    if (e.button === 2) {
      if (this.buildMode) this.setBuildMode(null);
      return;
    }

    if (!this.pointerLocked) {
      this.draggingLook = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      this.requestLock();
    }

    if (this.buildMode) {
      this.tryPlaceBuild();
      return;
    }

    if (this.activeTool === 'berry' || this.activeTool === 'meat') {
      this.consumeFood();
      return;
    }

    this.performPrimaryAction();
  }

  private tryPlaceBuild() {
    if (!this.buildMode || !this.ghostValid) {
      this.showToast('Bu joyga qurib bo‘lmaydi.');
      return;
    }
    const recipe = BUILD_RECIPES.find((r) => r.id === this.buildMode)!;
    if (!canAfford(this.inventory, recipe.cost)) {
      this.showToast('Resurs yetarli emas.');
      return;
    }
    for (const [k, v] of Object.entries(recipe.cost)) {
      this.inventory[k as keyof Inventory] -= v ?? 0;
    }

    const { x, z } = this.ghostPos;
    const y = groundHeightAt(x, z);
    const kind = this.buildMode;
    const structId = `${this.mpSelfId || 'local'}-${Date.now()}-${this.nextId}`;
    this.syncedStructureIds.add(structId);

    if (kind === 'campfire') {
      this.spawnCampfire(x, z, 210);
      this.showToast('Gulxan yoqildi! Issiqlik va xavfsizlik.');
    } else if (kind === 'shelter') {
      const sh = buildShelterGroup(this.barkMat, this.woodMat, this.foliageMat, this.clothMat);
      sh.position.set(x, y, z);
      sh.rotation.y = this.playerYaw + Math.PI;
      this.scene.add(sh);
      this.structures.push({ id: this.nextId++, kind: 'shelter', group: sh, x, y, z });
      this.colliders.push({ x, z, r: 1.5 });
      this.showToast('Boshpana qurildi! [E] bilan uxlashingiz mumkin.');
    } else if (kind === 'palisade') {
      const pal = buildPalisadeGroup(this.barkMat, this.woodMat);
      pal.position.set(x, y, z);
      pal.rotation.y = this.playerYaw;
      this.scene.add(pal);
      this.structures.push({ id: this.nextId++, kind: 'palisade', group: pal, x, y, z });
      this.colliders.push({ x, z, r: 1.1 });
      this.showToast("Yog'och himoya devori o'rnatildi.");
    }

    this.mp.sendStructureBuilt({
      id: structId,
      kind,
      x,
      y,
      z,
      yaw: this.playerYaw + (kind === 'shelter' ? Math.PI : 0),
    });

    this.audio.playBuild();
    this.setBuildMode(null);
    this.pushHud();
  }

  private shootArrow() {
    if (this.inventory.arrows <= 0) {
      this.showToast("O'q tugadi! Sumka [I] da Shox (2) + Tosh (1) bilan yasang.");
      return;
    }
    this.inventory.arrows--;
    this.viewModel.setHasArrows(this.inventory.arrows > 0);
    this.swingCooldown = 0.56;
    this.viewModel.triggerSwing();
    this.mp.sendSwing();
    this.audio.playBowRelease();

    this.camera.getWorldDirection(_forward);
    const arrowMesh = createArrowMesh();
    const spawnPos = this.camera.position.clone().addScaledVector(_forward, 0.72);
    spawnPos.y -= 0.08;
    arrowMesh.position.copy(spawnPos);
    arrowMesh.lookAt(spawnPos.x - _forward.x, spawnPos.y - _forward.y, spawnPos.z - _forward.z);
    this.scene.add(arrowMesh);

    const vel = _forward.clone().multiplyScalar(35);
    vel.y += 1.4;
    this.arrows.push({
      mesh: arrowMesh,
      pos: spawnPos,
      vel,
      life: 10,
      stuck: false,
    });
    this.pushHud();
  }

  private damageWolf(w: WolfEntity, dmg: number, fromTorch: boolean, isArrow: boolean) {
    w.hp -= dmg;
    w.hitFlash = 1.0;
    w.state = fromTorch ? 'flee' : 'chase';
    if (isArrow) this.audio.playArrowHit();
    else this.audio.playChop(false);
    this.spawnBurst(w.group.position.x, w.group.position.y + 0.85, w.group.position.z, 12, 'spark');
    if (w.hp <= 0) {
      w.state = 'dead';
      w.group.visible = false;
      this.wolvesDefeated++;
      this.inventory.rawMeat += 2;
      this.inventory.pelt += 1;
      this.showToast("Bo'ri yengildi! +2 Xom go'sht, +1 Teri.");
    }
    this.pushHud();
  }

  private damageBear(b: BearEntity, dmg: number, isArrow: boolean) {
    b.hp -= dmg;
    b.hitFlash = 1.0;
    if (b.state !== 'chase' && b.roarCooldown <= 0) {
      this.audio.playBearRoar();
      b.roarCooldown = 7;
    }
    b.state = 'chase';
    if (isArrow) this.audio.playArrowHit();
    else this.audio.playChop(false);
    this.spawnBurst(b.group.position.x, b.group.position.y + 1.25, b.group.position.z, 16, 'spark');
    if (b.hp <= 0) {
      b.state = 'dead';
      b.respawnTimer = 55;
      b.group.visible = false;
      this.bearsDefeated++;
      this.inventory.rawMeat += 3;
      this.inventory.pelt += 2;
      this.showToast("Ayiq ovlandi! +3 Xom go'sht, +2 Teri.");
    }
    this.pushHud();
  }

  private damageDeer(d: DeerEntity, dmg: number, isArrow: boolean) {
    d.hp -= dmg;
    d.hitFlash = 1.0;
    d.state = 'flee';
    if (isArrow) this.audio.playArrowHit();
    else this.audio.playChop(false);
    this.spawnBurst(d.group.position.x, d.group.position.y + 1.1, d.group.position.z, 12, 'spark');
    if (d.hp <= 0) {
      d.state = 'dead';
      d.respawnTimer = 42;
      d.group.visible = false;
      this.deerHunted++;
      this.inventory.rawMeat += 2;
      this.inventory.pelt += 1;
      this.showToast("Kiyik ovlandi! +2 Xom go'sht, +1 Teri.");
    }
    this.pushHud();
  }

  private performPrimaryAction() {
    if (this.swingCooldown > 0) return;

    if (this.activeTool === 'bow') {
      this.shootArrow();
      return;
    }

    this.swingCooldown = 0.44;
    this.viewModel.triggerSwing();
    this.mp.sendSwing();

    this.camera.getWorldDirection(_forward);

    // 1. Check wildlife melee hit (wolf, bear, deer)
    let hitWolf: WolfEntity | null = null;
    let bestWolfDist = 3.8;
    for (const w of this.wolves) {
      if (w.state === 'dead') continue;
      _v1.subVectors(w.group.position, this.playerPos);
      _v1.y += 0.65;
      const dist = _v1.length();
      if (dist < bestWolfDist && _v1.normalize().dot(_forward) > 0.65) {
        bestWolfDist = dist;
        hitWolf = w;
      }
    }
    if (hitWolf) {
      const dmg = this.activeTool === 'axe' ? 26 : 16;
      this.damageWolf(hitWolf, dmg, this.activeTool === 'torch', false);
      return;
    }

    let hitBear: BearEntity | null = null;
    let bestBearDist = 4.2;
    for (const b of this.bears) {
      if (b.state === 'dead') continue;
      _v1.subVectors(b.group.position, this.playerPos);
      _v1.y += 1.05;
      const dist = _v1.length();
      if (dist < bestBearDist && _v1.normalize().dot(_forward) > 0.6) {
        bestBearDist = dist;
        hitBear = b;
      }
    }
    if (hitBear) {
      const dmg = this.activeTool === 'axe' ? 30 : 14;
      this.damageBear(hitBear, dmg, false);
      return;
    }

    let hitDeer: DeerEntity | null = null;
    let bestDeerDist = 4.0;
    for (const d of this.deer) {
      if (d.state === 'dead') continue;
      _v1.subVectors(d.group.position, this.playerPos);
      _v1.y += 0.95;
      const dist = _v1.length();
      if (dist < bestDeerDist && _v1.normalize().dot(_forward) > 0.62) {
        bestDeerDist = dist;
        hitDeer = d;
      }
    }
    if (hitDeer) {
      const dmg = this.activeTool === 'axe' ? 28 : 16;
      this.damageDeer(hitDeer, dmg, false);
      return;
    }

    // 2. Check choppable tree hit
    let hitTree: ChoppableTree | null = null;
    let bestTreeDist = 4.2;
    for (const t of this.choppableTrees) {
      if (t.fallen || t.falling) continue;
      const dx = t.x - this.playerPos.x;
      const dz = t.z - this.playerPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < bestTreeDist) {
        const dot = (dx * _forward.x + dz * _forward.z) / Math.max(dist, 0.01);
        if (dot > 0.68) {
          bestTreeDist = dist;
          hitTree = t;
        }
      }
    }
    if (hitTree) {
      if (this.activeTool !== 'axe') {
        this.showToast('Daraxt kesish uchun Bolta [1] ni tanlang.');
        return;
      }
      hitTree.hp -= 1;
      hitTree.shake = 0.25;
      this.audio.playChop(false);
      this.spawnBurst(
        hitTree.x - _forward.x * 0.45,
        this.playerPos.y - 0.1,
        hitTree.z - _forward.z * 0.45,
        14,
        'chip',
      );
      if (hitTree.hp <= 0) {
        hitTree.falling = true;
        hitTree.fallDirX = _forward.x;
        hitTree.fallDirZ = _forward.z;
        this.treesChopped++;
        this.audio.playTreeFall();
        // Remove collider
        const ci = this.colliders.findIndex((c) => Math.hypot(c.x - hitTree!.x, c.z - hitTree!.z) < 0.8);
        if (ci !== -1) this.colliders.splice(ci, 1);
        this.mp.sendTreeChopped(hitTree.id, hitTree.fallDirX, hitTree.fallDirZ);
      }
      this.pushHud();
      return;
    }

    // Subtle swing air sound
    this.audio.playFootstep('grass');
  }

  private updateSunAndAtmosphere(dt: number) {
    if (!this.graphics.timePaused && this.phase === 'playing') {
      this.timeOfDay += dt / this.dayLengthSec;
      if (this.timeOfDay >= 1) {
        this.timeOfDay -= 1;
        this.day++;
        if (this.day > this.bestDays) {
          this.bestDays = this.day;
          try {
            localStorage.setItem(BEST_DAYS_KEY, String(this.bestDays));
          } catch {
            // ignore
          }
        }
        this.showToast(`Kun ${this.day} boshlandi! Omon qoldingiz.`);
      }
    }

    const angle = (this.timeOfDay - 0.25) * Math.PI * 2;
    const sunElev = Math.sin(angle);
    const sunX = Math.cos(angle) * 65;
    const sunY = sunElev * 65;
    const sunZ = 32;

    const nightFactor = clamp((-sunElev + 0.08) / 0.38, 0, 1);
    const sunsetFactor = clamp(1 - Math.abs(sunElev - 0.12) * 3.4, 0, 1);

    // Update sun/moon light position relative to player for razor-sharp shadows
    const dir = _v1.set(sunX, sunY, sunZ).normalize();
    if (sunElev > -0.05) {
      this.sunLight.position.copy(this.playerPos).addScaledVector(dir, 64);
      this.sunLight.target.position.copy(this.playerPos);
      _sunColor.set('#fff3d9').lerp(_color.set('#ff8f42'), sunsetFactor * 0.85);
      this.sunLight.color.copy(_sunColor);
      this.sunLight.intensity = THREE.MathUtils.lerp(2.65, 0.3, nightFactor);
    } else {
      // Moonlight from opposite sky arc
      this.sunLight.position.copy(this.playerPos).addScaledVector(dir, -64);
      this.sunLight.target.position.copy(this.playerPos);
      this.sunLight.color.set('#7fa4dc');
      this.sunLight.intensity = 0.62 * nightFactor;
    }

    // Hemisphere sky/ground balance
    _skyZenith.set('#8dbbe0').lerp(_color.set('#1f3254'), nightFactor);
    this.hemiLight.color.copy(_skyZenith);
    this.hemiLight.groundColor.set('#444b33').lerp(_color.set('#151d1a'), nightFactor);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.86, 0.34, nightFactor);

    // Horizon-matched atmospheric fog
    _horizonColor.set('#9cb7c8').lerp(_color.set('#d98456'), sunsetFactor * 0.7);
    _horizonColor.lerp(_color.set('#101926'), nightFactor);
    this.fog.color.copy(_horizonColor);
    this.fog.density = (0.004 + sunsetFactor * 0.0014 + nightFactor * 0.0028) * this.graphics.fogDensity;

    // Sky Dome uniforms
    const skyMat = this.skyDome.material as THREE.ShaderMaterial;
    skyMat.uniforms.uSunDir.value.copy(dir);
    skyMat.uniforms.uTime.value = this.elapsed;
    skyMat.uniforms.uScattering.value = this.graphics.scatteringEnabled ? 1.0 : 0.15;
    skyMat.uniforms.uNightFactor.value = nightFactor;
    this.skyDome.position.copy(this.camera.position);

    // Save sun direction & night factor for volumetric light shafts
    this.lastSunDir.copy(dir);
    this.lastNightFactor = nightFactor;

    // Sync water shader atmosphere & Gerstner wave height
    const wMat = this.waterMesh.material as THREE.ShaderMaterial;
    wMat.uniforms.uTime.value = this.elapsed;
    wMat.uniforms.uWaveAmp.value = this.graphics.gerstnerAmp;
    wMat.uniforms.uSunDir.value.copy(dir);
    wMat.uniforms.uSunColor.value.copy(this.sunLight.color);
    wMat.uniforms.uSkyColor.value.copy(_horizonColor);
    wMat.uniforms.uFogColor.value.copy(_horizonColor);
    wMat.uniforms.uFogDensity.value = this.fog.density;

    // Ambient particles transition: warm daylight pollen -> glowing night fireflies
    this.ambientMat.color.set(nightFactor > 0.45 ? '#c6ff6a' : '#fff4cc');
    this.ambientMat.opacity = nightFactor > 0.45 ? 0.85 : 0.42;
    this.ambientMat.size = nightFactor > 0.45 ? 0.28 : 0.18;

    this.audio.setAmbience(nightFactor > 0.55, this.nearFire);
  }

  private updatePlayer(dt: number) {
    if (this.phase === 'title') {
      // Serene cinematic orbit sweeping across the camp clearing, lake & pine mountains
      const a = this.elapsed * 0.095;
      const r = 18.5;
      const cx = CAMP_CENTER.x + Math.sin(a) * r + 4;
      const cz = CAMP_CENTER.y + Math.cos(a) * r - 2;
      const cy = groundHeightAt(cx, cz) + 5.8 + Math.sin(this.elapsed * 0.25) * 1.1;
      this.camera.position.set(cx, cy, cz);
      this.camera.lookAt(CAMP_CENTER.x + 2, groundHeightAt(CAMP_CENTER.x, CAMP_CENTER.y) + 1.8, CAMP_CENTER.y - 4);
      return;
    }

    if (this.phase === 'intro') {
      this.introTimer += dt;
      const t = this.introTimer;
      const wx = CAMP_CENTER.x + 16;
      const wz = CAMP_CENTER.y - 12;

      if (t < 4.5) {
        // Stage 1: Turbulent plane cabin descent into the Tian-Shan valley
        this.introStage = 'plane';
        const p = t / 4.5;
        const alt = THREE.MathUtils.lerp(42, 4.2, p * p);
        const cx = wx - 54 * (1 - p) + Math.sin(t * 2.4) * 1.1;
        const cz = wz + 38 * (1 - p);
        const shake = 0.08 + p * 0.28;
        this.camera.position.set(
          cx + Math.sin(t * 27) * shake,
          groundHeightAt(cx, cz) + alt + Math.cos(t * 31) * shake,
          cz,
        );
        this.camera.lookAt(wx, groundHeightAt(wx, wz) + 2, wz);
        this.camera.rotation.z += Math.sin(t * 4.2) * (0.06 + p * 0.14);
        if (this.planeAlarmLight) {
          this.planeAlarmLight.intensity = Math.sin(t * 14) > 0 ? 18 : 2;
        }
        this.introFadeBlack = p > 0.88 ? (p - 0.88) / 0.12 : 0;
        this.introBlink = 0;
        this.introCaption =
          t < 1.8
            ? "Tyan-Shan tog'lari ustida parvoz..."
            : 'Favqulodda holat! Samolyot qulamoqda!';
      } else if (t < 5.7) {
        // Stage 2: Impact blackout
        if (!this.introImpactPlayed) {
          this.introImpactPlayed = true;
          this.audio.playCrashImpact();
        }
        this.introStage = 'impact';
        this.introFadeBlack = 1;
        this.introBlink = 0;
        this.introCaption = '...';
        if (this.planeCabinGroup) this.planeCabinGroup.visible = false;
        if (this.planeAlarmLight) this.planeAlarmLight.intensity = 0;
      } else if (t < 9.4) {
        // Stage 3: Waking up blinking from the forest floor toward pines & wreckage
        this.introStage = 'wake';
        const w = (t - 5.7) / 3.7;
        const px = CAMP_CENTER.x - 1.5;
        const pz = CAMP_CENTER.y + 6;
        const py = groundHeightAt(px, pz);
        const stand = THREE.MathUtils.smoothstep(w, 0.35, 1.0);
        this.camera.position.set(px, py + THREE.MathUtils.lerp(0.32, this.eyeHeight, stand), pz);
        const pitch = THREE.MathUtils.lerp(0.88, -0.06, stand);
        const yaw = THREE.MathUtils.lerp(Math.PI + 0.38, Math.PI, stand);
        _euler.set(pitch, yaw, Math.sin(w * Math.PI * 2) * 0.08 * (1 - stand), 'YXZ');
        this.camera.quaternion.setFromEuler(_euler);

        // Eyelid blink pulse
        const b1 = Math.sin(w * Math.PI * 3);
        this.introBlink = w < 0.72 ? Math.max(0, 1 - w * 1.1) * (0.45 + 0.55 * Math.abs(b1)) : 0;
        this.introFadeBlack = Math.max(0, 1 - w * 2.1);
        this.introCaption =
          w < 0.5
            ? "Ko'zlaringizni ochyapsiz... Samolyot quladi."
            : "Tirik qoldingiz. Tezda boshpana va gulxan kerak.";
      } else {
        this.finishIntro();
      }
      return;
    }

    if (this.phase !== 'playing') return;

    const isNight = this.timeOfDay < 0.2 || this.timeOfDay >= 0.86;
    const kbFwd = (this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0) - (this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0);
    const kbStrafe = (this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0) - (this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0);
    const movingFwd = clamp(kbFwd + this.touchMoveY, -1, 1);
    const movingStrafe = clamp(kbStrafe + this.touchMoveX, -1, 1);
    const sprinting =
      !this.crouching &&
      (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchSprinting) &&
      this.stamina > 8 &&
      (Math.abs(movingFwd) > 0.1 || Math.abs(movingStrafe) > 0.1);

    _forward.set(-Math.sin(this.playerYaw), 0, -Math.cos(this.playerYaw));
    _right.set(Math.cos(this.playerYaw), 0, -Math.sin(this.playerYaw));
    _v2.set(0, 0, 0).addScaledVector(_forward, movingFwd).addScaledVector(_right, movingStrafe);
    const isMoving = _v2.lengthSq() > 0.001;
    if (isMoving) _v2.normalize();

    const baseSpeed = this.crouching ? 2.6 : sprinting ? 8.4 : 4.9;
    this.playerVel.x = THREE.MathUtils.damp(this.playerVel.x, _v2.x * baseSpeed, 12, dt);
    this.playerVel.z = THREE.MathUtils.damp(this.playerVel.z, _v2.z * baseSpeed, 12, dt);

    // Jump & gravity
    if (this.keys.has('Space') && this.grounded && this.stamina > 12) {
      this.playerVel.y = 6.2;
      this.grounded = false;
      this.stamina = Math.max(0, this.stamina - 10);
    }
    this.playerVel.y -= 16.5 * dt;

    let nx = this.playerPos.x + this.playerVel.x * dt;
    let nz = this.playerPos.z + this.playerVel.z * dt;

    // Keep inside natural valley perimeter
    const rFromOrigin = Math.hypot(nx, nz);
    if (rFromOrigin > PLAYABLE_RADIUS - 14) {
      const pull = (PLAYABLE_RADIUS - 14) / rFromOrigin;
      nx *= pull;
      nz *= pull;
    }

    // Simple smooth collision resolution against trunks & boulders
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i];
      const dx = nx - c.x;
      const dz = nz - c.z;
      const minD = c.r + 0.45;
      const dSq = dx * dx + dz * dz;
      if (dSq < minD * minD && dSq > 0.0001) {
        const d = Math.sqrt(dSq);
        const push = (minD - d) / d;
        nx += dx * push;
        nz += dz * push;
      }
    }

    const groundY = Math.max(groundHeightAt(nx, nz), WATER_LEVEL - 0.55);
    this.playerPos.x = nx;
    this.playerPos.z = nz;
    this.playerPos.y += this.playerVel.y * dt;

    if (this.playerPos.y <= groundY) {
      this.playerPos.y = groundY;
      this.playerVel.y = 0;
      this.grounded = true;
    }

    // Stamina & survival vitals
    if (sprinting) {
      this.stamina = Math.max(0, this.stamina - 18 * dt);
    } else {
      this.stamina = Math.min(100, this.stamina + (isMoving ? 9 : 16) * dt);
    }

    this.hunger = Math.max(0, this.hunger - dt * 0.48);
    this.thirst = Math.max(0, this.thirst - dt * 0.62);

    // Check warmth from nearby lit campfires or torch
    this.nearFire = this.campfires.some(
      (f) => f.fuel > 0 && Math.hypot(f.x - this.playerPos.x, f.z - this.playerPos.z) < 7.5,
    );
    const hasTorch = this.activeTool === 'torch';
    const peltInsulation = Math.max(0.45, 1 - this.inventory.pelt * 0.12);
    if (this.nearFire) {
      this.warmth = Math.min(100, this.warmth + 16 * dt);
    } else if (hasTorch) {
      this.warmth = Math.min(100, this.warmth + 3 * dt);
    } else {
      this.warmth = Math.max(0, this.warmth - (isNight ? 2.1 : 0.4) * peltInsulation * dt);
    }

    if (this.hunger <= 0 || this.thirst <= 0 || this.warmth <= 0) {
      this.health = Math.max(0, this.health - 2.4 * dt);
    } else if (this.hunger > 75 && this.thirst > 75 && this.warmth > 50 && this.health < 100) {
      this.health = Math.min(100, this.health + 1.2 * dt);
    }

    if (this.health <= 0) {
      this.phase = 'dead';
      this.viewModel.root.visible = false;
      document.exitPointerLock?.();
      this.pushHud();
      return;
    }

    // Footstep sound cadence
    const horizSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
    if (this.grounded && horizSpeed > 1.2) {
      this.footstepTimer -= dt * (sprinting ? 1.5 : 1.0);
      if (this.footstepTimer <= 0) {
        this.footstepTimer = 0.44;
        const inWater = groundHeightAt(nx, nz) < WATER_LEVEL + 0.1;
        this.audio.playFootstep(inWater ? 'water' : 'grass');
      }
    }

    // Subtle sprint FOV kick & head bob
    const targetFov = sprinting ? 74 : 68;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 7, dt);
      this.camera.updateProjectionMatrix();
    }

    const targetEye = this.crouching ? 1.12 : 1.72;
    this.eyeHeight = THREE.MathUtils.damp(this.eyeHeight, targetEye, 10, dt);
    const headBob =
      this.grounded && horizSpeed > 0.5
        ? Math.sin(this.elapsed * (sprinting ? 13 : this.crouching ? 6 : 8.5)) * (this.crouching ? 0.022 : 0.045)
        : 0;
    this.camera.position.set(this.playerPos.x, this.playerPos.y + this.eyeHeight + headBob, this.playerPos.z);
    _euler.set(this.playerPitch, this.playerYaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(_euler);

    // Skeletal viewmodel update
    this.viewModel.update(dt, horizSpeed, sprinting, this.elapsed);

    // Build placement ghost update
    if (this.ghostGroup && this.ghostKind) {
      this.camera.getWorldDirection(_forward);
      _forward.y = 0;
      _forward.normalize();
      const gx = this.playerPos.x + _forward.x * 4.2;
      const gz = this.playerPos.z + _forward.z * 4.2;
      const gy = groundHeightAt(gx, gz);
      this.ghostPos.set(gx, gy, gz);
      this.ghostGroup.position.set(gx, gy, gz);
      this.ghostGroup.rotation.y = this.playerYaw + (this.ghostKind === 'shelter' ? Math.PI : 0);
      const recipe = BUILD_RECIPES.find((r) => r.id === this.ghostKind)!;
      this.ghostValid = gy > WATER_LEVEL + 0.25 && canAfford(this.inventory, recipe.cost);
      this.ghostGroup.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) {
          ((o as THREE.Mesh).material as THREE.MeshBasicMaterial).color.set(
            this.ghostValid ? '#4de38f' : '#e05252',
          );
        }
      });
    }

    // Sync local player pose to multiplayer room (~13Hz throttled in client)
    this.mp.sendMove({
      x: this.playerPos.x,
      y: this.playerPos.y,
      z: this.playerPos.z,
      yaw: this.playerYaw,
      pitch: this.playerPitch,
      tool: this.activeTool,
      speed: horizSpeed,
      health: Math.round(this.health),
    });

    this.updateInteractPrompt();
  }

  private updateInteractPrompt() {
    this.currentPrompt = null;
    this.interactAction = null;

    if (this.buildMode) {
      this.currentPrompt = {
        key: 'LMB',
        label: 'Joylashtirish',
        detail: 'RMB bekor qilish',
      };
      return;
    }

    // 1. Nearby collectible pickup
    let bestC: Collectible | null = null;
    let bestD = 3.2;
    for (const c of this.collectibles) {
      if (c.picked) continue;
      const d = Math.hypot(c.x - this.playerPos.x, c.z - this.playerPos.z);
      if (d < bestD) {
        bestD = d;
        bestC = c;
      }
    }
    if (bestC) {
      const names: Record<Collectible['kind'], string> = {
        wood: "Yog'och olish",
        stone: 'Tosh olish',
        stick: 'Shox-shabba olish',
        berry: 'Meva terish',
        rawMeat: "Go'sht olish",
      };
      this.currentPrompt = { key: 'E', label: names[bestC.kind] };
      const target = bestC;
      this.interactAction = () => {
        target.picked = true;
        target.mesh.visible = false;
        target.regrowTimer = target.kind === 'berry' ? 45 : 0;
        this.inventory[target.kind]++;
        this.audio.playGather();
        this.pushHud();
      };
      return;
    }

    // 2. Cook meat or refuel campfire
    for (const f of this.campfires) {
      if (Math.hypot(f.x - this.playerPos.x, f.z - this.playerPos.z) < 3.4) {
        if (this.inventory.rawMeat > 0 && f.fuel > 0) {
          this.currentPrompt = { key: 'E', label: "Go'sht qovurish" };
          this.interactAction = () => {
            this.inventory.rawMeat--;
            this.inventory.cookedMeat++;
            this.audio.playGather();
            this.showToast("Go'sht qovurildi! [4] tugmasi bilan yeng.");
          };
          return;
        }
        if (this.inventory.wood > 0 && f.fuel < 150) {
          this.currentPrompt = { key: 'E', label: "Gulxanga o'tin tashlash" };
          this.interactAction = () => {
            this.inventory.wood--;
            f.fuel = Math.min(260, f.fuel + 95);
            this.audio.playGather();
            this.showToast("Gulxan kuchaydi.");
          };
          return;
        }
      }
    }

    // 3. Sleep at built shelter
    for (const s of this.structures) {
      if (s.kind === 'shelter' && Math.hypot(s.x - this.playerPos.x, s.z - this.playerPos.z) < 3.6) {
        this.currentPrompt = { key: 'E', label: 'Tonggacha uxlash' };
        this.interactAction = () => {
          this.day++;
          if (this.day > this.bestDays) {
            this.bestDays = this.day;
            try {
              localStorage.setItem(BEST_DAYS_KEY, String(this.bestDays));
            } catch {
              // ignore
            }
          }
          this.timeOfDay = 0.28;
          this.health = Math.min(100, this.health + 35);
          this.stamina = 100;
          this.warmth = 95;
          this.audio.playBuild();
          this.showToast(`Kun ${this.day} tongi otdi. Sog'liq tiklandi!`);
        };
        return;
      }
    }

    // 4. Drink clean water at mountain lake shore
    const lakeDist = Math.hypot(this.playerPos.x - LAKE_CENTER.x, this.playerPos.z - LAKE_CENTER.y);
    if (lakeDist < LAKE_RADIUS + 4.2 && groundHeightAt(this.playerPos.x, this.playerPos.z) < WATER_LEVEL + 1.0) {
      this.currentPrompt = { key: 'E', label: "Ko'ldan suv ichish" };
      this.interactAction = () => {
        this.thirst = Math.min(100, this.thirst + 34);
        this.audio.playDrink();
        this.showToast("Musaffo tog' suvi ichildi (+34 Tashnalik)");
      };
      return;
    }

    // 5. Contextual chop hint when looking near a tree
    for (const t of this.choppableTrees) {
      if (t.fallen || t.falling) continue;
      if (Math.hypot(t.x - this.playerPos.x, t.z - this.playerPos.z) < 3.9) {
        this.currentPrompt = { key: 'LMB', label: 'Daraxt kesish' };
        return;
      }
    }
  }

  private updateWorldEntities(dt: number) {
    // Regrow berries
    for (const c of this.collectibles) {
      if (c.picked && c.regrowTimer > 0) {
        c.regrowTimer -= dt;
        if (c.regrowTimer <= 0) {
          c.picked = false;
          c.mesh.visible = true;
        }
      }
    }

    // Falling & shaking trees
    for (const t of this.choppableTrees) {
      if (t.shake > 0) {
        t.shake = Math.max(0, t.shake - dt * 2.2);
        t.group.rotation.z = Math.sin(this.elapsed * 55) * 0.045 * t.shake;
      } else if (!t.falling) {
        t.group.rotation.z = 0;
      }
      if (t.falling && !t.fallen) {
        t.fallAngle += dt * 1.45;
        const axis = _v1.set(-t.fallDirZ, 0, t.fallDirX).normalize();
        _tmpQuat.setFromAxisAngle(axis, Math.min(t.fallAngle, Math.PI * 0.48));
        t.group.quaternion.copy(_tmpQuat);
        if (t.fallAngle >= Math.PI * 0.48) {
          t.fallen = true;
          t.group.visible = false;
          this.spawnBurst(t.x + t.fallDirX * 3.5, t.y + 0.4, t.z + t.fallDirZ * 3.5, 22, 'chip');
          // Drop 3 collectible wood logs
          for (let i = 0; i < 3; i++) {
            this.spawnWoodLog(
              t.x + t.fallDirX * (1.8 + i * 1.7) + (Math.random() - 0.5) * 0.7,
              t.z + t.fallDirZ * (1.8 + i * 1.7) + (Math.random() - 0.5) * 0.7,
            );
          }
          this.showToast("Daraxt yiqildi! +3 Yog'och tayyor.");
        }
      }
    }

    // Smoothly interpolate & animate multiplayer remote survivor avatars
    this.remoteAvatars.forEach((av) => {
      av.group.position.x = THREE.MathUtils.damp(av.group.position.x, av.targetPos.x, 10, dt);
      av.group.position.y = THREE.MathUtils.damp(av.group.position.y, av.targetPos.y, 10, dt);
      av.group.position.z = THREE.MathUtils.damp(av.group.position.z, av.targetPos.z, 10, dt);

      // Shortest-angle yaw damping
      let dyaw = ((av.targetYaw - av.group.rotation.y + Math.PI) % (Math.PI * 2)) - Math.PI;
      if (dyaw < -Math.PI) dyaw += Math.PI * 2;
      av.group.rotation.y += dyaw * Math.min(1, dt * 10);

      const moveAmt = clamp(av.speed / 5, 0, 1);
      av.walkPhase += dt * (2.5 + av.speed * 1.9);
      const limb = Math.sin(av.walkPhase) * 0.6 * moveAmt;
      av.legL.rotation.x = limb;
      av.legR.rotation.x = -limb;
      av.armL.rotation.x = -limb * 0.85;

      if (av.swingTimer > 0) {
        av.swingTimer = Math.max(0, av.swingTimer - dt);
        const s = Math.sin((1 - av.swingTimer / 0.36) * Math.PI);
        av.armR.rotation.x = -1.35 * s;
      } else {
        av.armR.rotation.x = limb * 0.7;
      }
    });

    // Campfire flicker & fuel decay
    for (const f of this.campfires) {
      if (this.phase === 'playing' && f.fuel > 0) f.fuel = Math.max(0, f.fuel - dt * 0.45);
      const alive = f.fuel > 0;
      f.flameMesh.visible = alive;
      if (alive) {
        const flick = 0.85 + Math.sin(this.elapsed * 16 + f.id) * 0.12 + Math.sin(this.elapsed * 29) * 0.06;
        f.light.intensity = 18 * flick;
        f.flameMesh.scale.set(flick, flick * 1.12, flick);
      } else {
        f.light.intensity = 0;
      }
    }

    // Mountain Wolf AI & skeletal animations
    const isNight = this.timeOfDay < 0.2 || this.timeOfDay >= 0.86;
    if (isNight && this.phase === 'playing') {
      this.howlTimer -= dt;
      if (this.howlTimer <= 0) {
        this.howlTimer = 26 + Math.random() * 20;
        this.audio.playWolfHowl();
      }
    }

    this.wolfWarning = false;
    for (const w of this.wolves) {
      if (w.state === 'dead') continue;
      if (w.attackCooldown > 0) w.attackCooldown -= dt;

      const dxP = this.playerPos.x - w.group.position.x;
      const dzP = this.playerPos.z - w.group.position.z;
      const distPlayer = Math.hypot(dxP, dzP);

      // Campfires repel wolves
      const nearLitFire = this.campfires.some(
        (f) => f.fuel > 0 && Math.hypot(f.x - w.group.position.x, f.z - w.group.position.z) < 7.2,
      );
      const detectRange = isNight ? 28 : 13;

      if (this.phase === 'playing' && distPlayer < detectRange) {
        if (nearLitFire || (this.activeTool === 'torch' && distPlayer < 6.5)) {
          w.state = 'flee';
        } else {
          w.state = 'chase';
          if (distPlayer < 16) this.wolfWarning = true;
        }
      } else if (w.state !== 'flee' || distPlayer > 24) {
        w.state = 'patrol';
      }

      let targetX = w.group.position.x;
      let targetZ = w.group.position.z;

      if (w.state === 'patrol') {
        w.patrolAngle += dt * 0.22;
        const radius = isNight ? 24 : 36;
        targetX = CAMP_CENTER.x + Math.cos(w.patrolAngle + w.id * 1.6) * radius;
        targetZ = CAMP_CENTER.y + Math.sin(w.patrolAngle + w.id * 1.6) * radius;
        w.speed = 2.1;
      } else if (w.state === 'chase') {
        targetX = this.playerPos.x;
        targetZ = this.playerPos.z;
        w.speed = isNight ? 5.6 : 4.5;
      } else if (w.state === 'flee') {
        targetX = w.group.position.x - dxP;
        targetZ = w.group.position.z - dzP;
        w.speed = 5.9;
      }

      const tx = targetX - w.group.position.x;
      const tz = targetZ - w.group.position.z;
      const tLen = Math.hypot(tx, tz);
      if (tLen > 0.2) {
        const vx = (tx / tLen) * w.speed;
        const vz = (tz / tLen) * w.speed;
        w.group.position.x += vx * dt;
        w.group.position.z += vz * dt;
        w.group.position.y = groundHeightAt(w.group.position.x, w.group.position.z);
        const targetYaw = Math.atan2(vx, vz);
        w.group.rotation.y = targetYaw;
      }

      // Wolf lunge damage
      if (this.phase === 'playing' && w.state === 'chase' && distPlayer < 2.1 && w.attackCooldown <= 0) {
        w.attackCooldown = 1.65;
        this.health = Math.max(0, this.health - 12);
        this.hurtFlash = 1.0;
        this.audio.playHurt();
        this.showToast("Bo'ri hujum qildi! (-12 Sog'liq)");
      }

      updateWolfAnimation(w, dt, isNight, this.elapsed);
    }

    // Ballistic Arrow Physics & Wildlife Hit Detection
    for (let i = this.arrows.length - 1; i >= 0; i--) {
      const a = this.arrows[i];
      a.life -= dt;
      if (a.life <= 0) {
        this.scene.remove(a.mesh);
        a.mesh.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            (obj as THREE.Mesh).geometry.dispose();
            const m = (obj as THREE.Mesh).material;
            if (Array.isArray(m)) m.forEach((x) => x.dispose());
            else m.dispose();
          }
        });
        this.arrows.splice(i, 1);
        continue;
      }
      if (a.stuck) continue;

      a.vel.y -= 9.8 * dt;
      a.pos.addScaledVector(a.vel, dt);
      a.mesh.position.copy(a.pos);
      if (a.vel.lengthSq() > 0.1) {
        a.mesh.lookAt(a.pos.x - a.vel.x, a.pos.y - a.vel.y, a.pos.z - a.vel.z);
      }

      let hit = false;
      // Check wolves
      for (const w of this.wolves) {
        if (w.state === 'dead') continue;
        const d = Math.hypot(a.pos.x - w.group.position.x, a.pos.z - w.group.position.z);
        if (d < 1.1 && a.pos.y > w.group.position.y && a.pos.y < w.group.position.y + 1.55) {
          this.damageWolf(w, 42, false, true);
          hit = true;
          break;
        }
      }
      // Check bears
      if (!hit) {
        for (const b of this.bears) {
          if (b.state === 'dead') continue;
          const d = Math.hypot(a.pos.x - b.group.position.x, a.pos.z - b.group.position.z);
          if (d < 1.45 && a.pos.y > b.group.position.y && a.pos.y < b.group.position.y + 2.2) {
            this.damageBear(b, 48, true);
            hit = true;
            break;
          }
        }
      }
      // Check deer
      if (!hit) {
        for (const dr of this.deer) {
          if (dr.state === 'dead') continue;
          const d = Math.hypot(a.pos.x - dr.group.position.x, a.pos.z - dr.group.position.z);
          if (d < 1.05 && a.pos.y > dr.group.position.y && a.pos.y < dr.group.position.y + 1.9) {
            this.damageDeer(dr, 46, true);
            hit = true;
            break;
          }
        }
      }

      if (hit) {
        a.life = 0;
        continue;
      }

      // Ground impact
      const gy = groundHeightAt(a.pos.x, a.pos.z);
      if (a.pos.y <= gy + 0.08) {
        a.pos.y = gy + 0.06;
        a.mesh.position.copy(a.pos);
        a.stuck = true;
        a.life = Math.min(a.life, 8);
      }
    }

    // Brown Bear AI ("Qo'ng'ir Ayiq")
    this.bearWarning = false;
    for (const b of this.bears) {
      if (b.state === 'dead') {
        b.respawnTimer -= dt;
        if (b.respawnTimer <= 0) {
          b.hp = b.maxHp;
          b.state = 'patrol';
          b.group.position.set(b.homeX, groundHeightAt(b.homeX, b.homeZ), b.homeZ);
          b.group.visible = true;
        }
        continue;
      }
      if (b.attackCooldown > 0) b.attackCooldown -= dt;
      if (b.roarCooldown > 0) b.roarCooldown -= dt;

      const dxP = this.playerPos.x - b.group.position.x;
      const dzP = this.playerPos.z - b.group.position.z;
      const distP = Math.hypot(dxP, dzP);
      const detectR = this.crouching ? 10 : 15;
      const nearLitFire = this.campfires.some(
        (f) => f.fuel > 0 && Math.hypot(f.x - b.group.position.x, f.z - b.group.position.z) < 6.2,
      );

      if (this.phase === 'playing' && distP < detectR) {
        if (nearLitFire && b.hp === b.maxHp) {
          b.state = 'flee';
        } else {
          if (b.state === 'patrol' && b.roarCooldown <= 0) {
            this.audio.playBearRoar();
            b.roarCooldown = 10;
            b.state = 'warn';
          } else {
            b.state = 'chase';
          }
          if (distP < 18) this.bearWarning = true;
        }
      } else if (distP > 26 || b.state === 'warn') {
        b.state = 'patrol';
      }

      let tx = b.group.position.x;
      let tz = b.group.position.z;
      if (b.state === 'patrol') {
        b.patrolAngle += dt * 0.16;
        tx = b.homeX + Math.cos(b.patrolAngle) * 10;
        tz = b.homeZ + Math.sin(b.patrolAngle) * 10;
        b.speed = 1.6;
      } else if (b.state === 'chase') {
        tx = this.playerPos.x;
        tz = this.playerPos.z;
        b.speed = 4.4;
      } else if (b.state === 'flee') {
        tx = b.group.position.x - dxP;
        tz = b.group.position.z - dzP;
        b.speed = 4.8;
      } else {
        b.speed = 0.2;
      }

      if (b.state !== 'warn') {
        const vx = tx - b.group.position.x;
        const vz = tz - b.group.position.z;
        const len = Math.hypot(vx, vz);
        if (len > 0.2) {
          const sx = (vx / len) * b.speed;
          const sz = (vz / len) * b.speed;
          b.group.position.x += sx * dt;
          b.group.position.z += sz * dt;
          b.group.position.y = groundHeightAt(b.group.position.x, b.group.position.z);
          b.group.rotation.y = Math.atan2(sx, sz);
        }
      } else {
        b.group.rotation.y = Math.atan2(dxP, dzP);
      }

      if (this.phase === 'playing' && b.state === 'chase' && distP < 2.6 && b.attackCooldown <= 0) {
        b.attackCooldown = 1.9;
        this.health = Math.max(0, this.health - 24);
        this.hurtFlash = 1.0;
        this.audio.playHurt();
        this.showToast("Ayiq hujum qildi! (-24 Sog'liq)");
      }

      updateBearAnimation(b, dt, this.elapsed);
    }

    // Skittish Mountain Deer AI ("Tog' Kiyigi")
    const playerSpeed = Math.hypot(this.playerVel.x, this.playerVel.z);
    for (const dr of this.deer) {
      if (dr.state === 'dead') {
        dr.respawnTimer -= dt;
        if (dr.respawnTimer <= 0) {
          dr.hp = dr.maxHp;
          dr.state = 'graze';
          dr.group.position.set(dr.homeX, groundHeightAt(dr.homeX, dr.homeZ), dr.homeZ);
          dr.group.visible = true;
        }
        continue;
      }

      const dxP = this.playerPos.x - dr.group.position.x;
      const dzP = this.playerPos.z - dr.group.position.z;
      const distP = Math.hypot(dxP, dzP);
      const fleeR = this.crouching ? 6.5 : playerSpeed > 6 ? 18 : 11.5;

      if (this.phase === 'playing' && distP < fleeR) {
        dr.state = 'flee';
      } else if (dr.state === 'flee' && distP > 28) {
        dr.state = 'graze';
        dr.grazeTimer = 4 + Math.random() * 4;
      } else if (dr.state !== 'flee') {
        dr.grazeTimer -= dt;
        if (dr.grazeTimer <= 0) {
          dr.state = dr.state === 'graze' ? 'patrol' : 'graze';
          dr.grazeTimer = dr.state === 'graze' ? 4 + Math.random() * 4 : 5 + Math.random() * 4;
          dr.patrolAngle += 1.2 + Math.random() * 2;
        }
      }

      if (dr.state === 'flee') {
        const fx = -dxP;
        const fz = -dzP;
        const len = Math.max(0.01, Math.hypot(fx, fz));
        let nx = dr.group.position.x + (fx / len) * 7.6 * dt;
        let nz = dr.group.position.z + (fz / len) * 7.6 * dt;
        const r = Math.hypot(nx, nz);
        if (r > PLAYABLE_RADIUS - 18) {
          nx *= (PLAYABLE_RADIUS - 18) / r;
          nz *= (PLAYABLE_RADIUS - 18) / r;
        }
        dr.group.position.x = nx;
        dr.group.position.z = nz;
        dr.group.position.y = groundHeightAt(nx, nz);
        dr.group.rotation.y = Math.atan2(fx, fz);
        dr.speed = 7.6;
      } else if (dr.state === 'patrol') {
        const tx = dr.homeX + Math.cos(dr.patrolAngle) * 9;
        const tz = dr.homeZ + Math.sin(dr.patrolAngle) * 9;
        const vx = tx - dr.group.position.x;
        const vz = tz - dr.group.position.z;
        const len = Math.hypot(vx, vz);
        if (len > 0.3) {
          dr.group.position.x += (vx / len) * 1.9 * dt;
          dr.group.position.z += (vz / len) * 1.9 * dt;
          dr.group.position.y = groundHeightAt(dr.group.position.x, dr.group.position.z);
          dr.group.rotation.y = Math.atan2(vx, vz);
          dr.speed = 1.9;
        }
      } else {
        dr.speed = 0;
      }

      updateDeerAnimation(dr, dt, this.elapsed);
    }

    if (this.hurtFlash > 0) this.hurtFlash = Math.max(0, this.hurtFlash - dt * 2.2);
  }

  private updateParticles(dt: number) {
    if (!this.graphics.particlesEnabled) return;

    // 1. Burst particles
    for (let i = this.burstParticles.length - 1; i >= 0; i--) {
      const p = this.burstParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.burstParticles.splice(i, 1);
        continue;
      }
      p.vy -= 9.8 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
    for (let i = 0; i < this.maxBurstParticles; i++) {
      if (i < this.burstParticles.length) {
        const p = this.burstParticles[i];
        this.burstPositions[i * 3] = p.x;
        this.burstPositions[i * 3 + 1] = p.y;
        this.burstPositions[i * 3 + 2] = p.z;
        if (p.kind === 'chip') {
          this.burstColors[i * 3] = 0.72;
          this.burstColors[i * 3 + 1] = 0.48;
          this.burstColors[i * 3 + 2] = 0.25;
        } else {
          this.burstColors[i * 3] = 1.0;
          this.burstColors[i * 3 + 1] = 0.76;
          this.burstColors[i * 3 + 2] = 0.3;
        }
      } else {
        this.burstPositions[i * 3 + 1] = -999;
      }
    }
    (this.burstPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.burstPoints.geometry.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    // 2. Campfire flames & embers
    const litFires = this.campfires.filter((f) => f.fuel > 0);
    const fireCount = this.fireSeeds.length;
    for (let i = 0; i < fireCount; i++) {
      if (litFires.length === 0) {
        this.firePositions[i * 3 + 1] = -999;
        continue;
      }
      const f = litFires[i % litFires.length];
      const seed = this.fireSeeds[i];
      const cycle = (this.elapsed * (0.75 + seed * 0.65) + seed * 7) % 1;
      const spread = cycle * 0.42;
      const angle = seed * Math.PI * 2 + this.elapsed * 1.4;
      this.firePositions[i * 3] = f.x + Math.cos(angle) * spread;
      this.firePositions[i * 3 + 1] = f.y + 0.18 + cycle * 2.15;
      this.firePositions[i * 3 + 2] = f.z + Math.sin(angle) * spread;
    }
    (this.firePoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    // 3. Curling smoke plumes
    const smokeCount = this.smokeSeeds.length;
    for (let i = 0; i < smokeCount; i++) {
      if (litFires.length === 0) {
        this.smokePositions[i * 3 + 1] = -999;
        continue;
      }
      const f = litFires[i % litFires.length];
      const seed = this.smokeSeeds[i];
      const cycle = (this.elapsed * 0.18 + seed) % 1;
      this.smokePositions[i * 3] = f.x + Math.sin(this.elapsed * 0.5 + seed * 10) * cycle * 2.1 + cycle * 1.6;
      this.smokePositions[i * 3 + 1] = f.y + 1.1 + cycle * 9.5;
      this.smokePositions[i * 3 + 2] = f.z + Math.cos(this.elapsed * 0.4 + seed * 8) * cycle * 1.4;
    }
    (this.smokePoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

    // 4. Floating pollen / fireflies
    const ambCount = this.ambientBaseY.length;
    for (let i = 0; i < ambCount; i++) {
      this.ambientPositions[i * 3 + 1] =
        this.ambientBaseY[i] + Math.sin(this.elapsed * 0.8 + i * 1.3) * 0.55;
      this.ambientPositions[i * 3] += Math.sin(this.elapsed * 0.35 + i) * 0.003;
    }
    (this.ambientPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  private pushHud() {
    const hasLitCampfire = this.campfires.length > 1 || this.campfires.some((f) => f.fuel > 130);
    const hasShelter = this.structures.some((s) => s.kind === 'shelter');
    let objective = "Yog'och (6) va shox (3) yig'ib boshpana quring [B]";
    if (!hasLitCampfire && this.day === 1 && !hasShelter) {
      objective = "Yog'och yig'ing va tungi xavfsizlik uchun boshpana quring [B]";
    } else if (hasShelter) {
      objective = "Omon qoling, go'sht qovuring va lager devorini mustahkamlang";
    }

    this.onHud({
      phase: this.phase,
      pointerLocked: this.pointerLocked,
      day: this.day,
      bestDays: this.bestDays,
      timeOfDay: this.timeOfDay,
      health: Math.round(this.health),
      hunger: Math.round(this.hunger),
      thirst: Math.round(this.thirst),
      stamina: Math.round(this.stamina),
      warmth: Math.round(this.warmth),
      activeTool: this.activeTool,
      buildMode: this.buildMode,
      inventory: { ...this.inventory },
      treesChopped: this.treesChopped,
      wolvesDefeated: this.wolvesDefeated,
      bearsDefeated: this.bearsDefeated,
      deerHunted: this.deerHunted,
      prompt: this.currentPrompt,
      toast: this.toast,
      hurtFlash: this.hurtFlash,
      objective,
      graphics: { ...this.graphics },
      wolfWarning: this.wolfWarning,
      bearWarning: this.bearWarning,
      crouching: this.crouching,
      nearFire: this.nearFire,
      isNight: this.timeOfDay < 0.2 || this.timeOfDay >= 0.86,
      isSoftwareGl: this.isSoftwareGl,
      intro: {
        stage: this.introStage,
        fadeBlack: this.introFadeBlack,
        caption: this.introCaption,
        blink: this.introBlink,
      },
      mp: {
        status: this.mpStatus,
        roomId: this.mpRoomId,
        selfId: this.mpSelfId,
        players: Array.from(this.mpPlayers.values()),
        chat: this.mpChat.slice(-20),
      },
      statsInfo: {
        instancedCount: this.instancedCount,
        drawCalls: this.renderer.info.render.calls,
        subdivTriangles: this.subdivTriangles,
      },
    });
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) return;
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;

    const now = performance.now();
    const dt = Math.min((now - this.lastFrameTime) / 1000, 0.05);
    this.lastFrameTime = now;
    this.elapsed += dt;

    if (this.swingCooldown > 0) this.swingCooldown -= dt;
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toast = null;
    }

    if (this.grassShaderRef?.uniforms.uTime) {
      this.grassShaderRef.uniforms.uTime.value = this.elapsed;
    }

    this.updatePlayer(dt);
    this.updateSunAndAtmosphere(dt);
    this.updateWorldEntities(dt);
    this.updateParticles(dt);

    if (this.advancedSystems) {
      this.advancedSystems.update(
        dt,
        this.elapsed,
        this.lastSunDir,
        this.lastNightFactor,
        this.playerPos,
        {
          volumetric: this.graphics.volumetricEnabled,
          cloth: this.graphics.clothEnabled,
          crowd: this.graphics.crowdEnabled,
          gerstnerAmp: this.graphics.gerstnerAmp,
        },
      );
    }

    if (this.gradePass) {
      this.gradePass.uniforms.uTime.value = this.elapsed;
      this.gradePass.uniforms.uHurt.value = this.hurtFlash;
    }

    if (this.composer && !this.isSoftwareGl) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    this.hudTimer += dt;
    if (this.hudTimer > 0.14) {
      this.hudTimer = 0;
      this.pushHud();
    }

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);

    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    this.renderer.domElement.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeBound);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLostBound);

    this.mp.disconnect();
    this.clearArrows();
    this.clearRemoteAvatars();
    this.advancedSystems?.dispose();
    this.audio.dispose();
    this.viewModel.dispose();
    this.textures.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
