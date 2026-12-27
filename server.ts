import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { randomUUID } from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type ActiveTool = 'axe' | 'torch' | 'berry' | 'meat' | 'bow';
type BuildKind = 'campfire' | 'shelter' | 'palisade';

interface PlayerState {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  tool: ActiveTool;
  health: number;
  speed: number;
  lastSwingAt: number;
}

interface StructureRecord {
  id: string;
  kind: BuildKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  ownerId: string;
}

interface RoomState {
  id: string;
  players: Map<string, { ws: WebSocket; state: PlayerState; lastMsgAt: number; msgCount: number }>;
  choppedTreeIds: Set<number>;
  structures: StructureRecord[];
  createdAt: number;
}

const VALID_TOOLS = new Set<ActiveTool>(['axe', 'torch', 'berry', 'meat', 'bow']);
const VALID_BUILDS = new Set<BuildKind>(['campfire', 'shelter', 'palisade']);
const PLAYER_COLORS = ['#e6a85c', '#5eb5e0', '#8fd18b', '#e4675c', '#c39be8', '#f0c954'];
const MAX_ROOM_PLAYERS = 12;
const MAX_STRUCTURES_PER_ROOM = 120;

const rooms = new Map<string, RoomState>();

function sanitizeRoomId(raw: unknown): string {
  if (typeof raw !== 'string') return 'asosiy';
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24);
  return cleaned || 'asosiy';
}

function sanitizeName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\x00-\x1f\x7f<>]/g, '').trim().slice(0, 18);
  return cleaned || fallback;
}

function sanitizeChat(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160);
}

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function getOrCreateRoom(roomId: string): RoomState {
  let room = rooms.get(roomId);
  if (!room) {
    room = {
      id: roomId,
      players: new Map(),
      choppedTreeIds: new Set(),
      structures: [],
      createdAt: Date.now(),
    };
    rooms.set(roomId, room);
  }
  return room;
}

function broadcast(room: RoomState, payload: object, excludeId?: string) {
  const raw = JSON.stringify(payload);
  room.players.forEach((entry, pid) => {
    if (pid === excludeId) return;
    if (entry.ws.readyState === WebSocket.OPEN) {
      entry.ws.send(raw);
    }
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/rooms', (_req, res) => {
    const list: { id: string; count: number }[] = [];
    rooms.forEach((room) => {
      if (room.players.size > 0) {
        list.push({ id: room.id, count: room.players.size });
      }
    });
    res.json({ rooms: list });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 8 * 1024,
  });

  const aliveMap = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (ws) => {
    aliveMap.set(ws, true);
    ws.on('pong', () => aliveMap.set(ws, true));

    let joinedRoom: RoomState | null = null;
    let playerId: string | null = null;

    const sendSafe = (msg: object) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    };

    ws.on('message', (data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      // Join room
      if (msg.type === 'room:join') {
        if (joinedRoom && playerId) {
          // Idempotent leave of old room before joining new one
          joinedRoom.players.delete(playerId);
          broadcast(joinedRoom, { type: 'player:left', id: playerId });
          if (joinedRoom.players.size === 0) rooms.delete(joinedRoom.id);
        }

        const roomId = sanitizeRoomId(msg.roomId);
        const room = getOrCreateRoom(roomId);
        if (room.players.size >= MAX_ROOM_PLAYERS) {
          sendSafe({ type: 'error', message: "Xona to'lgan (maksimal 12 o'yinchi)." });
          return;
        }

        const id = randomUUID().slice(0, 12);
        const color = PLAYER_COLORS[room.players.size % PLAYER_COLORS.length];
        const name = sanitizeName(msg.name, `Omon ${room.players.size + 1}`);
        const state: PlayerState = {
          id,
          name,
          color,
          x: clampFinite(msg.x, -240, 240, -1.5),
          y: clampFinite(msg.y, -10, 80, 1.5),
          z: clampFinite(msg.z, -240, 240, 10),
          yaw: clampFinite(msg.yaw, -Math.PI * 4, Math.PI * 4, Math.PI),
          pitch: clampFinite(msg.pitch, -1.5, 1.5, 0),
          tool: VALID_TOOLS.has(msg.tool as ActiveTool) ? (msg.tool as ActiveTool) : 'axe',
          health: clampFinite(msg.health, 0, 100, 100),
          speed: 0,
          lastSwingAt: 0,
        };

        joinedRoom = room;
        playerId = id;
        room.players.set(id, { ws, state, lastMsgAt: Date.now(), msgCount: 0 });

        // Send initial room snapshot
        sendSafe({
          type: 'room:init',
          selfId: id,
          roomId,
          players: Array.from(room.players.values()).map((p) => p.state),
          choppedTreeIds: Array.from(room.choppedTreeIds),
          structures: room.structures,
        });

        broadcast(room, { type: 'player:joined', player: state }, id);
        return;
      }

      if (!joinedRoom || !playerId) return;
      const entry = joinedRoom.players.get(playerId);
      if (!entry) return;

      // Per-socket simple rate limiting (max ~45 messages/sec)
      const now = Date.now();
      if (now - entry.lastMsgAt > 1000) {
        entry.lastMsgAt = now;
        entry.msgCount = 0;
      }
      entry.msgCount++;
      if (entry.msgCount > 60) return;

      if (msg.type === 'player:move') {
        const s = entry.state;
        s.x = clampFinite(msg.x, -240, 240, s.x);
        s.y = clampFinite(msg.y, -10, 80, s.y);
        s.z = clampFinite(msg.z, -240, 240, s.z);
        s.yaw = clampFinite(msg.yaw, -Math.PI * 4, Math.PI * 4, s.yaw);
        s.pitch = clampFinite(msg.pitch, -1.5, 1.5, s.pitch);
        s.speed = clampFinite(msg.speed, 0, 20, 0);
        s.health = clampFinite(msg.health, 0, 100, s.health);
        if (VALID_TOOLS.has(msg.tool as ActiveTool)) {
          s.tool = msg.tool as ActiveTool;
        }
        broadcast(
          joinedRoom,
          {
            type: 'player:moved',
            id: playerId,
            x: s.x,
            y: s.y,
            z: s.z,
            yaw: s.yaw,
            pitch: s.pitch,
            tool: s.tool,
            speed: s.speed,
            health: s.health,
          },
          playerId,
        );
      } else if (msg.type === 'player:swing') {
        entry.state.lastSwingAt = now;
        broadcast(joinedRoom, { type: 'player:swung', id: playerId }, playerId);
      } else if (msg.type === 'tree:chopped') {
        const treeId = Number(msg.treeId);
        if (!Number.isInteger(treeId) || treeId < 0 || treeId > 100000) return;
        if (joinedRoom.choppedTreeIds.has(treeId)) return; // Idempotent
        joinedRoom.choppedTreeIds.add(treeId);
        broadcast(joinedRoom, {
          type: 'tree:chopped',
          treeId,
          dirX: clampFinite(msg.dirX, -1, 1, 1),
          dirZ: clampFinite(msg.dirZ, -1, 1, 0),
          byId: playerId,
        }, playerId);
      } else if (msg.type === 'structure:built') {
        if (!VALID_BUILDS.has(msg.kind as BuildKind)) return;
        if (joinedRoom.structures.length >= MAX_STRUCTURES_PER_ROOM) return;
        const structId = typeof msg.id === 'string' ? msg.id.slice(0, 32) : randomUUID().slice(0, 12);
        if (joinedRoom.structures.some((s) => s.id === structId)) return; // Idempotent
        const record: StructureRecord = {
          id: structId,
          kind: msg.kind as BuildKind,
          x: clampFinite(msg.x, -240, 240, 0),
          y: clampFinite(msg.y, -10, 80, 1),
          z: clampFinite(msg.z, -240, 240, 0),
          yaw: clampFinite(msg.yaw, -Math.PI * 4, Math.PI * 4, 0),
          ownerId: playerId,
        };
        joinedRoom.structures.push(record);
        broadcast(joinedRoom, { type: 'structure:built', structure: record }, playerId);
      } else if (msg.type === 'chat:send') {
        const text = sanitizeChat(msg.text);
        if (!text) return;
        broadcast(joinedRoom, {
          type: 'chat:message',
          id: randomUUID().slice(0, 10),
          fromId: playerId,
          fromName: entry.state.name,
          color: entry.state.color,
          text,
          ts: now,
        });
      }
    });

    ws.on('close', () => {
      if (joinedRoom && playerId) {
        joinedRoom.players.delete(playerId);
        broadcast(joinedRoom, { type: 'player:left', id: playerId });
        if (joinedRoom.players.size === 0 && Date.now() - joinedRoom.createdAt > 10000) {
          rooms.delete(joinedRoom.id);
        }
      }
    });
  });

  // Periodic keep-alive ping
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (aliveMap.get(ws) === false) {
        ws.terminate();
        return;
      }
      aliveMap.set(ws, false);
      ws.ping();
    });
  }, 25000);
  wss.on('close', () => clearInterval(interval));

  const isProd = process.env.NODE_ENV === 'production';
  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT) || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`O'RMON server running on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err);
  process.exit(1);
});
