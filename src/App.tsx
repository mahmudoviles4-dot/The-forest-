/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import { GameHud } from './components/GameHud';
import { ForestGameEngine } from './game/engine';
import { DEFAULT_GRAPHICS, type HudSnapshot } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  pointerLocked: false,
  day: 1,
  bestDays: 1,
  timeOfDay: 0.38,
  health: 100,
  hunger: 92,
  thirst: 94,
  stamina: 100,
  warmth: 88,
  activeTool: 'axe',
  buildMode: null,
  inventory: { wood: 2, stone: 1, stick: 2, berry: 2, rawMeat: 0, cookedMeat: 0, pelt: 0, arrows: 10 },
  treesChopped: 0,
  wolvesDefeated: 0,
  bearsDefeated: 0,
  deerHunted: 0,
  prompt: null,
  toast: null,
  hurtFlash: 0,
  objective: "Yog'och yig'ing va boshpana quring [B]",
  graphics: { ...DEFAULT_GRAPHICS },
  wolfWarning: false,
  bearWarning: false,
  crouching: false,
  nearFire: false,
  isNight: false,
  isSoftwareGl: false,
  intro: {
    stage: 'plane',
    fadeBlack: 0,
    caption: '',
    blink: 0,
  },
  mp: {
    status: 'offline',
    roomId: 'asosiy',
    selfId: null,
    players: [],
    chat: [],
  },
  statsInfo: { instancedCount: 0, drawCalls: 0, subdivTriangles: 0 },
};

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ForestGameEngine | null>(null);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [webglError, setWebglError] = useState<string | null>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    try {
      const engine = new ForestGameEngine(el, (snap) => {
        setHud(snap);
      });
      engineRef.current = engine;
    } catch (err) {
      setWebglError(
        err instanceof Error ? err.message : 'WebGL ishga tushirishda xatolik yuz berdi.',
      );
    }

    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-[#0b1110]"
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Dedicated isolated WebGL canvas container */}
      <div ref={mountRef} className="h-full w-full" />

      {webglError ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b1110] p-8 text-center">
          <h1 className="font-display text-2xl font-bold text-[#f0f3ee]">3D muhit yuklanmadi</h1>
          <p className="mt-2 max-w-md text-sm text-[#b9c2b8]">{webglError}</p>
        </div>
      ) : (
        <GameHud
          hud={hud}
          onStart={(skip) => engineRef.current?.startGame(skip)}
          onSkipIntro={() => engineRef.current?.skipIntro()}
          onRestart={() => engineRef.current?.restartGame()}
          onSelectTool={(t) => engineRef.current?.setTool(t)}
          onSelectBuild={(b) => engineRef.current?.setBuildMode(b)}
          onUpdateGraphics={(p) => engineRef.current?.updateGraphics(p)}
          onSetTimeOfDay={(t) => engineRef.current?.setTimeOfDay(t)}
          onUseItem={(k) => engineRef.current?.useInventoryItem(k)}
          onDropItem={(k) => engineRef.current?.dropInventoryItem(k)}
          onCraftArrows={() => engineRef.current?.craftArrows()}
          onReleasePointerLock={() => engineRef.current?.releasePointerLock()}
          onConnectMp={(room, name) => engineRef.current?.connectMultiplayer(room, name)}
          onDisconnectMp={() => engineRef.current?.disconnectMultiplayer()}
          onSendChat={(text) => engineRef.current?.sendChat(text)}
          onTouchMove={(x, y) => engineRef.current?.setTouchMove(x, y)}
          onTouchLook={(dx, dy) => engineRef.current?.applyTouchLook(dx, dy)}
          onTouchSprint={(s) => engineRef.current?.setTouchSprint(s)}
          onTriggerPrimary={() => engineRef.current?.triggerPrimary()}
          onTriggerInteract={() => engineRef.current?.triggerInteract()}
          onTriggerJump={() => engineRef.current?.triggerJump()}
        />
      )}
    </div>
  );
}
