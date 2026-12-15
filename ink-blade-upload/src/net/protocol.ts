/**
 * 前后端共用在线 1V1 PvP WebSocket 通信协议
 * 客户端只发送原始输入指令（FighterInputCommand）与渲染参考帧号（renderedServerTick），
 * 绝不发送任何客户端命中判定或伤害结果，所有核心战斗结算由服务端权威完成。
 */

import type { FighterId, FighterInputCommand, WorldSnapshot } from '../core/types';

export type RoomStatus = 'waiting' | 'playing' | 'pausedDisconnect' | 'finished';

export interface RoomPlayerInfo {
  playerId: string;
  name: string;
  seat: FighterId;
  connected: boolean;
  rttMs: number;
  rematchReady: boolean;
}

export type ClientMessage =
  | { type: 'hello'; playerName?: string }
  | { type: 'createRoom'; playerName?: string }
  | { type: 'joinRoom'; roomCode: string; playerName?: string }
  | { type: 'quickMatch'; playerName?: string }
  | { type: 'reconnect'; roomCode: string; playerId: string }
  | { type: 'leaveRoom' }
  | {
      type: 'input';
      input: FighterInputCommand;
      clientTimeMs: number;
      /** 客户端发出此输入时画面正在渲染的服务端权威 tick，用于服务端受限延迟补偿 */
      renderedServerTick: number;
    }
  | { type: 'rematch' }
  | { type: 'ping'; clientTimeMs: number };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; serverTimeMs: number }
  | {
      type: 'roomJoined';
      roomCode: string;
      seat: FighterId;
      playerId: string;
      players: RoomPlayerInfo[];
      status: RoomStatus;
    }
  | {
      type: 'roomUpdate';
      roomCode: string;
      players: RoomPlayerInfo[];
      status: RoomStatus;
      disconnectGraceSec?: number;
      notice?: string;
    }
  | {
      type: 'snapshot';
      snapshot: WorldSnapshot;
      ackSequence: Record<FighterId, number>;
      serverTimeMs: number;
    }
  | { type: 'pong'; clientTimeMs: number; serverTimeMs: number }
  | {
      type: 'opponentDisconnected';
      seat: FighterId;
      graceSec: number;
      reason: string;
    }
  | { type: 'opponentReconnected'; seat: FighterId }
  | { type: 'leftRoom' }
  | { type: 'error'; code: string; message: string };

export function sanitizeFighterInput(raw: Partial<FighterInputCommand> | undefined): FighterInputCommand {
  const num = (val: unknown, fallback = 0): number =>
    typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  const clampAxis = (v: number) => Math.max(-1, Math.min(1, v));

  return {
    sequence: Math.max(0, Math.floor(num(raw?.sequence, 0))),
    moveForward: clampAxis(num(raw?.moveForward, 0)),
    moveRight: clampAxis(num(raw?.moveRight, 0)),
    sprint: Boolean(raw?.sprint),
    cameraYaw: num(raw?.cameraYaw, Math.PI),
    lockedOn: Boolean(raw?.lockedOn),
    lightAttackPressed: Boolean(raw?.lightAttackPressed),
    heavyAttackHeld: Boolean(raw?.heavyAttackHeld),
    parryPressed: Boolean(raw?.parryPressed),
    blockHeld: Boolean(raw?.blockHeld),
    dodgePressed: Boolean(raw?.dodgePressed),
  };
}

export function sanitizePlayerName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, 14);
  return trimmed.length > 0 ? trimmed : fallback;
}
