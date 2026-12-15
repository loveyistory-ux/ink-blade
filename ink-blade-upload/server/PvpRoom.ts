/**
 * PvpRoom — 服务端权威 1V1 对战房间
 *
 * 职责：
 * - 运行无渲染依赖的权威 WorldSimulation（固定 60Hz 逻辑步进）
 * - 仅接收双方清洗后的输入指令（FighterInputCommand）与渲染参考帧号（renderedServerTick）
 * - 执行受限服务端空间延迟补偿（最高 150ms）与事件无丢失 30Hz 快照广播
 * - 处理断线暂停、重连宽限倒计时、断线重连恢复与超时判负
 */

import type { WebSocket } from 'ws';
import { GAME_CONFIG } from '../src/config/gameConfig';
import { FixedTimestepLoop } from '../src/core/fixedLoop';
import type { CombatEvent, FighterId, FighterInputCommand } from '../src/core/types';
import {
  type RoomPlayerInfo,
  type RoomStatus,
  type ServerMessage,
} from '../src/net/protocol';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

export interface SeatSlot {
  playerId: string;
  name: string;
  seat: FighterId;
  socket: WebSocket | null;
  connected: boolean;
  rttMs: number;
  rematchReady: boolean;
  latestInput: FighterInputCommand;
  ackSequence: number;
  latchedLight: boolean;
  latchedParry: boolean;
  latchedDodge: boolean;
  lastRenderedServerTick: number;
}

export interface PvpRoomOptions {
  roomCode: string;
  disconnectGraceSec?: number;
  skipIntro?: boolean;
  onEmpty?: (roomCode: string) => void;
}

export class PvpRoom {
  public readonly roomCode: string;
  public readonly simulation: WorldSimulation;

  private readonly seats: Partial<Record<FighterId, SeatSlot>> = {};
  private readonly fixedLoop = new FixedTimestepLoop();
  private readonly disconnectGraceSec: number;
  private readonly onEmpty?: (roomCode: string) => void;

  private status: RoomStatus = 'waiting';
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private disconnectTimer: ReturnType<typeof setInterval> | null = null;
  private disconnectRemainingSec = 0;
  private disconnectedSeat: FighterId | null = null;

  private lastStepTimestampMs = 0;
  private ticksSinceBroadcast = 0;
  private pendingBroadcastEvents: CombatEvent[] = [];

  constructor(options: PvpRoomOptions) {
    this.roomCode = options.roomCode;
    this.disconnectGraceSec = options.disconnectGraceSec ?? 10;
    this.onEmpty = options.onEmpty;
    this.simulation = new WorldSimulation({
      manualOpponent: true,
      skipIntro: options.skipIntro ?? false,
      botMode: 'idle',
    });
  }

  getStatus(): RoomStatus {
    return this.status;
  }

  hasOpenSeat(): boolean {
    return !this.seats.player || !this.seats.opponent;
  }

  isEmpty(): boolean {
    const pConn = this.seats.player?.connected ?? false;
    const oConn = this.seats.opponent?.connected ?? false;
    return !pConn && !oConn;
  }

  getPlayerSeat(playerId: string): FighterId | null {
    if (this.seats.player?.playerId === playerId) return 'player';
    if (this.seats.opponent?.playerId === playerId) return 'opponent';
    return null;
  }

  getPlayersInfo(): RoomPlayerInfo[] {
    const list: RoomPlayerInfo[] = [];
    (['player', 'opponent'] as const).forEach((seat) => {
      const slot = this.seats[seat];
      if (slot) {
        list.push({
          playerId: slot.playerId,
          name: slot.name,
          seat: slot.seat,
          connected: slot.connected,
          rttMs: slot.rttMs,
          rematchReady: slot.rematchReady,
        });
      }
    });
    return list;
  }

  /**
   * 玩家加入房间（优先坐 player 墨客，其次坐 opponent 霜刃；坐满自动开战）
   */
  addPlayer(playerId: string, name: string, socket: WebSocket): FighterId | null {
    const seat: FighterId | null = !this.seats.player
      ? 'player'
      : !this.seats.opponent
        ? 'opponent'
        : null;
    if (!seat) return null;

    const defaultYaw = seat === 'player' ? Math.PI : 0;
    this.seats[seat] = {
      playerId,
      name,
      seat,
      socket,
      connected: true,
      rttMs: 0,
      rematchReady: false,
      latestInput: createNeutralInput(defaultYaw),
      ackSequence: 0,
      latchedLight: false,
      latchedParry: false,
      latchedDodge: false,
      lastRenderedServerTick: 0,
    };

    this.simulation.setFighterDisplayName(seat, name);

    this.sendToSocket(socket, {
      type: 'roomJoined',
      roomCode: this.roomCode,
      seat,
      playerId,
      players: this.getPlayersInfo(),
      status: this.seats.player && this.seats.opponent ? 'playing' : 'waiting',
    });

    if (this.seats.player && this.seats.opponent) {
      this.startMatch();
    } else {
      this.broadcastRoomUpdate('等待对手加入房间…');
    }

    return seat;
  }

  /**
   * 断线宽限期内凭 roomCode + playerId 重连恢复对战
   */
  reconnectPlayer(playerId: string, socket: WebSocket): FighterId | null {
    const seat = this.getPlayerSeat(playerId);
    if (!seat) return null;
    const slot = this.seats[seat];
    if (!slot) return null;

    slot.socket = socket;
    slot.connected = true;

    if (this.disconnectedSeat === seat) {
      this.clearDisconnectTimer();
      this.disconnectedSeat = null;
      this.disconnectRemainingSec = 0;

      if (this.simulation.getSnapshot().match.phase !== 'matchOver') {
        this.status = 'playing';
        this.startLoop();
      } else {
        this.status = 'finished';
      }

      this.sendToSocket(socket, {
        type: 'roomJoined',
        roomCode: this.roomCode,
        seat,
        playerId,
        players: this.getPlayersInfo(),
        status: this.status,
      });

      this.broadcast({ type: 'opponentReconnected', seat });
      this.broadcastRoomUpdate(`${slot.name} 已重连，继续交锋！`);
      this.broadcastSnapshot();
      return seat;
    }

    this.sendToSocket(socket, {
      type: 'roomJoined',
      roomCode: this.roomCode,
      seat,
      playerId,
      players: this.getPlayersInfo(),
      status: this.status,
    });
    this.broadcastSnapshot();
    return seat;
  }

  /**
   * 接收客户端原始输入指令（锁存边沿按键 + 写入服务端延迟补偿参考帧号）
   */
  handleInput(
    playerId: string,
    input: FighterInputCommand,
    renderedServerTick: number
  ): void {
    const seat = this.getPlayerSeat(playerId);
    if (!seat) return;
    const slot = this.seats[seat];
    if (!slot || !slot.connected) return;

    slot.latestInput = input;
    if (input.sequence > slot.ackSequence) {
      slot.ackSequence = input.sequence;
    }

    // 锁存边沿脉冲直到下一次 60Hz 仿真消费，避免网络抖动导致丢招
    slot.latchedLight = slot.latchedLight || input.lightAttackPressed;
    slot.latchedParry = slot.latchedParry || input.parryPressed;
    slot.latchedDodge = slot.latchedDodge || input.dodgePressed;

    if (Number.isFinite(renderedServerTick) && renderedServerTick > 0) {
      slot.lastRenderedServerTick = Math.floor(renderedServerTick);
    }
  }

  updateRtt(playerId: string, rttMs: number): void {
    const seat = this.getPlayerSeat(playerId);
    if (!seat) return;
    const slot = this.seats[seat];
    if (slot) {
      slot.rttMs = Math.max(0, Math.round(rttMs));
    }
  }

  handleRematch(playerId: string): void {
    const seat = this.getPlayerSeat(playerId);
    if (!seat) return;
    const slot = this.seats[seat];
    if (!slot) return;
    if (this.simulation.getSnapshot().match.phase !== 'matchOver') return;

    slot.rematchReady = true;

    const p = this.seats.player;
    const o = this.seats.opponent;
    if (p && o && p.connected && o.connected && p.rematchReady && o.rematchReady) {
      p.rematchReady = false;
      o.rematchReady = false;
      this.startMatch();
    } else {
      this.broadcastRoomUpdate(`${slot.name} 已准备再来一局，等待对手确认…`);
    }
  }

  /**
   * 玩家主动离开房间（对局中离开立即判对手胜；等待中离开若房间空则销毁）
   */
  handleLeave(playerId: string): void {
    const seat = this.getPlayerSeat(playerId);
    if (!seat) return;
    const leavingSlot = this.seats[seat];
    if (leavingSlot?.socket) {
      this.sendToSocket(leavingSlot.socket, { type: 'leftRoom' });
    }

    if (this.status === 'playing' || this.status === 'pausedDisconnect') {
      const otherSeat: FighterId = seat === 'player' ? 'opponent' : 'player';
      const otherSlot = this.seats[otherSeat];
      if (leavingSlot) {
        leavingSlot.connected = false;
        leavingSlot.socket = null;
      }
      this.clearDisconnectTimer();
      this.stopLoop();

      if (otherSlot && otherSlot.connected) {
        this.simulation.awardForfeitVictory(otherSeat, '对手退出房间');
        this.status = 'finished';
        this.broadcastSnapshot();
        this.broadcastRoomUpdate('对手已退出房间，本局判胜');
      }
    } else {
      delete this.seats[seat];
      this.broadcastRoomUpdate('对方已离开房间');
    }

    if (this.isEmpty()) {
      this.dispose();
      this.onEmpty?.(this.roomCode);
    }
  }

  /**
   * 玩家异常断线处理：
   * - 等待态：直接释放座位
   * - 交锋态：立即暂停对局，进入重连宽限倒计时，超时自动判对手胜
   */
  handleDisconnect(playerId: string, reason = '网络连接断开'): void {
    const seat = this.getPlayerSeat(playerId);
    if (!seat) return;
    const slot = this.seats[seat];
    if (!slot) return;

    slot.connected = false;
    slot.socket = null;

    if (this.isEmpty()) {
      this.dispose();
      this.onEmpty?.(this.roomCode);
      return;
    }

    if (this.status === 'waiting') {
      delete this.seats[seat];
      this.broadcastRoomUpdate('房客已断开，继续等待对手加入…');
      return;
    }

    if (this.status === 'finished') {
      this.broadcastRoomUpdate(`${slot.name} 已离线`);
      return;
    }

    // 对局进行中发生断线：暂停仿真并开启重连宽限倒计时
    this.stopLoop();
    this.status = 'pausedDisconnect';
    this.disconnectedSeat = seat;
    this.disconnectRemainingSec = this.disconnectGraceSec;

    const otherSeat: FighterId = seat === 'player' ? 'opponent' : 'player';
    const otherSlot = this.seats[otherSeat];
    if (otherSlot?.socket) {
      this.sendToSocket(otherSlot.socket, {
        type: 'opponentDisconnected',
        seat,
        graceSec: this.disconnectGraceSec,
        reason,
      });
    }
    this.broadcastRoomUpdate(`${slot.name} 已断线，等待重连…`, this.disconnectRemainingSec);

    this.clearDisconnectTimer();
    this.disconnectTimer = setInterval(() => {
      this.disconnectRemainingSec = Math.max(0, this.disconnectRemainingSec - 1);
      if (this.disconnectRemainingSec <= 0) {
        this.clearDisconnectTimer();
        if (this.disconnectedSeat === seat && this.status === 'pausedDisconnect') {
          this.simulation.awardForfeitVictory(otherSeat, '对手断线超时判负');
          this.status = 'finished';
          this.disconnectedSeat = null;
          this.broadcastSnapshot();
          this.broadcastRoomUpdate('对手断线超时，我方获胜');
        }
      } else {
        this.broadcastRoomUpdate(
          `${slot.name} 已断线，等待重连 (${this.disconnectRemainingSec}s)…`,
          this.disconnectRemainingSec
        );
      }
    }, 1000);
  }

  private startMatch(): void {
    this.clearDisconnectTimer();
    this.disconnectedSeat = null;
    this.simulation.reset();
    if (this.seats.player) {
      this.simulation.setFighterDisplayName('player', this.seats.player.name);
      this.seats.player.rematchReady = false;
    }
    if (this.seats.opponent) {
      this.simulation.setFighterDisplayName('opponent', this.seats.opponent.name);
      this.seats.opponent.rematchReady = false;
    }
    this.fixedLoop.reset();
    this.pendingBroadcastEvents = [];
    this.ticksSinceBroadcast = 0;
    this.status = 'playing';

    this.broadcastRoomUpdate('双方就位，进入水墨擂台！');
    this.broadcastSnapshot();
    this.startLoop();
  }

  private startLoop(): void {
    if (this.tickInterval) return;
    this.lastStepTimestampMs = Date.now();
    this.tickInterval = setInterval(() => this.onIntervalTick(), 8);
  }

  private stopLoop(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  private clearDisconnectTimer(): void {
    if (this.disconnectTimer) {
      clearInterval(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  private onIntervalTick(): void {
    if (this.status !== 'playing') return;

    const now = Date.now();
    const dtSec = Math.min((now - this.lastStepTimestampMs) / 1000, 0.1);
    this.lastStepTimestampMs = now;

    this.fixedLoop.advance(dtSec, (fixedDt) => {
      this.stepAuthoritativeTick(fixedDt);
    });
  }

  /**
   * 推进一帧服务端权威逻辑步（也可供自动化测试直接驱动）
   */
  stepAuthoritativeTick(fixedDt: number = GAME_CONFIG.simulation.fixedDt): void {
    const currentTick = this.simulation.getSnapshot().tick;

    (['player', 'opponent'] as const).forEach((seat) => {
      const slot = this.seats[seat];
      if (!slot) return;

      // 计算受限延迟补偿回溯帧数（仅基于该玩家实际渲染看到的权威 tick）
      const rewindTicks =
        slot.lastRenderedServerTick > 0
          ? Math.max(0, currentTick - slot.lastRenderedServerTick)
          : 0;
      this.simulation.setLagCompRewindTicks(seat, rewindTicks);

      const cmd: FighterInputCommand = {
        ...slot.latestInput,
        lightAttackPressed: slot.latchedLight,
        parryPressed: slot.latchedParry,
        dodgePressed: slot.latchedDodge,
      };
      slot.latchedLight = false;
      slot.latchedParry = false;
      slot.latchedDodge = false;

      this.simulation.setInput(seat, cmd);
    });

    const snap = this.simulation.step(fixedDt);
    if (snap.events.length > 0) {
      this.pendingBroadcastEvents.push(...snap.events);
    }

    this.ticksSinceBroadcast += 1;

    const hasHighPriorityEvent = snap.events.some(
      (e) =>
        e.type === 'parrySuccess' ||
        e.type === 'guardBreak' ||
        e.type === 'blueBreakBlock' ||
        e.type === 'whiteHit' ||
        e.type === 'blueHit' ||
        e.type === 'roundEnd' ||
        e.type === 'matchEnd'
    );

    if (snap.match.phase === 'matchOver') {
      this.status = 'finished';
      this.stopLoop();
      this.broadcastSnapshot();
      this.broadcastRoomUpdate('本场胜负已分，可点击「再来一局」');
      return;
    }

    // 常规 30Hz（每 2 tick）广播一次，命中/振刀/破防等关键事件立即广播降低体感延迟
    if (this.ticksSinceBroadcast >= 2 || hasHighPriorityEvent) {
      this.ticksSinceBroadcast = 0;
      this.broadcastSnapshot();
    }
  }

  private broadcastSnapshot(): void {
    const snap = this.simulation.exportAuthoritativeSnapshot();
    snap.events = this.pendingBroadcastEvents;
    this.pendingBroadcastEvents = [];

    const msg: ServerMessage = {
      type: 'snapshot',
      snapshot: snap,
      ackSequence: {
        player: this.seats.player?.ackSequence ?? 0,
        opponent: this.seats.opponent?.ackSequence ?? 0,
      },
      serverTimeMs: Date.now(),
    };
    this.broadcast(msg);
  }

  private broadcastRoomUpdate(notice?: string, disconnectGraceSec?: number): void {
    this.broadcast({
      type: 'roomUpdate',
      roomCode: this.roomCode,
      players: this.getPlayersInfo(),
      status: this.status,
      disconnectGraceSec,
      notice,
    });
  }

  private broadcast(message: ServerMessage): void {
    (['player', 'opponent'] as const).forEach((seat) => {
      const sock = this.seats[seat]?.socket;
      if (sock) {
        this.sendToSocket(sock, message);
      }
    });
  }

  private sendToSocket(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(message));
    }
  }

  dispose(): void {
    this.stopLoop();
    this.clearDisconnectTimer();
  }
}
