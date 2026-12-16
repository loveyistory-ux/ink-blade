/**
 * 核心领域数据结构与联网同步接口定义（第一阶段移动 + 第二阶段完整战斗系统）
 */

import type { Vec2XZ } from './math';

export type FighterId = 'player' | 'opponent';

export type LocomotionState = 'idle' | 'run' | 'sprint' | 'lockStrafe';

/**
 * 完整战斗状态机状态（对应 GAME_DESIGN.md 第十一节）
 */
export type CombatPhase =
  | 'neutral'
  | 'lightAttack1'
  | 'lightAttack2'
  | 'lightAttack3'
  | 'heavyCharge'
  | 'heavyRelease'
  | 'parryActive'
  | 'parryRecovery'
  | 'parryCounterReady'
  | 'block'
  | 'dodge'
  | 'hitstun'
  | 'parriedStun'
  | 'guardBreakKnockback'
  | 'guardBreakProtect'
  | 'defeated';

export type AttackSubPhase = 'none' | 'startup' | 'active' | 'recovery';

export type BotMode = 'duel' | 'blockDummy' | 'blueDummy' | 'parryDummy' | 'idle';

export type MatchPhase = 'intro' | 'fighting' | 'roundOver' | 'matchOver';

/**
 * 单个逻辑帧的玩家输入指令（可直接序列化，作为未来 WebSocket 客户端上传包）
 */
export interface FighterInputCommand {
  sequence: number;
  moveForward: number;
  moveRight: number;
  sprint: boolean;
  cameraYaw: number;
  lockedOn: boolean;
  /** 鼠标左键/J 触发白攻（边沿脉冲，避免按住自动连招） */
  lightAttackPressed: boolean;
  /** 鼠标右键/K 持续按住进入蓝霸体蓄力 */
  heavyAttackHeld: boolean;
  /** F 键触发红色振刀（边沿脉冲） */
  parryPressed: boolean;
  /** G 键按住持续普通格挡 */
  blockHeld: boolean;
  /** Space 键触发闪避（边沿脉冲） */
  dodgePressed: boolean;
}

export interface FighterState {
  id: FighterId;
  displayName: string;
  position: Vec2XZ;
  velocity: Vec2XZ;
  facing: number;
  speed: number;
  localForwardSpeed: number;
  localRightSpeed: number;
  turnRate: number;
  locomotion: LocomotionState;
  lockedTargetId: FighterId | null;
  radius: number;
  nearBoundary: boolean;

  // --- 第二阶段战斗状态 ---
  health: number;
  maxHealth: number;
  stamina: number;
  maxStamina: number;
  staminaRegenDelay: number;
  posture: number;
  maxPosture: number;
  postureRegenDelay: number;

  combatPhase: CombatPhase;
  /** 当前战斗状态已持续时间 (秒) */
  phaseTime: number;
  /** 当前战斗状态总时长 (秒)，0 表示持续态（如 neutral/block/heavyCharge） */
  phaseDuration: number;
  /** 攻击招式当前子阶段 */
  attackSubPhase: AttackSubPhase;
  /** 当前攻击招式是否已完成过命中结算（防止同一招重复扣血） */
  attackHasResolvedHit: boolean;
  /** 是否处于蓝色霸体生效中 */
  hasHyperArmor: boolean;
  /** 蓄力进度 (0~1)，用于蓄力动画与视觉提示 */
  chargeRatio: number;
  /** 当前蓄力是否已达到可释放蓝霸体的阈值 */
  chargeReady: boolean;
  /** 三段普攻连招记忆（0=下次打一段，1=刚打完一段可接二段，2=刚打完二段可接三段） */
  comboStep: 0 | 1 | 2;
  /** 剩余可衔接下一段普攻的窗口时间 (秒) */
  comboWindowRemaining: number;
  /** 在当前招式末段缓存的一次普攻点击，提升连招跟手度但绝不自动连打 */
  comboQueued: boolean;
  /** 闪避冷却剩余时间 (秒) */
  dodgeCooldown: number;
  /** 是否处于闪避无敌帧窗口（严格独立于普通受击硬直与破防受击保护） */
  isDodgeInvincible: boolean;
  /** 闪避移动方向（单位向量） */
  dodgeDir: Vec2XZ;
  /** 击退/前踏位移方向（单位向量） */
  impulseDir: Vec2XZ;
  /** 当前持续位移速率（用于击退或前踏） */
  impulseSpeed: number;
  /** 破防第三阶段短暂防连控韧性窗（不无敌，仍扣血但不被无限硬直锁死） */
  stunImmunityTimer: number;
  /** 极短动作预缓存（0.10s），优化收招与反击衔接手感，绝不触发自动连打 */
  bufferedAction: 'none' | 'parry' | 'dodge' | 'light';
  bufferedActionTimer: number;
}

export type CombatEventType =
  | 'attackStart'
  | 'chargeStart'
  | 'chargeReady'
  | 'chargeCancel'
  | 'whiteHit'
  | 'whiteInterruptParry'
  | 'whiteBlocked'
  | 'whiteTradeHyperArmor'
  | 'blueHit'
  | 'blueBreakBlock'
  | 'parryStart'
  | 'parrySuccess'
  | 'parryFail'
  | 'guardBreak'
  | 'dodge'
  | 'roundStart'
  | 'roundEnd'
  | 'matchEnd';

export interface CombatEvent {
  tick: number;
  type: CombatEventType;
  actorId: FighterId;
  targetId?: FighterId;
  position: Vec2XZ;
  damage?: number;
  postureDamage?: number;
  detail?: string;
}

export interface MatchState {
  phase: MatchPhase;
  roundNumber: number;
  roundTimer: number;
  phaseTimer: number;
  scores: Record<FighterId, number>;
  roundsToWin: number;
  lastRoundWinner: FighterId | 'draw' | null;
  matchWinner: FighterId | 'draw' | null;
  bannerText: string;
  bannerSubText: string;
}

export interface WorldSnapshot {
  tick: number;
  simTime: number;
  botMode: BotMode;
  match: MatchState;
  fighters: Record<FighterId, FighterState>;
  /** 最近一个逻辑步产生的战斗事件（供 VFX/SFX/HUD/测试消费） */
  events: CombatEvent[];
}

export interface NetworkSyncAdapter {
  sendInput(fighterId: FighterId, input: FighterInputCommand): void;
  pollAuthoritativeSnapshot(): WorldSnapshot | null;
}

export function cloneFighterState(state: FighterState): FighterState {
  return {
    ...state,
    position: { ...state.position },
    velocity: { ...state.velocity },
    dodgeDir: { ...state.dodgeDir },
    impulseDir: { ...state.impulseDir },
  };
}

export function cloneMatchState(match: MatchState): MatchState {
  return {
    ...match,
    scores: { ...match.scores },
  };
}

export function cloneWorldSnapshot(snapshot: WorldSnapshot): WorldSnapshot {
  return {
    tick: snapshot.tick,
    simTime: snapshot.simTime,
    botMode: snapshot.botMode,
    match: cloneMatchState(snapshot.match),
    fighters: {
      player: cloneFighterState(snapshot.fighters.player),
      opponent: cloneFighterState(snapshot.fighters.opponent),
    },
    events: snapshot.events.map((ev) => ({ ...ev, position: { ...ev.position } })),
  };
}
