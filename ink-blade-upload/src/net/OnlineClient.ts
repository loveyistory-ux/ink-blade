/**
 * OnlineClient — 浏览器端 WebSocket 联机客户端（实现 NetworkSyncAdapter）
 *
 * 特性：
 * - 连接管理、1V1 房间创建/加入/快速匹配、RTT 往返延迟测量
 * - 自动断线重连（凭 roomCode + playerId 在服务端宽限期内无缝恢复席位）
 * - 权威快照缓存插值（SnapshotBuffer）与无丢失战斗事件队列
 */

import type {
  CombatEvent,
  FighterId,
  FighterInputCommand,
  NetworkSyncAdapter,
  WorldSnapshot,
} from '../core/types';
import {
  type ClientMessage,
  type RoomPlayerInfo,
  type RoomStatus,
  type ServerMessage,
} from './protocol';
import { SnapshotBuffer, type SampledSnapshotPair } from './SnapshotBuffer';

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export interface OnlineStateView {
  connectionState: ConnectionState;
  serverUrl: string;
  playerId: string | null;
  playerName: string;
  roomCode: string | null;
  seat: FighterId | null;
  roomStatus: RoomStatus | null;
  players: RoomPlayerInfo[];
  rttMs: number;
  disconnectGraceSec: number | null;
  notice: string;
  errorMessage: string;
}

export interface OnlineClientCallbacks {
  onStateChange?: (view: OnlineStateView) => void;
  onRoomJoined?: (roomCode: string, seat: FighterId) => void;
  onLeftRoom?: () => void;
}

export function getDefaultWsUrl(): string {
  if (typeof window === 'undefined') return 'ws://127.0.0.1:8787';
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export class OnlineClient implements NetworkSyncAdapter {
  private readonly callbacks: OnlineClientCallbacks;
  public readonly snapshots = new SnapshotBuffer(45);

  private socket: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private manualDisconnect = false;

  private serverUrl = getDefaultWsUrl();
  private connectionState: ConnectionState = 'disconnected';
  private playerId: string | null = null;
  private playerName = `侠客_${Math.floor(1000 + Math.random() * 9000)}`;
  private roomCode: string | null = null;
  private seat: FighterId | null = null;
  private roomStatus: RoomStatus | null = null;
  private players: RoomPlayerInfo[] = [];
  private rttMs = 0;
  private disconnectGraceSec: number | null = null;
  private notice = '';
  private errorMessage = '';

  private pendingEvents: CombatEvent[] = [];
  private ackSequence: Record<FighterId, number> = { player: 0, opponent: 0 };
  private lastActionOnConnect: (() => void) | null = null;

  constructor(callbacks: OnlineClientCallbacks = {}) {
    this.callbacks = callbacks;
  }

  getStateView(): OnlineStateView {
    return {
      connectionState: this.connectionState,
      serverUrl: this.serverUrl,
      playerId: this.playerId,
      playerName: this.playerName,
      roomCode: this.roomCode,
      seat: this.seat,
      roomStatus: this.roomStatus,
      players: [...this.players],
      rttMs: this.rttMs,
      disconnectGraceSec: this.disconnectGraceSec,
      notice: this.notice,
      errorMessage: this.errorMessage,
    };
  }

  isInActiveRoom(): boolean {
    return this.roomCode !== null && this.seat !== null;
  }

  isPlayingMatch(): boolean {
    return this.isInActiveRoom() && (this.roomStatus === 'playing' || this.roomStatus === 'finished' || this.roomStatus === 'pausedDisconnect');
  }

  getLocalSeat(): FighterId {
    return this.seat ?? 'player';
  }

  setPlayerName(name: string): void {
    const clean = name.trim().slice(0, 14);
    if (clean.length > 0) {
      this.playerName = clean;
      this.emitState();
    }
  }

  /**
   * 连接到 WebSocket 服务端并执行后续入房动作
   */
  connectAndRun(url: string, playerName: string, action: () => void): void {
    const targetUrl = url.trim() || getDefaultWsUrl();
    this.setPlayerName(playerName);
    this.errorMessage = '';

    if (this.socket && this.socket.readyState === WebSocket.OPEN && this.serverUrl === targetUrl) {
      action();
      return;
    }

    this.manualDisconnect = false;
    this.serverUrl = targetUrl;
    this.lastActionOnConnect = action;
    this.openSocket(false);
  }

  createRoom(url: string, playerName: string): void {
    this.connectAndRun(url, playerName, () => {
      this.send({ type: 'createRoom', playerName: this.playerName });
    });
  }

  joinRoom(url: string, playerName: string, roomCode: string): void {
    const cleanCode = roomCode.trim().toUpperCase();
    if (!cleanCode) {
      this.errorMessage = '请输入 4 位房间号';
      this.emitState();
      return;
    }
    this.connectAndRun(url, playerName, () => {
      this.send({ type: 'joinRoom', roomCode: cleanCode, playerName: this.playerName });
    });
  }

  quickMatch(url: string, playerName: string): void {
    this.connectAndRun(url, playerName, () => {
      this.send({ type: 'quickMatch', playerName: this.playerName });
    });
  }

  leaveRoom(): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN && this.roomCode) {
      this.send({ type: 'leaveRoom' });
    }
    this.clearRoomLocalState();
    this.callbacks.onLeftRoom?.();
    this.emitState();
  }

  disconnect(): void {
    this.manualDisconnect = true;
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }
    this.connectionState = 'disconnected';
    this.clearRoomLocalState();
    this.emitState();
  }

  requestRematch(): void {
    if (!this.isInActiveRoom()) return;
    this.send({ type: 'rematch' });
  }

  /**
   * NetworkSyncAdapter 接口实现：向权威服务器发送输入指令
   */
  sendInput(_fighterId: FighterId, input: FighterInputCommand): void {
    this.sendPlayerInput(input, this.snapshots.getLatest()?.tick ?? 0);
  }

  sendPlayerInput(input: FighterInputCommand, renderedServerTick: number): void {
    if (!this.isInActiveRoom() || this.roomStatus !== 'playing') return;
    this.send({
      type: 'input',
      input,
      clientTimeMs: Date.now(),
      renderedServerTick,
    });
  }

  pollAuthoritativeSnapshot(): WorldSnapshot | null {
    return this.snapshots.getLatest();
  }

  sampleInterpolated(nowMs: number): SampledSnapshotPair | null {
    return this.snapshots.sample(nowMs);
  }

  consumeCombatEvents(): CombatEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const out = this.pendingEvents;
    this.pendingEvents = [];
    return out;
  }

  getAckSequence(seat: FighterId): number {
    return this.ackSequence[seat];
  }

  private openSocket(isReconnect: boolean): void {
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.onclose = null;
        this.socket.close();
      } catch {
        // ignore
      }
      this.socket = null;
    }

    this.connectionState = isReconnect ? 'reconnecting' : 'connecting';
    this.notice = isReconnect ? `连接中断，正在尝试第 ${this.reconnectAttempts} 次重连…` : '正在连接 PvP 服务端…';
    this.emitState();

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.serverUrl);
    } catch {
      this.connectionState = 'disconnected';
      this.errorMessage = `无法建立连接：${this.serverUrl}`;
      this.emitState();
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      this.connectionState = 'connected';
      this.reconnectAttempts = 0;
      this.errorMessage = '';
      this.notice = '已连接至权威 PvP 服务端';
      this.startPingLoop();

      if (isReconnect && this.roomCode && this.playerId) {
        this.send({ type: 'reconnect', roomCode: this.roomCode, playerId: this.playerId });
      } else {
        this.send({ type: 'hello', playerName: this.playerName });
        const pending = this.lastActionOnConnect;
        this.lastActionOnConnect = null;
        pending?.();
      }
      this.emitState();
    };

    ws.onmessage = (event) => {
      this.handleMessage(String(event.data));
    };

    ws.onerror = () => {
      if (this.connectionState === 'connecting') {
        this.errorMessage = '连接服务端失败，请确认已启动 npm run server (端口 8787)';
        this.emitState();
      }
    };

    ws.onclose = () => {
      this.stopPingLoop();
      this.socket = null;

      if (this.manualDisconnect) {
        this.connectionState = 'disconnected';
        this.emitState();
        return;
      }

      // 若正在有效对局房间内意外断线，自动在宽限期内尝试重连
      if (this.roomCode && this.playerId && this.reconnectAttempts < 4) {
        this.reconnectAttempts += 1;
        this.connectionState = 'reconnecting';
        this.notice = `网络波动，正在自动重连房间 ${this.roomCode} (${this.reconnectAttempts}/4)…`;
        this.emitState();
        this.reconnectTimer = setTimeout(() => {
          this.openSocket(true);
        }, 1200);
      } else {
        this.connectionState = 'disconnected';
        if (this.roomCode) {
          this.errorMessage = '与 PvP 服务端断开连接';
        }
        this.emitState();
      }
    };
  }

  private handleMessage(raw: string): void {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }

    switch (msg.type) {
      case 'welcome': {
        if (!this.roomCode) {
          this.playerId = msg.playerId;
        }
        this.emitState();
        break;
      }

      case 'pong': {
        const sample = Math.max(0, Date.now() - msg.clientTimeMs);
        this.rttMs = this.rttMs === 0 ? sample : Math.round(this.rttMs * 0.6 + sample * 0.4);
        this.emitState();
        break;
      }

      case 'roomJoined': {
        this.roomCode = msg.roomCode;
        this.seat = msg.seat;
        this.playerId = msg.playerId;
        this.players = msg.players;
        this.roomStatus = msg.status;
        this.disconnectGraceSec = null;
        this.errorMessage = '';
        this.snapshots.clear();
        this.pendingEvents = [];
        this.callbacks.onRoomJoined?.(msg.roomCode, msg.seat);
        this.emitState();
        break;
      }

      case 'roomUpdate': {
        this.players = msg.players;
        this.roomStatus = msg.status;
        this.disconnectGraceSec = msg.disconnectGraceSec ?? null;
        if (msg.notice) {
          this.notice = msg.notice;
        }
        this.emitState();
        break;
      }

      case 'snapshot': {
        this.ackSequence = msg.ackSequence;
        if (msg.snapshot.events && msg.snapshot.events.length > 0) {
          this.pendingEvents.push(...msg.snapshot.events);
        }
        this.snapshots.push(msg.snapshot, performance.now());
        break;
      }

      case 'opponentDisconnected': {
        this.roomStatus = 'pausedDisconnect';
        this.disconnectGraceSec = msg.graceSec;
        this.notice = `对手断线（${msg.reason}），等待重连 ${msg.graceSec}s…`;
        this.emitState();
        break;
      }

      case 'opponentReconnected': {
        this.roomStatus = 'playing';
        this.disconnectGraceSec = null;
        this.notice = '对手已重连，恢复交锋！';
        this.emitState();
        break;
      }

      case 'leftRoom': {
        this.clearRoomLocalState();
        this.callbacks.onLeftRoom?.();
        this.emitState();
        break;
      }

      case 'error': {
        this.errorMessage = msg.message;
        this.emitState();
        break;
      }
    }
  }

  private clearRoomLocalState(): void {
    this.roomCode = null;
    this.seat = null;
    this.roomStatus = null;
    this.players = [];
    this.disconnectGraceSec = null;
    this.snapshots.clear();
    this.pendingEvents = [];
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.send({ type: 'ping', clientTimeMs: Date.now() });
    this.pingTimer = setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.send({ type: 'ping', clientTimeMs: Date.now() });
      }
    }, 1500);
  }

  private stopPingLoop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopPingLoop();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private send(msg: ClientMessage): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(msg));
    }
  }

  private emitState(): void {
    this.callbacks.onStateChange?.(this.getStateView());
  }
}
