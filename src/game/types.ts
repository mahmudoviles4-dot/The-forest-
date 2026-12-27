export type GamePhase = 'title' | 'intro' | 'playing' | 'paused' | 'dead';

export type ActiveTool = 'axe' | 'torch' | 'berry' | 'meat' | 'bow';

export type BuildRecipeId = 'campfire' | 'shelter' | 'palisade';

export type ColorGradePreset = 'natural' | 'golden' | 'mountain' | 'cinema' | 'moonlight';

export type InventoryKey = 'wood' | 'stone' | 'stick' | 'berry' | 'rawMeat' | 'cookedMeat' | 'pelt' | 'arrows';

export interface Inventory {
  wood: number;
  stone: number;
  stick: number;
  berry: number;
  rawMeat: number;
  cookedMeat: number;
  pelt: number;
  arrows: number;
}

export interface InventoryItemMeta {
  key: InventoryKey;
  name: string;
  desc: string;
  usableTool?: ActiveTool;
  edible?: boolean;
  cookable?: boolean;
}

export const INVENTORY_CATALOG: InventoryItemMeta[] = [
  {
    key: 'wood',
    name: "Yog'och",
    desc: 'Gulxan, boshpana va devor qurish uchun asosiy qurilish materiali.',
  },
  {
    key: 'stone',
    name: 'Tosh',
    desc: 'Gulxan halqasi va mustahkam konstruksiyalar uchun ishlatiladi.',
  },
  {
    key: 'stick',
    name: 'Shox-shabba',
    desc: 'Boshpana tomi, qoziq va olov yoqish uchun qulay.',
  },
  {
    key: 'berry',
    name: "O'rmon mevasi",
    desc: 'Ochlik (+16), tashnalik (+8) va sog‘liq (+5) ni tiklaydi.',
    usableTool: 'berry',
    edible: true,
  },
  {
    key: 'rawMeat',
    name: "Xom go'sht",
    desc: 'Gulxan yonida [E] yoki Pishirish tugmasi bilan qovuring.',
    cookable: true,
  },
  {
    key: 'cookedMeat',
    name: "Qovurilgan go'sht",
    desc: 'Ochlik (+38) va sog‘liq (+18) ni tez tiklaydi.',
    usableTool: 'meat',
    edible: true,
  },
  {
    key: 'pelt',
    name: 'Teri',
    desc: 'Ayiq va kiyik ovidan olingan qalin issiq teri. Issiqlikni oshirishda foydali.',
  },
  {
    key: 'arrows',
    name: "O'q",
    desc: "Kamon [5] bilan ayiq, kiyik va bo'rilarni uzoqdan ovlash uchun.",
    usableTool: 'bow',
  },
];

export const ARROW_CRAFT_COST: Partial<Record<keyof Inventory, number>> = {
  stick: 2,
  stone: 1,
};

export interface BuildRecipe {
  id: BuildRecipeId;
  name: string;
  desc: string;
  key: string;
  cost: Partial<Record<keyof Inventory, number>>;
}

export const BUILD_RECIPES: BuildRecipe[] = [
  {
    id: 'campfire',
    name: 'Gulxan',
    desc: "Issiqlik beradi, ovqat pishiradi va bo'rilarni uzoqlashtiradi.",
    key: '1',
    cost: { wood: 3, stone: 2 },
  },
  {
    id: 'shelter',
    name: 'Boshpana',
    desc: "Tun bo'yi dam olib uxlash va saqlash uchun yog'och chodir.",
    key: '2',
    cost: { wood: 6, stick: 3 },
  },
  {
    id: 'palisade',
    name: "Yog'och qoziq",
    desc: "Lagerni himoya qilish uchun o'tkir yog'och devor.",
    key: '3',
    cost: { wood: 3, stick: 1 },
  },
];

export interface GraphicsSettings {
  colorGrade: ColorGradePreset;
  exposure: number;
  displacementScale: number;
  fogDensity: number;
  gerstnerAmp: number;
  shadowsEnabled: boolean;
  normalMapsEnabled: boolean;
  aoEnabled: boolean;
  scatteringEnabled: boolean;
  volumetricEnabled: boolean;
  clothEnabled: boolean;
  crowdEnabled: boolean;
  particlesEnabled: boolean;
  timePaused: boolean;
  muted: boolean;
}

export const DEFAULT_GRAPHICS: GraphicsSettings = {
  colorGrade: 'natural',
  exposure: 1.08,
  displacementScale: 1.0,
  fogDensity: 1.0,
  gerstnerAmp: 1.0,
  shadowsEnabled: true,
  normalMapsEnabled: true,
  aoEnabled: true,
  scatteringEnabled: true,
  volumetricEnabled: true,
  clothEnabled: true,
  crowdEnabled: true,
  particlesEnabled: true,
  timePaused: false,
  muted: false,
};

export interface MpPlayerSummary {
  id: string;
  name: string;
  color: string;
  health: number;
}

export interface MpChatSummary {
  id: string;
  fromName: string;
  color: string;
  text: string;
}

export interface HudSnapshot {
  phase: GamePhase;
  pointerLocked: boolean;
  day: number;
  bestDays: number;
  timeOfDay: number; // 0..1 (0.25 = dawn, 0.5 = noon, 0.78 = dusk, 0.0 = midnight)
  health: number;
  hunger: number;
  thirst: number;
  stamina: number;
  warmth: number;
  activeTool: ActiveTool;
  buildMode: BuildRecipeId | null;
  inventory: Inventory;
  treesChopped: number;
  wolvesDefeated: number;
  bearsDefeated: number;
  deerHunted: number;
  prompt: {
    key: string;
    label: string;
    detail?: string;
  } | null;
  toast: string | null;
  hurtFlash: number;
  objective: string;
  graphics: GraphicsSettings;
  wolfWarning: boolean;
  bearWarning: boolean;
  crouching: boolean;
  nearFire: boolean;
  isNight: boolean;
  isSoftwareGl: boolean;
  intro: {
    stage: 'plane' | 'impact' | 'wake';
    fadeBlack: number;
    caption: string;
    blink: number;
  };
  mp: {
    status: 'offline' | 'connecting' | 'online' | 'error';
    roomId: string;
    selfId: string | null;
    players: MpPlayerSummary[];
    chat: MpChatSummary[];
  };
  statsInfo: {
    instancedCount: number;
    drawCalls: number;
    subdivTriangles: number;
  };
}

export const COLOR_GRADE_LABELS: Record<ColorGradePreset, string> = {
  natural: 'Tabiiy',
  golden: 'Oltin kuz',
  mountain: "Sovuq tog'",
  cinema: 'Kino',
  moonlight: 'Tun',
};

export function getTimePhaseLabel(timeOfDay: number): string {
  if (timeOfDay < 0.2 || timeOfDay >= 0.86) return 'Tun';
  if (timeOfDay < 0.32) return 'Tong';
  if (timeOfDay < 0.7) return 'Kunduz';
  return 'Oqshom';
}

export function formatClock(timeOfDay: number): string {
  const totalMinutes = Math.floor(((timeOfDay % 1) + 1) % 1 * 24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = Math.floor((totalMinutes % 60) / 5) * 5;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function canAfford(inv: Inventory, cost: BuildRecipe['cost']): boolean {
  for (const [k, v] of Object.entries(cost)) {
    if (inv[k as keyof Inventory] < (v ?? 0)) return false;
  }
  return true;
}
