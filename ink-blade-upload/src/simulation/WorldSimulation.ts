/**
 * WorldSimulation — 无渲染依赖的权威仿真世界（第一阶段移动 + 第二阶段完整战斗系统）
 *
 * 管线顺序（每 1/60 秒固定步长）：
 * 1. MatchManager 推进赛程（开场提示 -> 交锋 -> 回合结算 -> 整场结算）
 * 2. 若未手动指定对手输入，由 BotController 生成符合玩家同套规则的对手输入指令
 * 3. CombatController 推进双角色战斗状态机、体力/架势、以及几何与帧窗口命中判定
 * 4. PlayerController 推进允许自由/慢步移动角色的三维平面运动与转向
 * 5. ArenaBounds 执行双角色碰撞分离与圆形青石擂台边界约束
 * 6. MatchManager 检查本帧是否产生击倒或时间耗尽，更新比分与胜负状态
 */

import { GAME_CONFIG } from '../config/gameConfig';
import { clamp, type Vec2XZ } from '../core/math';
import {
  cloneWorldSnapshot,
  type BotMode,
  type CombatEvent,
  type FighterId,
  type FighterInputCommand,
  type FighterState,
  type WorldSnapshot,
} from '../core/types';

interface PositionHistoryEntry {
  tick: number;
  positions: Record<FighterId, Vec2XZ>;
}

const MAX_HISTORY_TICKS = 24;
/** 服务端延迟补偿上限：9 tick = 150ms，兼顾高延迟命中手感与低延迟玩家公平性 */
export const MAX_LAG_COMP_TICKS = 9;
import { constrainFighterToArena, resolveFighterSeparation } from './ArenaBounds';
import { BotController } from './BotController';
import { CombatController } from './CombatController';
import { MatchManager } from './MatchManager';
import { PlayerController } from './PlayerController';

export interface WorldSimulationOptions {
  botMode?: BotMode;
  skipIntro?: boolean;
  manualOpponent?: boolean;
}

export function createNeutralInput(cameraYaw = Math.PI): FighterInputCommand {
  return {
    sequence: 0,
    moveForward: 0,
    moveRight: 0,
    sprint: false,
    cameraYaw,
    lockedOn: false,
    lightAttackPressed: false,
    heavyAttackHeld: false,
    parryPressed: false,
    blockHeld: false,
    dodgePressed: false,
  };
}

export class WorldSimulation {
  private readonly playerController = new PlayerController();
  public readonly combat = new CombatController();
  public readonly matchManager = new MatchManager();
  public readonly bot = new BotController();

  private currentSnapshot: WorldSnapshot;
  private previousSnapshot: WorldSnapshot;
  private pendingInputs: Record<FighterId, FighterInputCommand>;
  private manualOpponent: boolean;
  private skipIntroDefault: boolean;
  private readonly positionHistory: PositionHistoryEntry[] = [];
  private lagCompRewindTicks: Record<FighterId, number> = { player: 0, opponent: 0 };
  private customNames: Record<FighterId, string> = { player: '墨客', opponent: '霜刃' };

  constructor(options: WorldSimulationOptions = {}) {
    this.manualOpponent = options.manualOpponent ?? false;
    this.skipIntroDefault = options.skipIntro ?? false;

    const initialBotMode: BotMode = options.botMode ?? 'duel';
    this.currentSnapshot = this.createInitialSnapshot(initialBotMode, this.skipIntroDefault);
    this.previousSnapshot = cloneWorldSnapshot(this.currentSnapshot);
    this.pendingInputs = {
      player: createNeutralInput(Math.PI),
      opponent: createNeutralInput(0),
    };
  }

  private createFighter(id: FighterId): FighterState {
    const offsetZ = GAME_CONFIG.arena.spawnOffsetZ;
    const isPlayer = id === 'player';

    return {
      id,
      displayName: this.customNames[id],
      position: { x: 0, z: isPlayer ? offsetZ : -offsetZ },
      velocity: { x: 0, z: 0 },
      facing: isPlayer ? Math.PI : 0,
      speed: 0,
      localForwardSpeed: 0,
      localRightSpeed: 0,
      turnRate: 0,
      locomotion: 'idle',
      lockedTargetId: isPlayer ? null : 'player',
      radius: GAME_CONFIG.movement.actorRadius,
      nearBoundary: false,

      health: GAME_CONFIG.combat.maxHealth,
      maxHealth: GAME_CONFIG.combat.maxHealth,
      stamina: GAME_CONFIG.combat.stamina.max,
      maxStamina: GAME_CONFIG.combat.stamina.max,
      staminaRegenDelay: 0,
      posture: GAME_CONFIG.combat.posture.max,
      maxPosture: GAME_CONFIG.combat.posture.max,
      postureRegenDelay: 0,

      combatPhase: 'neutral',
      phaseTime: 0,
      phaseDuration: 0,
      attackSubPhase: 'none',
      attackHasResolvedHit: false,
      hasHyperArmor: false,
      chargeRatio: 0,
      chargeReady: false,
      comboStep: 0,
      comboWindowRemaining: 0,
      comboQueued: false,
      dodgeCooldown: 0,
      isDodgeInvincible: false,
      dodgeDir: { x: 0, z: isPlayer ? 1 : -1 },
      impulseDir: { x: 0, z: 0 },
      impulseSpeed: 0,
      stunImmunityTimer: 0,
      bufferedAction: 'none',
      bufferedActionTimer: 0,
    };
  }

  private createInitialSnapshot(botMode: BotMode, skipIntro: boolean): WorldSnapshot {
    return {
      tick: 0,
      simTime: 0,
      botMode,
      match: this.matchManager.createInitialMatchState(skipIntro),
      fighters: {
        player: this.createFighter('player'),
        opponent: this.createFighter('opponent'),
      },
      events: [],
    };
  }

  reset(options?: { skipIntro?: boolean; botMode?: BotMode }): void {
    const mode = options?.botMode ?? this.currentSnapshot.botMode;
    const skipIntro = options?.skipIntro ?? this.skipIntroDefault;
    this.bot.reset();
    this.positionHistory.length = 0;
    this.lagCompRewindTicks = { player: 0, opponent: 0 };
    this.currentSnapshot = this.createInitialSnapshot(mode, skipIntro);
    this.previousSnapshot = cloneWorldSnapshot(this.currentSnapshot);
    this.pendingInputs = {
      player: createNeutralInput(Math.PI),
      opponent: createNeutralInput(0),
    };
  }

  setFighterDisplayName(fighterId: FighterId, name: string): void {
    this.customNames[fighterId] = name;
    this.currentSnapshot.fighters[fighterId].displayName = name;
    this.previousSnapshot.fighters[fighterId].displayName = name;
  }

  setLagCompRewindTicks(attackerId: FighterId, rewindTicks: number): void {
    this.lagCompRewindTicks[attackerId] = clamp(Math.round(rewindTicks), 0, MAX_LAG_COMP_TICKS);
  }

  private resolveLagCompPosition(attackerId: FighterId, defenderId: FighterId): Vec2XZ | null {
    const rewind = this.lagCompRewindTicks[attackerId];
    if (rewind <= 0 || this.positionHistory.length === 0) {
      return null;
    }
    const targetTick = this.currentSnapshot.tick - rewind;
    // 在历史环形缓冲中找到不晚于 targetTick 的最近一帧位置
    for (let i = this.positionHistory.length - 1; i >= 0; i--) {
      if (this.positionHistory[i].tick <= targetTick) {
        return this.positionHistory[i].positions[defenderId];
      }
    }
    return this.positionHistory[0].positions[defenderId];
  }

  /**
   * 对手断线超时判负：服务端直接结算整场胜负
   */
  awardForfeitVictory(winnerId: FighterId, reason = '对手断线判负'): WorldSnapshot {
    const match = this.currentSnapshot.match;
    const winnerName = this.currentSnapshot.fighters[winnerId].displayName;
    match.phase = 'matchOver';
    match.matchWinner = winnerId;
    match.lastRoundWinner = winnerId;
    match.scores[winnerId] = match.roundsToWin;
    match.phaseTimer = 0;
    match.bannerText = `${winnerName} 获胜`;
    match.bannerSubText = `${reason} · 最终比分 ${match.scores.player} : ${match.scores.opponent}`;
    this.currentSnapshot.events = [
      {
        tick: this.currentSnapshot.tick,
        type: 'matchEnd',
        actorId: winnerId,
        position: { x: 0, z: 0 },
        detail: `${winnerId}_forfeit`,
      },
    ];
    return this.currentSnapshot;
  }

  private resetFightersForNextRound(): void {
    const prevLocked = this.currentSnapshot.fighters.player.lockedTargetId;
    this.currentSnapshot.fighters.player = this.createFighter('player');
    this.currentSnapshot.fighters.player.lockedTargetId = prevLocked;
    this.currentSnapshot.fighters.opponent = this.createFighter('opponent');
    this.bot.reset(20261216 + this.currentSnapshot.match.roundNumber * 97);
  }

  setBotMode(mode: BotMode): void {
    this.currentSnapshot.botMode = mode;
    this.bot.reset();
  }

  getBotMode(): BotMode {
    return this.currentSnapshot.botMode;
  }

  setManualOpponent(manual: boolean): void {
    this.manualOpponent = manual;
  }

  setInput(fighterId: FighterId, input: FighterInputCommand): void {
    this.pendingInputs[fighterId] = { ...input };
  }

  /**
   * 推进一个固定逻辑步长（1/60 秒）
   */
  step(dt: number = GAME_CONFIG.simulation.fixedDt): WorldSnapshot {
    this.previousSnapshot = cloneWorldSnapshot(this.currentSnapshot);

    const nextTick = this.currentSnapshot.tick + 1;
    const events: CombatEvent[] = [];
    const { player, opponent } = this.currentSnapshot.fighters;
    const match = this.currentSnapshot.match;

    const allowCombat = match.phase === 'fighting';

    // 1. 决定对手本帧输入（人机 AI 或外部手动/联机输入）
    const opponentInput = this.manualOpponent
      ? this.pendingInputs.opponent
      : allowCombat
        ? this.bot.decideInput(this.currentSnapshot.botMode, opponent, player, dt)
        : createNeutralInput(opponent.facing);

    const playerInput = this.pendingInputs.player;

    // 2. 战斗状态机 + 体力/架势 + 命中与红蓝白克制结算（支持服务端受限延迟补偿）
    this.combat.stepCombat(
      player,
      opponent,
      playerInput,
      opponentInput,
      nextTick,
      dt,
      allowCombat,
      events,
      (attackerId, defenderId) => this.resolveLagCompPosition(attackerId, defenderId)
    );

    // 3. 常规平面移动与转向（仅对处于可移动态的角色生效）
    if (match.phase === 'fighting' || match.phase === 'intro') {
      if (this.combat.stateMachine.canUseLocomotion(player)) {
        const speedCap = this.combat.stateMachine.getMovementSpeedCap(player);
        this.playerController.stepFighter(player, playerInput, opponent, dt, {
          speedCap,
          stamina: this.combat.stamina,
          allowSprint: speedCap === null,
        });
      }

      if (this.combat.stateMachine.canUseLocomotion(opponent)) {
        if (!this.manualOpponent && (this.currentSnapshot.botMode === 'idle' || !allowCombat)) {
          this.playerController.stepStandingOpponent(opponent, player, dt);
        } else {
          const oppCap = this.combat.stateMachine.getMovementSpeedCap(opponent);
          this.playerController.stepFighter(opponent, opponentInput, player, dt, {
            speedCap: oppCap,
            stamina: this.combat.stamina,
            allowSprint: oppCap === null,
          });
        }
      }
    }

    // 4. 消费完本帧一次性脉冲按键（防止连续多 tick 误复发同一点击）
    this.clearEdgeInputs(this.pendingInputs.player);
    this.clearEdgeInputs(this.pendingInputs.opponent);

    // 5. 角色间碰撞分离与圆形擂台边界约束
    resolveFighterSeparation(player, opponent);
    constrainFighterToArena(player);
    constrainFighterToArena(opponent);
    resolveFighterSeparation(player, opponent);
    constrainFighterToArena(player);
    constrainFighterToArena(opponent);

    // 6. 推进回合计时与胜负判定
    const shouldStartNextRound = this.matchManager.step(
      match,
      player,
      opponent,
      nextTick,
      dt,
      events
    );

    if (shouldStartNextRound) {
      this.resetFightersForNextRound();
      this.positionHistory.length = 0;
      this.previousSnapshot = cloneWorldSnapshot(this.currentSnapshot);
    }

    this.currentSnapshot.tick = nextTick;
    this.currentSnapshot.simTime += dt;
    this.currentSnapshot.events = events;

    // 记录当前权威位置历史供服务端延迟补偿查询
    this.positionHistory.push({
      tick: nextTick,
      positions: {
        player: { ...this.currentSnapshot.fighters.player.position },
        opponent: { ...this.currentSnapshot.fighters.opponent.position },
      },
    });
    if (this.positionHistory.length > MAX_HISTORY_TICKS) {
      this.positionHistory.shift();
    }

    return this.currentSnapshot;
  }

  private clearEdgeInputs(input: FighterInputCommand): void {
    input.lightAttackPressed = false;
    input.parryPressed = false;
    input.dodgePressed = false;
  }

  getSnapshot(): WorldSnapshot {
    return this.currentSnapshot;
  }

  getPreviousSnapshot(): WorldSnapshot {
    return this.previousSnapshot;
  }

  exportAuthoritativeSnapshot(): WorldSnapshot {
    return cloneWorldSnapshot(this.currentSnapshot);
  }
}
