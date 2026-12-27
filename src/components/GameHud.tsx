import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Axe,
  Backpack,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Droplets,
  Flame,
  Hammer,
  Hand,
  Heart,
  Moon,
  Mountain,
  RotateCcw,
  Send,
  Sun,
  Thermometer,
  Trash2,
  Trees,
  Users,
  Utensils,
  Volume2,
  VolumeX,
  Wind,
  Zap,
} from 'lucide-react';
import {
  ARROW_CRAFT_COST,
  type ActiveTool,
  BUILD_RECIPES,
  type BuildRecipeId,
  COLOR_GRADE_LABELS,
  type ColorGradePreset,
  type GraphicsSettings,
  type HudSnapshot,
  INVENTORY_CATALOG,
  type InventoryKey,
  canAfford,
  formatClock,
  getTimePhaseLabel,
} from '../game/types';

interface GameHudProps {
  hud: HudSnapshot;
  onStart: (skipCutscene?: boolean) => void;
  onSkipIntro: () => void;
  onRestart: () => void;
  onSelectTool: (t: ActiveTool) => void;
  onSelectBuild: (b: BuildRecipeId | null) => void;
  onUpdateGraphics: (patch: Partial<GraphicsSettings>) => void;
  onSetTimeOfDay: (t: number) => void;
  onUseItem: (key: InventoryKey) => void;
  onDropItem: (key: InventoryKey) => void;
  onCraftArrows: () => void;
  onReleasePointerLock: () => void;
  onConnectMp: (roomId: string, playerName: string) => void;
  onDisconnectMp: () => void;
  onSendChat: (text: string) => void;
  onTouchMove: (x: number, y: number) => void;
  onTouchLook: (dx: number, dy: number) => void;
  onTouchSprint: (sprinting: boolean) => void;
  onTriggerPrimary: () => void;
  onTriggerInteract: () => void;
  onTriggerJump: () => void;
}

const GRADE_KEYS: ColorGradePreset[] = ['natural', 'golden', 'mountain', 'cinema', 'moonlight'];

const MP_STATUS_LABELS: Record<HudSnapshot['mp']['status'], string> = {
  offline: 'Oflayn',
  connecting: 'Ulanmoqda...',
  online: 'Onlayn',
  error: 'Aloqa uzildi',
};

export function GameHud({
  hud,
  onStart,
  onSkipIntro,
  onRestart,
  onSelectTool,
  onSelectBuild,
  onUpdateGraphics,
  onSetTimeOfDay,
  onUseItem,
  onDropItem,
  onCraftArrows,
  onReleasePointerLock,
  onConnectMp,
  onDisconnectMp,
  onSendChat,
  onTouchMove,
  onTouchLook,
  onTouchSprint,
  onTriggerPrimary,
  onTriggerInteract,
  onTriggerJump,
}: GameHudProps) {
  const [buildOpen, setBuildOpen] = useState(false);
  const [invOpen, setInvOpen] = useState(false);
  const [gfxOpen, setGfxOpen] = useState(false);
  const [mpOpen, setMpOpen] = useState(false);

  const [mpName, setMpName] = useState('Sayyoh');
  const [mpRoom, setMpRoom] = useState('asosiy');
  const [chatInput, setChatInput] = useState('');

  const [isTouchMode, setIsTouchMode] = useState(false);
  const [sprintHeld, setSprintHeld] = useState(false);
  const [joyOffset, setJoyOffset] = useState({ x: 0, y: 0 });

  const joyPointerId = useRef<number | null>(null);
  const joyOrigin = useRef({ x: 0, y: 0 });
  const lookPointerId = useRef<number | null>(null);
  const lookLast = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const checkTouch = () => {
      const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
      setIsTouchMode(coarse || window.innerWidth < 768);
    };
    checkTouch();
    window.addEventListener('resize', checkTouch);
    return () => window.removeEventListener('resize', checkTouch);
  }, []);

  const anyDrawerOpen = buildOpen || invOpen || gfxOpen || mpOpen;

  const toggleDrawer = (which: 'build' | 'inv' | 'gfx' | 'mp') => {
    const nextBuild = which === 'build' ? !buildOpen : false;
    const nextInv = which === 'inv' ? !invOpen : false;
    const nextGfx = which === 'gfx' ? !gfxOpen : false;
    const nextMp = which === 'mp' ? !mpOpen : false;

    setBuildOpen(nextBuild);
    setInvOpen(nextInv);
    setGfxOpen(nextGfx);
    setMpOpen(nextMp);

    if (nextBuild || nextInv || nextGfx || nextMp) {
      onReleasePointerLock();
    }
  };

  const closeAllDrawers = () => {
    setBuildOpen(false);
    setInvOpen(false);
    setGfxOpen(false);
    setMpOpen(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.code === 'Escape') {
          (e.target as HTMLElement).blur();
        }
        return;
      }

      if (hud.phase === 'intro' && (e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape')) {
        e.preventDefault();
        onSkipIntro();
        return;
      }

      if (hud.phase !== 'playing') return;

      if (e.code === 'KeyB' || e.code === 'Tab') {
        e.preventDefault();
        toggleDrawer('build');
      } else if (e.code === 'KeyI') {
        e.preventDefault();
        toggleDrawer('inv');
      } else if (e.code === 'KeyH') {
        toggleDrawer('gfx');
      } else if (e.code === 'KeyM') {
        toggleDrawer('mp');
      } else if (e.code === 'Escape') {
        closeAllDrawers();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const safeSetCapture = (el: HTMLDivElement, pointerId: number) => {
    try {
      if (!el.hasPointerCapture?.(pointerId)) {
        el.setPointerCapture?.(pointerId);
      }
    } catch {
      // Synthetic or cancelled pointer IDs cannot be captured; continue gracefully.
    }
  };

  const safeReleaseCapture = (el: HTMLDivElement, pointerId: number) => {
    try {
      if (el.hasPointerCapture?.(pointerId)) {
        el.releasePointerCapture?.(pointerId);
      }
    } catch {
      // Ignore if already released.
    }
  };

  // Virtual joystick handlers
  const handleJoyDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    joyPointerId.current = e.pointerId;
    const rect = e.currentTarget.getBoundingClientRect();
    joyOrigin.current = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    safeSetCapture(e.currentTarget, e.pointerId);
    updateJoy(e.clientX, e.clientY);
  };

  const handleJoyMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== e.pointerId) return;
    e.stopPropagation();
    updateJoy(e.clientX, e.clientY);
  };

  const handleJoyUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerId.current !== e.pointerId) return;
    safeReleaseCapture(e.currentTarget, e.pointerId);
    joyPointerId.current = null;
    setJoyOffset({ x: 0, y: 0 });
    onTouchMove(0, 0);
  };

  const updateJoy = (cx: number, cy: number) => {
    const maxR = 38;
    let dx = cx - joyOrigin.current.x;
    let dy = cy - joyOrigin.current.y;
    const dist = Math.hypot(dx, dy);
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    setJoyOffset({ x: dx, y: dy });
    // Forward is negative screen Y -> positive move Y
    onTouchMove(dx / maxR, -dy / maxR);
  };

  // Swipe-to-look handlers on right half of mobile screen
  const handleLookDown = (e: React.PointerEvent<HTMLDivElement>) => {
    lookPointerId.current = e.pointerId;
    lookLast.current = { x: e.clientX, y: e.clientY };
    safeSetCapture(e.currentTarget, e.pointerId);
  };

  const handleLookMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== e.pointerId) return;
    const dx = e.clientX - lookLast.current.x;
    const dy = e.clientY - lookLast.current.y;
    lookLast.current = { x: e.clientX, y: e.clientY };
    onTouchLook(dx, dy);
  };

  const handleLookUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (lookPointerId.current !== e.pointerId) return;
    safeReleaseCapture(e.currentTarget, e.pointerId);
    lookPointerId.current = null;
  };

  const handleSendChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim()) return;
    onSendChat(chatInput);
    setChatInput('');
  };

  // Subtle CSS fallback tint for software WebGL when EffectComposer ColorGrading pass is bypassed
  const swOverlayBg = hud.isSoftwareGl
    ? {
        natural: 'transparent',
        golden: 'rgba(214, 145, 58, 0.12)',
        mountain: 'rgba(65, 118, 170, 0.14)',
        cinema: 'rgba(24, 58, 72, 0.14)',
        moonlight: 'rgba(18, 32, 68, 0.24)',
      }[hud.graphics.colorGrade]
    : 'transparent';

  return (
    <div className="pointer-events-none fixed inset-0 z-10 overflow-hidden select-none">
      {/* Lightweight fallback color grade tint when running on software WebGL */}
      {swOverlayBg !== 'transparent' && (
        <div className="pointer-events-none absolute inset-0" style={{ backgroundColor: swOverlayBg }} />
      )}

      {/* Subtle damage vignette for software WebGL */}
      {hud.isSoftwareGl && hud.hurtFlash > 0.02 && (
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            boxShadow: `inset 0 0 120px rgba(190, 28, 22, ${Math.min(hud.hurtFlash * 0.65, 0.65)})`,
          }}
        />
      )}

      {/* ================= TITLE SCREEN ================= */}
      {hud.phase === 'title' && (
        <div
          className="pointer-events-auto absolute inset-0 flex flex-col justify-between p-6 sm:p-8 md:p-12"
          style={{
            background:
              'linear-gradient(180deg, rgba(8,14,12,0.52) 0%, rgba(8,14,12,0.12) 42%, rgba(8,14,12,0.78) 100%)',
          }}
        >
          <div className="flex items-center justify-between gap-4">
            <span className="font-display text-lg font-bold tracking-tight text-[#f0f3ee] whitespace-nowrap shrink-0">
              O‘RMON
            </span>
            <div className="flex items-center gap-2 sm:gap-3 text-xs text-[#dce3dc]/85 whitespace-nowrap shrink-0">
              <span className="hidden sm:inline">Tyan-Shan vodiysi</span>
              <span className="hidden sm:inline" aria-hidden="true">·</span>
              <span className="font-mono-num">Rekord: {hud.bestDays} kun</span>
            </div>
          </div>

          <div className="mx-auto max-w-xl text-center">
            <h1 className="font-display text-[clamp(2.4rem,7vw,5.4rem)] leading-[0.95] font-bold tracking-tight text-[#f5f6f2] [text-wrap:balance]">
              O‘rmonda omon qolish
            </h1>
            <p className="mx-auto mt-4 max-w-md text-sm sm:text-[15px] leading-relaxed text-[#e1e6df]/90">
              Samolyot falokatidan keyin daraxt kesing, gulxan yoqing, boshpana quring va
              do‘stlaringiz bilan birga tog‘ bo‘rilaridan himoyalaning.
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button
                onClick={() => onStart(false)}
                className="cursor-pointer rounded-md bg-[#e6a85c] px-7 py-3 text-sm font-semibold text-[#111511] transition-colors hover:bg-[#f0b974] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#e6a85c] whitespace-nowrap shrink-0"
              >
                O‘yinni boshlash
              </button>
              <button
                onClick={() => onStart(true)}
                className="cursor-pointer rounded-md border border-white/22 px-4 py-3 text-xs font-medium text-[#eef2ee] transition-colors hover:bg-white/10 whitespace-nowrap shrink-0"
                style={{ backgroundColor: 'rgba(10, 16, 14, 0.62)' }}
              >
                Tezkor kirish
              </button>
              <button
                onClick={() => onUpdateGraphics({ muted: !hud.graphics.muted })}
                aria-label={hud.graphics.muted ? 'Ovozni yoqish' : "Ovozni o'chirish"}
                className="cursor-pointer flex h-11 w-11 items-center justify-center rounded-md border border-white/20 text-[#eef2ee] transition-colors hover:bg-white/10"
                style={{ backgroundColor: 'rgba(10, 16, 14, 0.62)' }}
              >
                {hud.graphics.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] sm:text-xs text-[#d6ddd5]/80">
            <span>WASD / Joystik yurish</span>
            <span aria-hidden="true">·</span>
            <span>I Sumka</span>
            <span aria-hidden="true">·</span>
            <span>B Qurish</span>
            <span aria-hidden="true">·</span>
            <span>M Tarmoq</span>
            <span aria-hidden="true">·</span>
            <span>H Grafika</span>
          </div>
        </div>
      )}

      {/* ================= OPENING CUTSCENE (THE FOREST STYLE) ================= */}
      {hud.phase === 'intro' && (
        <div className="pointer-events-auto absolute inset-0 overflow-hidden">
          {/* Emergency red cabin glow edges during descent */}
          {hud.intro.stage === 'plane' && (
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                boxShadow: 'inset 0 0 110px rgba(210, 32, 24, 0.32)',
              }}
            />
          )}

          {/* Impact blackout */}
          {hud.intro.fadeBlack > 0.01 && (
            <div
              className="pointer-events-none absolute inset-0 bg-[#040505]"
              style={{ opacity: Math.min(1, hud.intro.fadeBlack) }}
            />
          )}

          {/* Eyelid blink bars when waking up on the ground */}
          {hud.intro.blink > 0.01 && (
            <>
              <div
                className="pointer-events-none absolute top-0 right-0 left-0 bg-[#030404] transition-[height] duration-75"
                style={{ height: `${Math.min(50, hud.intro.blink * 50)}%` }}
              />
              <div
                className="pointer-events-none absolute right-0 bottom-0 left-0 bg-[#030404] transition-[height] duration-75"
                style={{ height: `${Math.min(50, hud.intro.blink * 50)}%` }}
              />
            </>
          )}

          <button
            onClick={onSkipIntro}
            className="cursor-pointer absolute top-5 right-5 rounded-md border border-white/25 px-4 py-2 text-xs font-medium text-[#f2f5f0] transition-colors hover:bg-white/15"
            style={{ backgroundColor: 'rgba(10, 14, 13, 0.78)' }}
          >
            O‘tkazib yuborish
          </button>

          {hud.intro.caption && (
            <div className="pointer-events-none absolute right-4 bottom-12 left-4 flex justify-center">
              <p
                className="max-w-lg rounded-md border border-white/12 px-5 py-2.5 text-center text-sm sm:text-base font-medium text-[#f5f7f3]"
                style={{ backgroundColor: 'rgba(6, 9, 8, 0.72)' }}
              >
                {hud.intro.caption}
              </p>
            </div>
          )}
        </div>
      )}

      {/* ================= ACTIVE GAMEPLAY HUD ================= */}
      {hud.phase === 'playing' && (
        <>
          {/* Mobile right-half swipe-to-look surface (sits below HUD controls) */}
          {isTouchMode && !anyDrawerOpen && (
            <div
              className="pointer-events-auto absolute top-0 right-0 bottom-28 left-1/3 touch-none"
              onPointerDown={handleLookDown}
              onPointerMove={handleLookMove}
              onPointerUp={handleLookUp}
              onPointerCancel={handleLookUp}
            />
          )}

          {/* Top-Left: Day/Clock & Survival Vitals */}
          <div className="absolute top-3 left-3 sm:top-5 sm:left-5 flex flex-col gap-2 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-3 text-xs sm:text-sm font-medium text-[#f2f5f0] drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
              <span className="inline-flex items-center gap-1.5 font-display text-sm sm:text-base font-semibold">
                {hud.isNight ? <Moon className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#9fc2f8]" /> : <Sun className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-[#f2be6b]" />}
                Kun {hud.day}
              </span>
              <span aria-hidden="true" className="opacity-50">·</span>
              <span className="font-mono-num text-[11px] sm:text-xs text-[#e5eae3]">{formatClock(hud.timeOfDay)}</span>
              <span className="hidden sm:inline opacity-50" aria-hidden="true">·</span>
              <span className="hidden sm:inline text-xs text-[#dce3db]">{getTimePhaseLabel(hud.timeOfDay)}</span>
              {hud.mp.status === 'online' && (
                <>
                  <span aria-hidden="true" className="opacity-50">·</span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-[#a6e0b8]">
                    <Users className="h-3 w-3" />
                    {hud.mp.players.length}
                  </span>
                </>
              )}
            </div>

            <div
              className="flex flex-col gap-1.5 sm:gap-2 rounded-md border border-white/12 px-2.5 py-2 sm:px-3.5 sm:py-3"
              style={{ backgroundColor: 'rgba(10, 15, 13, 0.72)' }}
            >
              <VitalBar icon={<Heart className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-[#e4675c]" />} label="Sog‘liq" value={hud.health} color="#e4675c" compact={isTouchMode} />
              <VitalBar icon={<Utensils className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-[#e6a85c]" />} label="Ochlik" value={hud.hunger} color="#e6a85c" compact={isTouchMode} />
              <VitalBar icon={<Droplets className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-[#5eb5e0]" />} label="Tashnalik" value={hud.thirst} color="#5eb5e0" compact={isTouchMode} />
              <VitalBar icon={<Thermometer className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-[#f08b49]" />} label="Issiqlik" value={hud.warmth} color="#f08b49" compact={isTouchMode} />
              <VitalBar icon={<Zap className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-[#8fd18b]" />} label="Quvvat" value={hud.stamina} color="#8fd18b" compact={isTouchMode} />
            </div>

            {hud.wolfWarning && (
              <div
                className="rounded-md border border-[#e4675c]/50 px-2.5 py-1 text-[11px] sm:text-xs font-medium text-[#ffcec9]"
                style={{ backgroundColor: 'rgba(68, 18, 16, 0.82)' }}
              >
                Diqqat: yaqin atrofda bo‘ri bor
              </div>
            )}
            {hud.bearWarning && (
              <div
                className="rounded-md border border-[#e68a47]/60 px-2.5 py-1 text-[11px] sm:text-xs font-medium text-[#ffe0c2]"
                style={{ backgroundColor: 'rgba(72, 34, 14, 0.86)' }}
              >
                Diqqat: yaqin atrofda ayiq bor
              </div>
            )}
            {hud.crouching && (
              <div
                className="rounded-md border border-white/18 px-2.5 py-1 text-[11px] font-medium text-[#d9e5d7]"
                style={{ backgroundColor: 'rgba(14, 24, 18, 0.78)' }}
              >
                Yashirin rejim [C]
              </div>
            )}
          </div>

          {/* Top-Center: Current objective & toast */}
          <div className="absolute top-3 right-3 sm:top-5 sm:right-auto sm:left-1/2 sm:-translate-x-1/2 max-w-[46vw] sm:max-w-lg text-right sm:text-center">
            <p className="text-[11px] sm:text-xs font-medium text-[#eff3ed]/90 drop-shadow-[0_1px_5px_rgba(0,0,0,0.9)]">
              {hud.objective}
            </p>
            {hud.toast && (
              <div
                className="mt-2 inline-block rounded-md border border-[#e6a85c]/35 px-3 py-1.5 text-[11px] sm:text-xs font-medium text-[#f9ebd4]"
                style={{ backgroundColor: 'rgba(14, 18, 14, 0.86)' }}
              >
                {hud.toast}
              </div>
            )}
          </div>

          {/* Center Crosshair */}
          {!anyDrawerOpen && (
            <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
              {hud.activeTool === 'bow' && !hud.buildMode ? (
                <div className="relative h-6 w-6">
                  <div className="absolute top-1/2 left-0 h-px w-2 -translate-y-1/2 bg-[#f5e7c8]/90 shadow-[0_0_3px_rgba(0,0,0,0.9)]" />
                  <div className="absolute top-1/2 right-0 h-px w-2 -translate-y-1/2 bg-[#f5e7c8]/90 shadow-[0_0_3px_rgba(0,0,0,0.9)]" />
                  <div className="absolute top-0 left-1/2 h-2 w-px -translate-x-1/2 bg-[#f5e7c8]/90 shadow-[0_0_3px_rgba(0,0,0,0.9)]" />
                  <div className="absolute bottom-0 left-1/2 h-2 w-px -translate-x-1/2 bg-[#f5e7c8]/90 shadow-[0_0_3px_rgba(0,0,0,0.9)]" />
                  <div className="absolute top-1/2 left-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#e6a85c]" />
                </div>
              ) : (
                <div className="h-1.5 w-1.5 rounded-full bg-white/85 shadow-[0_0_4px_rgba(0,0,0,0.9)]" />
              )}
            </div>
          )}

          {/* Contextual Interaction Prompt */}
          {hud.prompt && !anyDrawerOpen && (
            <div className="pointer-events-none absolute top-[57%] left-1/2 -translate-x-1/2">
              <div
                className="flex items-center gap-2 rounded-md border border-white/15 px-3 py-1.5 text-[11px] sm:text-xs text-[#f2f5f0]"
                style={{ backgroundColor: 'rgba(10, 15, 13, 0.82)' }}
              >
                <span className="font-mono-num font-semibold text-[#e6a85c]">[{hud.prompt.key}]</span>
                <span className="font-medium whitespace-nowrap">{hud.prompt.label}</span>
                {hud.prompt.detail && (
                  <>
                    <span className="hidden sm:inline opacity-40" aria-hidden="true">·</span>
                    <span className="hidden sm:inline text-[#c5ccc4] whitespace-nowrap">{hud.prompt.detail}</span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Interactive Inventory Drawer [I] */}
          {invOpen && (
            <div
              className="pointer-events-auto absolute bottom-28 sm:bottom-24 left-1/2 max-h-[62vh] w-[min(680px,94vw)] -translate-x-1/2 overflow-y-auto rounded-lg border border-white/14 p-4"
              style={{ backgroundColor: 'rgba(12, 17, 15, 0.94)' }}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-semibold text-[#f1f4ef]">Sumka (Inventar)</h2>
                  <p className="text-[11px] text-[#adb7ad]">
                    Daraxt: <span className="font-mono-num text-[#e6ece4]">{hud.treesChopped}</span>
                    <span className="mx-1.5 opacity-40">·</span>
                    Bo‘ri: <span className="font-mono-num text-[#e6ece4]">{hud.wolvesDefeated}</span>
                    <span className="mx-1.5 opacity-40">·</span>
                    Ayiq: <span className="font-mono-num text-[#e6ece4]">{hud.bearsDefeated}</span>
                    <span className="mx-1.5 opacity-40">·</span>
                    Kiyik: <span className="font-mono-num text-[#e6ece4]">{hud.deerHunted}</span>
                  </p>
                </div>
                <button
                  onClick={() => setInvOpen(false)}
                  className="cursor-pointer rounded px-2 py-1 text-xs text-[#c5ccc4] hover:bg-white/10 hover:text-white whitespace-nowrap"
                >
                  Yopish [I]
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {INVENTORY_CATALOG.map((item) => {
                  const qty = hud.inventory[item.key];
                  const canCraftArrow = item.key === 'arrows' && canAfford(hud.inventory, ARROW_CRAFT_COST);
                  return (
                    <div
                      key={item.key}
                      className={`flex flex-col justify-between rounded-md border p-3 ${
                        qty > 0 || item.key === 'arrows'
                          ? 'border-white/14 bg-white/5'
                          : 'border-white/8 bg-white/2 opacity-55'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-[#f2f5f0]">{item.name}</div>
                          <p className="mt-0.5 text-[11px] leading-snug text-[#c0c9bf]">{item.desc}</p>
                        </div>
                        <span className="font-mono-num rounded bg-black/40 px-2 py-0.5 text-xs font-semibold text-[#e6a85c] shrink-0">
                          ×{qty}
                        </span>
                      </div>

                      <div className="mt-3 flex flex-wrap items-center gap-1.5">
                        {item.edible && (
                          <button
                            disabled={qty <= 0}
                            onClick={() => onUseItem(item.key)}
                            className="cursor-pointer rounded bg-[#e6a85c] px-2.5 py-1 text-[11px] font-semibold text-[#111511] transition-colors hover:bg-[#f0b974] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            Yeyish
                          </button>
                        )}
                        {item.cookable && (
                          <button
                            disabled={qty <= 0 || !hud.nearFire}
                            onClick={() => onUseItem(item.key)}
                            className="cursor-pointer rounded bg-[#e68a47] px-2.5 py-1 text-[11px] font-semibold text-[#111511] transition-colors hover:bg-[#f29f60] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            {hud.nearFire ? 'Pishirish' : 'Gulxan kerak'}
                          </button>
                        )}
                        {item.key === 'arrows' && (
                          <button
                            disabled={!canCraftArrow}
                            onClick={onCraftArrows}
                            className="cursor-pointer rounded bg-[#e6a85c] px-2.5 py-1 text-[11px] font-semibold text-[#111511] transition-colors hover:bg-[#f0b974] disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            O‘q yasash (+5) · Shox 2, Tosh 1
                          </button>
                        )}
                        {item.key !== 'cookedMeat' && item.key !== 'arrows' && item.key !== 'pelt' && (
                          <button
                            disabled={qty <= 0}
                            onClick={() => onDropItem(item.key)}
                            className="cursor-pointer inline-flex items-center gap-1 rounded border border-white/14 px-2 py-1 text-[11px] text-[#d5ddd4] transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            <Trash2 className="h-3 w-3" />
                            Tashlash
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Build Menu Drawer [B] */}
          {buildOpen && (
            <div
              className="pointer-events-auto absolute bottom-28 sm:bottom-24 left-1/2 w-[min(640px,94vw)] -translate-x-1/2 rounded-lg border border-white/14 p-4"
              style={{ backgroundColor: 'rgba(12, 17, 15, 0.94)' }}
            >
              <div className="mb-3 flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold text-[#f1f4ef]">Qurilish va hunarmandchilik</h2>
                <button
                  onClick={() => setBuildOpen(false)}
                  className="cursor-pointer rounded px-2 py-1 text-xs text-[#c5ccc4] hover:bg-white/10 hover:text-white whitespace-nowrap"
                >
                  Yopish [B]
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-4">
                {BUILD_RECIPES.map((recipe) => {
                  const affordable = canAfford(hud.inventory, recipe.cost);
                  const active = hud.buildMode === recipe.id;
                  return (
                    <button
                      key={recipe.id}
                      onClick={() => {
                        onSelectBuild(active ? null : recipe.id);
                        setBuildOpen(false);
                      }}
                      className={`cursor-pointer flex flex-col justify-between rounded-md border p-3 text-left transition-colors ${
                        active
                          ? 'border-[#e6a85c] bg-[#e6a85c]/15'
                          : affordable
                            ? 'border-white/12 bg-white/4 hover:border-white/28 hover:bg-white/8'
                            : 'border-white/8 bg-white/2 opacity-60'
                      }`}
                    >
                      <div>
                        <div className="text-sm font-semibold text-[#f2f5f0]">{recipe.name}</div>
                        <p className="mt-1 text-[11px] leading-snug text-[#c7cfc6]">{recipe.desc}</p>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] font-mono-num text-[#e6a85c]">
                        {recipe.cost.wood ? <span>Yog‘och: {recipe.cost.wood}</span> : null}
                        {recipe.cost.stone ? <span>Tosh: {recipe.cost.stone}</span> : null}
                        {recipe.cost.stick ? <span>Shox: {recipe.cost.stick}</span> : null}
                      </div>
                    </button>
                  );
                })}
                <button
                  onClick={onCraftArrows}
                  className={`cursor-pointer flex flex-col justify-between rounded-md border p-3 text-left transition-colors ${
                    canAfford(hud.inventory, ARROW_CRAFT_COST)
                      ? 'border-white/12 bg-white/4 hover:border-white/28 hover:bg-white/8'
                      : 'border-white/8 bg-white/2 opacity-60'
                  }`}
                >
                  <div>
                    <div className="text-sm font-semibold text-[#f2f5f0]">O‘qlar (×5)</div>
                    <p className="mt-1 text-[11px] leading-snug text-[#c7cfc6]">
                      Kamon [5] bilan ayiq va kiyiklarni ovlash uchun.
                    </p>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] font-mono-num text-[#e6a85c]">
                    <span>Shox: 2</span>
                    <span>Tosh: 1</span>
                  </div>
                </button>
              </div>
            </div>
          )}

          {/* Multiplayer / Network Drawer [M] */}
          {mpOpen && (
            <div
              className="pointer-events-auto absolute bottom-28 sm:bottom-24 left-1/2 max-h-[66vh] w-[min(680px,94vw)] -translate-x-1/2 overflow-y-auto rounded-lg border border-white/14 p-4"
              style={{ backgroundColor: 'rgba(11, 16, 14, 0.94)' }}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <h2 className="font-display text-sm font-semibold text-[#f1f4ef]">
                    Tarmoq (Multiplayer)
                  </h2>
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                      hud.mp.status === 'online'
                        ? 'bg-[#2a5c3d]/70 text-[#b7f0ca]'
                        : hud.mp.status === 'error'
                          ? 'bg-[#632420]/70 text-[#ffd2ce]'
                          : 'bg-white/10 text-[#d0d7cf]'
                    }`}
                  >
                    {MP_STATUS_LABELS[hud.mp.status]}
                  </span>
                </div>
                <button
                  onClick={() => setMpOpen(false)}
                  className="cursor-pointer rounded px-2 py-1 text-xs text-[#c5ccc4] hover:bg-white/10 hover:text-white whitespace-nowrap"
                >
                  Yopish [M]
                </button>
              </div>

              {/* Connection form */}
              <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  value={mpName}
                  maxLength={18}
                  onChange={(e) => setMpName(e.target.value)}
                  placeholder="Ismingiz"
                  className="rounded-md border border-white/14 bg-black/40 px-3 py-1.5 text-xs text-[#f2f5f0] placeholder:text-[#8d968d] focus:border-[#e6a85c] focus:outline-none"
                />
                <input
                  type="text"
                  value={mpRoom}
                  maxLength={24}
                  onChange={(e) => setMpRoom(e.target.value)}
                  placeholder="Xona kodi (masalan: asosiy)"
                  className="rounded-md border border-white/14 bg-black/40 px-3 py-1.5 text-xs text-[#f2f5f0] placeholder:text-[#8d968d] focus:border-[#e6a85c] focus:outline-none"
                />
                {hud.mp.status === 'online' || hud.mp.status === 'connecting' ? (
                  <button
                    onClick={onDisconnectMp}
                    className="cursor-pointer rounded-md border border-[#e4675c]/45 bg-[#5a1f1c]/70 px-4 py-1.5 text-xs font-semibold text-[#ffd8d4] hover:bg-[#752824]"
                  >
                    Uzish
                  </button>
                ) : (
                  <button
                    onClick={() => onConnectMp(mpRoom, mpName)}
                    className="cursor-pointer rounded-md bg-[#e6a85c] px-4 py-1.5 text-xs font-semibold text-[#111511] hover:bg-[#f0b974]"
                  >
                    Ulanish
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[190px_1fr]">
                {/* Connected players */}
                <div className="rounded-md border border-white/10 bg-black/30 p-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-[#b5bfb4]">
                    O‘yinchilar ({hud.mp.players.length})
                  </div>
                  {hud.mp.players.length === 0 ? (
                    <p className="text-[11px] text-[#7f897f]">Hozircha ulanmagan</p>
                  ) : (
                    <ul className="flex flex-col gap-1.5">
                      {hud.mp.players.map((p) => (
                        <li key={p.id} className="flex items-center justify-between gap-2 text-xs text-[#e8eee7]">
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <span
                              className="h-2.5 w-2.5 rounded-sm shrink-0"
                              style={{ backgroundColor: p.color }}
                            />
                            <span className="truncate">
                              {p.name}
                              {p.id === hud.mp.selfId ? ' (Siz)' : ''}
                            </span>
                          </span>
                          <span className="font-mono-num text-[10px] text-[#a9b3a8]">{p.health}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Room chat */}
                <div className="flex flex-col rounded-md border border-white/10 bg-black/30 p-2.5">
                  <div className="mb-1.5 text-[11px] font-medium text-[#b5bfb4]">Xona suhbati</div>
                  <div className="mb-2 flex h-28 flex-col gap-1 overflow-y-auto pr-1 text-xs">
                    {hud.mp.chat.length === 0 ? (
                      <p className="text-[11px] text-[#7f897f]">
                        Do‘stlaringiz bilan yozishish uchun xonaga ulaning.
                      </p>
                    ) : (
                      hud.mp.chat.map((msg) => (
                        <div key={msg.id} className="leading-snug text-[#e8eee7] break-words">
                          <span className="font-semibold" style={{ color: msg.color }}>
                            {msg.fromName}:
                          </span>{' '}
                          <span>{msg.text}</span>
                        </div>
                      ))
                    )}
                  </div>
                  <form onSubmit={handleSendChatSubmit} className="flex gap-1.5">
                    <input
                      type="text"
                      value={chatInput}
                      maxLength={180}
                      disabled={hud.mp.status !== 'online'}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder="Xabar yozing..."
                      className="min-w-0 flex-1 rounded border border-white/14 bg-black/45 px-2.5 py-1 text-xs text-[#f2f5f0] placeholder:text-[#7f897f] focus:border-[#e6a85c] focus:outline-none disabled:opacity-45"
                    />
                    <button
                      type="submit"
                      disabled={hud.mp.status !== 'online' || !chatInput.trim()}
                      className="cursor-pointer inline-flex items-center gap-1 rounded bg-[#e6a85c] px-2.5 py-1 text-xs font-semibold text-[#111511] hover:bg-[#f0b974] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Send className="h-3 w-3" />
                      <span className="hidden sm:inline">Yuborish</span>
                    </button>
                  </form>
                </div>
              </div>
            </div>
          )}

          {/* Collapsible Graphics & Shaders Drawer [H] */}
          {gfxOpen && (
            <div
              className="pointer-events-auto absolute bottom-28 sm:bottom-24 left-1/2 max-h-[65vh] w-[min(860px,94vw)] -translate-x-1/2 overflow-y-auto rounded-lg border border-white/14 p-4"
              style={{ backgroundColor: 'rgba(11, 16, 14, 0.94)' }}
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                  <h2 className="font-display text-sm font-semibold text-[#f1f4ef]">
                    Grafika, shaderlar va ranglarni sozlash
                  </h2>
                  <span className="font-mono-num text-[11px] text-[#aeb8ae]">
                    {hud.statsInfo.instancedCount} nusxa · {hud.statsInfo.drawCalls} chizish
                  </span>
                </div>
                <button
                  onClick={() => setGfxOpen(false)}
                  className="cursor-pointer rounded px-2 py-1 text-xs text-[#c5ccc4] hover:bg-white/10 hover:text-white whitespace-nowrap"
                >
                  Yopish [H]
                </button>
              </div>

              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="mr-1 text-xs text-[#b8c2b8]">Rang uslubi:</span>
                {GRADE_KEYS.map((preset) => (
                  <button
                    key={preset}
                    onClick={() => onUpdateGraphics({ colorGrade: preset })}
                    className={`cursor-pointer rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      hud.graphics.colorGrade === preset
                        ? 'bg-[#e6a85c] text-[#111511]'
                        : 'bg-white/7 text-[#dce3db] hover:bg-white/14'
                    }`}
                  >
                    {COLOR_GRADE_LABELS[preset]}
                  </button>
                ))}
              </div>

              <div className="mb-3 grid grid-cols-1 gap-4 sm:grid-cols-5">
                <SliderField
                  label="Kun vaqti"
                  valueLabel={getTimePhaseLabel(hud.timeOfDay)}
                  min={0}
                  max={1}
                  step={0.01}
                  value={hud.timeOfDay}
                  onChange={onSetTimeOfDay}
                />
                <SliderField
                  label="Relyef (Displacement)"
                  valueLabel={hud.graphics.displacementScale.toFixed(2)}
                  min={0.4}
                  max={1.6}
                  step={0.05}
                  value={hud.graphics.displacementScale}
                  onChange={(v) => onUpdateGraphics({ displacementScale: v })}
                />
                <SliderField
                  label="Gerstner to‘lqinlar"
                  valueLabel={hud.graphics.gerstnerAmp.toFixed(2)}
                  min={0.0}
                  max={2.2}
                  step={0.05}
                  value={hud.graphics.gerstnerAmp}
                  onChange={(v) => onUpdateGraphics({ gerstnerAmp: v })}
                />
                <SliderField
                  label="Tuman / Sochilish"
                  valueLabel={hud.graphics.fogDensity.toFixed(2)}
                  min={0.2}
                  max={2.0}
                  step={0.05}
                  value={hud.graphics.fogDensity}
                  onChange={(v) => onUpdateGraphics({ fogDensity: v })}
                />
                <SliderField
                  label="Yorqinlik (Exposure)"
                  valueLabel={hud.graphics.exposure.toFixed(2)}
                  min={0.65}
                  max={1.55}
                  step={0.03}
                  value={hud.graphics.exposure}
                  onChange={(v) => onUpdateGraphics({ exposure: v })}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
                <ToggleBtn
                  active={hud.graphics.shadowsEnabled}
                  label="Soyalar (Soft Shadow)"
                  onClick={() => onUpdateGraphics({ shadowsEnabled: !hud.graphics.shadowsEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.normalMapsEnabled}
                  label="Normal / Decal"
                  onClick={() => onUpdateGraphics({ normalMapsEnabled: !hud.graphics.normalMapsEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.aoEnabled}
                  label="Ambient Occlusion"
                  onClick={() => onUpdateGraphics({ aoEnabled: !hud.graphics.aoEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.scatteringEnabled}
                  label="Atmosfera sochilishi"
                  onClick={() => onUpdateGraphics({ scatteringEnabled: !hud.graphics.scatteringEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.volumetricEnabled}
                  label="Hajmiy yorug‘lik"
                  onClick={() => onUpdateGraphics({ volumetricEnabled: !hud.graphics.volumetricEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.clothEnabled}
                  label="Mato simulyatsiyasi"
                  onClick={() => onUpdateGraphics({ clothEnabled: !hud.graphics.clothEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.crowdEnabled}
                  label="Olomon (Boids)"
                  onClick={() => onUpdateGraphics({ crowdEnabled: !hud.graphics.crowdEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.particlesEnabled}
                  label="Zarralar tizimi"
                  onClick={() => onUpdateGraphics({ particlesEnabled: !hud.graphics.particlesEnabled })}
                />
                <ToggleBtn
                  active={hud.graphics.timePaused}
                  label="Vaqtni to‘xtatish"
                  onClick={() => onUpdateGraphics({ timePaused: !hud.graphics.timePaused })}
                />
              </div>
            </div>
          )}

          {/* ================= MOBILE TOUCH CONTROLS ================= */}
          {isTouchMode && !anyDrawerOpen && (
            <>
              {/* Left virtual movement joystick */}
              <div
                className="pointer-events-auto absolute bottom-24 left-4 flex h-24 w-24 touch-none items-center justify-center rounded-full border border-white/22"
                style={{ backgroundColor: 'rgba(10, 15, 13, 0.5)' }}
                onPointerDown={handleJoyDown}
                onPointerMove={handleJoyMove}
                onPointerUp={handleJoyUp}
                onPointerCancel={handleJoyUp}
              >
                <div
                  className="h-10 w-10 rounded-full border border-[#e6a85c]/80 bg-[#e6a85c]/45"
                  style={{
                    transform: `translate(${joyOffset.x}px, ${joyOffset.y}px)`,
                  }}
                />
              </div>

              {/* Right touch action buttons */}
              <div className="pointer-events-auto absolute right-4 bottom-24 flex flex-col items-end gap-2.5">
                {hud.prompt && (
                  <button
                    onClick={onTriggerInteract}
                    className="flex h-11 items-center gap-1.5 rounded-md border border-[#e6a85c]/65 px-3.5 text-xs font-semibold text-[#f8ebd6]"
                    style={{ backgroundColor: 'rgba(20, 22, 16, 0.86)' }}
                  >
                    <Hand className="h-4 w-4 text-[#e6a85c]" />
                    <span>E</span>
                  </button>
                )}
                <div className="flex items-center gap-2.5">
                  <button
                    onClick={() => {
                      const next = !sprintHeld;
                      setSprintHeld(next);
                      onTouchSprint(next);
                    }}
                    aria-label="Yugurish"
                    className={`flex h-11 w-11 items-center justify-center rounded-full border text-xs font-semibold ${
                      sprintHeld
                        ? 'border-[#e6a85c] bg-[#e6a85c]/80 text-[#111511]'
                        : 'border-white/22 text-[#eef2ee]'
                    }`}
                    style={!sprintHeld ? { backgroundColor: 'rgba(10, 15, 13, 0.65)' } : undefined}
                  >
                    <Wind className="h-4 w-4" />
                  </button>
                  <button
                    onClick={onTriggerJump}
                    aria-label="Sakrash"
                    className="flex h-11 w-11 items-center justify-center rounded-full border border-white/22 text-[#eef2ee] active:bg-white/20"
                    style={{ backgroundColor: 'rgba(10, 15, 13, 0.65)' }}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button
                    onClick={onTriggerPrimary}
                    aria-label="Urish yoki joylashtirish"
                    className="flex h-14 w-14 items-center justify-center rounded-full border border-[#e6a85c]/80 bg-[#e6a85c]/85 text-[#111511] active:bg-[#f0b974]"
                  >
                    {hud.buildMode ? (
                      <Hammer className="h-6 w-6" />
                    ) : hud.activeTool === 'bow' ? (
                      <Crosshair className="h-6 w-6" />
                    ) : (
                      <Axe className="h-6 w-6" />
                    )}
                  </button>
                </div>
              </div>
            </>
          )}

          {/* Unified Bottom Control Dock */}
          <div className="pointer-events-auto absolute bottom-3 left-1/2 flex w-[min(1040px,96vw)] -translate-x-1/2 flex-col items-center gap-1.5">
            {/* Compact desktop inventory strip */}
            <div className="hidden sm:flex flex-wrap items-center justify-center gap-x-3.5 gap-y-1 text-xs font-mono-num text-[#e6ece4] drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
              <span>Yog‘och: {hud.inventory.wood}</span>
              <span>Tosh: {hud.inventory.stone}</span>
              <span>Shox: {hud.inventory.stick}</span>
              <span>Meva: {hud.inventory.berry}</span>
              <span>Xom go‘sht: {hud.inventory.rawMeat}</span>
              <span>Pishgan: {hud.inventory.cookedMeat}</span>
              <span>Teri: {hud.inventory.pelt}</span>
              <span>O‘q: {hud.inventory.arrows}</span>
            </div>

            <div
              className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-white/14 px-1.5 py-1.5 sm:gap-1.5 sm:px-2"
              style={{ backgroundColor: 'rgba(10, 15, 13, 0.86)' }}
            >
              <HotbarBtn
                active={hud.activeTool === 'axe' && !hud.buildMode}
                hotkey="1"
                icon={<Axe className="h-3.5 w-3.5" />}
                label="Bolta"
                hideLabelMobile
                onClick={() => onSelectTool('axe')}
              />
              <HotbarBtn
                active={hud.activeTool === 'torch' && !hud.buildMode}
                hotkey="2"
                icon={<Flame className="h-3.5 w-3.5" />}
                label="Mash‘ala"
                hideLabelMobile
                onClick={() => onSelectTool('torch')}
              />
              <HotbarBtn
                active={hud.activeTool === 'berry' && !hud.buildMode}
                hotkey="3"
                icon={<Trees className="h-3.5 w-3.5" />}
                label={`Meva (${hud.inventory.berry})`}
                hideLabelMobile
                onClick={() => onSelectTool('berry')}
              />
              <HotbarBtn
                active={hud.activeTool === 'meat' && !hud.buildMode}
                hotkey="4"
                icon={<Utensils className="h-3.5 w-3.5" />}
                label={`Go‘sht (${hud.inventory.cookedMeat})`}
                hideLabelMobile
                onClick={() => onSelectTool('meat')}
              />
              <HotbarBtn
                active={hud.activeTool === 'bow' && !hud.buildMode}
                hotkey="5"
                icon={<Crosshair className="h-3.5 w-3.5" />}
                label={`Kamon (${hud.inventory.arrows})`}
                hideLabelMobile
                onClick={() => onSelectTool('bow')}
              />

              <div className="mx-0.5 h-5 w-px bg-white/14 shrink-0" />

              <HotbarBtn
                active={invOpen}
                hotkey="I"
                icon={<Backpack className="h-3.5 w-3.5" />}
                label="Sumka"
                onClick={() => toggleDrawer('inv')}
              />
              <HotbarBtn
                active={buildOpen || !!hud.buildMode}
                hotkey="B"
                icon={<Hammer className="h-3.5 w-3.5" />}
                label="Qurish"
                onClick={() => toggleDrawer('build')}
              />
              <HotbarBtn
                active={mpOpen}
                hotkey="M"
                icon={<Users className="h-3.5 w-3.5" />}
                label={hud.mp.status === 'online' ? `Tarmoq (${hud.mp.players.length})` : 'Tarmoq'}
                onClick={() => toggleDrawer('mp')}
              />
              <HotbarBtn
                active={gfxOpen}
                hotkey="H"
                icon={<Mountain className="h-3.5 w-3.5" />}
                label="Grafika"
                hideLabelMobile
                rightIcon={gfxOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
                onClick={() => toggleDrawer('gfx')}
              />

              <button
                onClick={() => onUpdateGraphics({ muted: !hud.graphics.muted })}
                aria-label={hud.graphics.muted ? 'Ovozni yoqish' : "Ovozni o'chirish"}
                className="cursor-pointer flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#dce3db] hover:bg-white/10"
              >
                {hud.graphics.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ================= GAME OVER ================= */}
      {hud.phase === 'dead' && (
        <div
          className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center p-8 text-center"
          style={{ backgroundColor: 'rgba(14, 10, 10, 0.78)' }}
        >
          <h2 className="font-display text-4xl font-bold text-[#f5ecea] md:text-5xl">Omon qola olmadingiz</h2>
          <p className="mt-3 text-sm text-[#d9c8c5]">
            Yashalgan kunlar: <span className="font-mono-num font-semibold text-white">{hud.day}</span>
            <span className="mx-2 opacity-50">·</span>
            Daraxtlar: <span className="font-mono-num font-semibold text-white">{hud.treesChopped}</span>
            <span className="mx-2 opacity-50">·</span>
            Bo‘rilar: <span className="font-mono-num font-semibold text-white">{hud.wolvesDefeated}</span>
            <span className="mx-2 opacity-50">·</span>
            Ayiqlar: <span className="font-mono-num font-semibold text-white">{hud.bearsDefeated}</span>
            <span className="mx-2 opacity-50">·</span>
            Kiyiklar: <span className="font-mono-num font-semibold text-white">{hud.deerHunted}</span>
          </p>
          <button
            onClick={onRestart}
            className="cursor-pointer mt-7 inline-flex items-center gap-2 rounded-md bg-[#e6a85c] px-6 py-3 text-sm font-semibold text-[#111511] transition-colors hover:bg-[#f0b974]"
          >
            <RotateCcw className="h-4 w-4" />
            Qayta boshlash
          </button>
        </div>
      )}
    </div>
  );
}

function VitalBar({
  icon,
  label,
  value,
  color,
  compact,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  color: string;
  compact?: boolean;
}) {
  return (
    <div className={`flex items-center gap-1.5 sm:gap-2 ${compact ? 'w-28' : 'w-44'}`}>
      {icon}
      {!compact && <span className="w-16 text-[11px] text-[#dce3db] whitespace-nowrap">{label}</span>}
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/12">
        <div
          className="h-full rounded-full transition-[width] duration-150"
          style={{ width: `${Math.max(0, Math.min(100, value))}%`, backgroundColor: color }}
        />
      </div>
      <span className="w-6 text-right font-mono-num text-[10px] text-[#c8d0c7]">{value}</span>
    </div>
  );
}

function HotbarBtn({
  active,
  hotkey,
  icon,
  label,
  hideLabelMobile,
  rightIcon,
  onClick,
}: {
  active: boolean;
  hotkey: string;
  icon: React.ReactNode;
  label: string;
  hideLabelMobile?: boolean;
  rightIcon?: React.ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`cursor-pointer flex h-8 items-center gap-1.5 rounded-md px-2 sm:px-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
        active
          ? 'bg-[#e6a85c] text-[#111511]'
          : 'text-[#e2e8e0] hover:bg-white/10'
      }`}
    >
      <span className={`hidden sm:inline font-mono-num text-[10px] ${active ? 'text-[#2c2012]' : 'text-[#9aa59a]'}`}>
        {hotkey}
      </span>
      {icon}
      <span className={hideLabelMobile ? 'hidden sm:inline' : ''}>{label}</span>
      {rightIcon}
    </button>
  );
}

function SliderField({
  label,
  valueLabel,
  min,
  max,
  step,
  value,
  onChange,
}: {
  label: string;
  valueLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="flex flex-col gap-1.5 text-[11px] text-[#cbd3ca]">
      <span className="flex items-center justify-between gap-2">
        <span className="truncate">{label}</span>
        <span className="font-mono-num text-[#e6a85c]">{valueLabel}</span>
      </span>
      <input
        type="range"
        className="forest-slider w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </label>
  );
}

function ToggleBtn({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`cursor-pointer rounded px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
        active
          ? 'border border-[#e6a85c]/60 bg-[#e6a85c]/18 text-[#f6dec0]'
          : 'border border-white/10 bg-white/4 text-[#9ea89e] hover:bg-white/10'
      }`}
    >
      {label}
    </button>
  );
}
