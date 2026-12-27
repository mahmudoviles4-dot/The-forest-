import type { ActiveTool, BuildRecipeId } from './types';

export interface RemotePlayerState {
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
}

export interface RemoteStructure {
  id: string;
  kind: BuildRecipeId;
  x: number;
  y: number;
  z: number;
  yaw: number;
  ownerId: string;
}

export interface ChatMessage {
  id: string;
  fromId: string;
  fromName: string;
  color: string;
  text: string;
  ts: number;
}

export interface MultiplayerCallbacks {
  onStatus: (status: 'offline' | 'connecting' | 'online' | 'error', roomId: string, selfId: string | null) => void;
  onInit: (players: RemotePlayerState[], choppedTreeIds: number[], structures: RemoteStructure[]) => void;
  onPlayerJoined: (player: RemotePlayerState) => void;
  onPlayerMoved: (p: {
    id: string;
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    tool: ActiveTool;
    speed: number;
    health: number;
  }) => void;
  onPlayerSwung: (id: string) => void;
  onPlayerLeft: (id: string) => void;
  onTreeChopped: (treeId: number, dirX: number, dirZ: number) => void;
  onStructureBuilt: (s: RemoteStructure) => void;
  onChat: (msg: ChatMessage) => void;
  onError: (message: string) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private cb: MultiplayerCallbacks;
  private roomId = '';
  private playerName = '';
  private selfId: string | null = null;
  private reconnectTimer: number | null = null;
  private manualClose = false;
  private lastSendAt = 0;

  constructor(cb: MultiplayerCallbacks) {
    this.cb = cb;
  }

  connect(
    roomId: string,
    playerName: string,
    initialPose: { x: number; y: number; z: number; yaw: number; pitch: number; tool: ActiveTool; health: number },
  ) {
    this.manualClose = false;
    this.roomId = roomId.trim() || 'asosiy';
    this.playerName = playerName.trim() || 'Sayyoh';
    this.clearReconnect();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.cb.onStatus('connecting', this.roomId, null);

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        ws.send(
          JSON.stringify({
            type: 'room:join',
            roomId: this.roomId,
            name: this.playerName,
            ...initialPose,
          }),
        );
      });

      ws.addEventListener('message', (ev) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        switch (msg.type) {
          case 'room:init':
            this.selfId = String(msg.selfId ?? '');
            this.cb.onStatus('online', String(msg.roomId ?? this.roomId), this.selfId);
            this.cb.onInit(
              (msg.players as RemotePlayerState[]) || [],
              (msg.choppedTreeIds as number[]) || [],
              (msg.structures as RemoteStructure[]) || [],
            );
            break;
          case 'player:joined':
            if (msg.player) this.cb.onPlayerJoined(msg.player as RemotePlayerState);
            break;
          case 'player:moved':
            this.cb.onPlayerMoved(msg as unknown as Parameters<MultiplayerCallbacks['onPlayerMoved']>[0]);
            break;
          case 'player:swung':
            this.cb.onPlayerSwung(String(msg.id));
            break;
          case 'player:left':
            this.cb.onPlayerLeft(String(msg.id));
            break;
          case 'tree:chopped':
            this.cb.onTreeChopped(Number(msg.treeId), Number(msg.dirX) || 1, Number(msg.dirZ) || 0);
            break;
          case 'structure:built':
            if (msg.structure) this.cb.onStructureBuilt(msg.structure as RemoteStructure);
            break;
          case 'chat:message':
            this.cb.onChat(msg as unknown as ChatMessage);
            break;
          case 'error':
            this.cb.onError(String(msg.message || 'Xatolik yuz berdi.'));
            break;
        }
      });

      ws.addEventListener('close', () => {
        this.ws = null;
        this.selfId = null;
        if (this.manualClose) {
          this.cb.onStatus('offline', this.roomId, null);
        } else {
          this.cb.onStatus('error', this.roomId, null);
          this.reconnectTimer = window.setTimeout(() => {
            if (!this.manualClose) this.connect(this.roomId, this.playerName, initialPose);
          }, 3200);
        }
      });

      ws.addEventListener('error', () => {
        this.cb.onStatus('error', this.roomId, null);
      });
    } catch {
      this.cb.onStatus('error', this.roomId, null);
    }
  }

  disconnect() {
    this.manualClose = true;
    this.clearReconnect();
    this.ws?.close();
    this.ws = null;
    this.selfId = null;
    this.cb.onStatus('offline', '', null);
  }

  sendMove(state: {
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    tool: ActiveTool;
    speed: number;
    health: number;
  }) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (now - this.lastSendAt < 75) return; // ~13Hz smooth network tick
    this.lastSendAt = now;
    this.ws.send(JSON.stringify({ type: 'player:move', ...state }));
  }

  sendSwing() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'player:swing' }));
  }

  sendTreeChopped(treeId: number, dirX: number, dirZ: number) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'tree:chopped', treeId, dirX, dirZ }));
  }

  sendStructureBuilt(s: Omit<RemoteStructure, 'ownerId'>) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'structure:built', ...s }));
  }

  sendChat(text: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ type: 'chat:send', text }));
  }

  private clearReconnect() {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  getSelfId(): string | null {
    return this.selfId;
  }
}
