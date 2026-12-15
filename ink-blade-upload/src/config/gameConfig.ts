/**
 * 《墨刃》集中参数配置（第一阶段移动视角 + 第二阶段完整战斗系统）
 * 遵循 GAME_DESIGN.md 要求：所有关键参数集中管理，便于后续实测与数值平衡。
 */

export interface AttackFrameSpec {
  id: 'lightAttack1' | 'lightAttack2' | 'lightAttack3' | 'heavyRelease';
  tier: 'white' | 'blue';
  /** 前摇时长 (秒) */
  startupSec: number;
  /** 生效判定窗口时长 (秒) */
  activeSec: number;
  /** 后摇时长 (秒) */
  recoverySec: number;
  /** 连招衔接窗口开启时刻（相对招式开始，秒）；0 表示无后续连招 */
  comboWindowStartSec: number;
  /** 连招衔接窗口结束时刻（相对招式开始，秒）；超过后回归第一段 */
  comboWindowEndSec: number;
  /** 攻击有效半径 (米) */
  range: number;
  /** 攻击扇形半角 (弧度) */
  arcHalfAngle: number;
  /** 命中基础伤害 */
  damage: number;
  /** 命中普通格挡后的削血伤害 */
  blockedDamage: number;
  /** 命中普通格挡造成的架势损伤 */
  blockPostureDamage: number;
  /** 命中后造成的受击硬直 (秒) */
  hitstunSec: number;
  /** 出招前踏位移距离 (米) */
  lungeDistance: number;
  /** 命中击退距离 (米) */
  hitKnockback: number;
  /** 是否具备蓝色霸体 */
  hasHyperArmor: boolean;
}

export const GAME_CONFIG = {
  simulation: {
    /** 固定逻辑更新频率 (Hz) */
    tickRate: 60,
    /** 单步固定时间增量 (秒) */
    fixedDt: 1 / 60,
    /** 单帧最大累计时间，防止切后台时间尖峰 (秒) */
    maxFrameDelta: 0.1,
  },

  arena: {
    /** 圆形青石擂台视觉半径 (米) */
    visualRadius: 16.0,
    /** 角色可移动有效半径 (米) */
    playableRadius: 14.9,
    /** 双方开局距离原点的 Z 偏移 (米) */
    spawnOffsetZ: 5.5,
  },

  movement: {
    /** 角色水平碰撞半径 (米) */
    actorRadius: 0.48,
    /** 常规移动速度 (米/秒) */
    runSpeed: 5.4,
    /** Shift 冲刺速度 (米/秒) */
    sprintSpeed: 8.3,
    /** 持续格挡时的步法移动速度 (米/秒) */
    blockMoveSpeed: 2.1,
    /** 蓄力时的缓慢步法移动速度 (米/秒) */
    chargeMoveSpeed: 1.85,
    /** 锁定状态前进速度 (米/秒) */
    lockForwardSpeed: 4.9,
    /** 锁定状态侧移速度 (米/秒) */
    lockStrafeSpeed: 4.5,
    /** 锁定状态后退速度 (米/秒) */
    lockBackwardSpeed: 3.9,
    /** 地面加速度 (米/秒²) */
    acceleration: 34.0,
    /** 地面减速度 (米/秒²) */
    deceleration: 38.0,
    /** 自由移动转向速度 (弧度/秒) */
    turnSpeed: 12.5,
    /** 冲刺时转向速度 (弧度/秒) */
    sprintTurnSpeed: 9.0,
    /** 锁定状态朝向对手的追踪转向速度 (弧度/秒) */
    lockTurnSpeed: 16.0,
  },

  camera: {
    defaultPitch: 0.24,
    minPitch: -0.22,
    maxPitch: 0.92,
    defaultDistance: 6.2,
    minDistance: 3.6,
    maxDistance: 9.8,
    zoomStep: 0.45,
    pivotHeight: 1.48,
    shoulderOffset: 0.35,
    lockShoulderOffset: 0.72,
    lockFocusOpponentWeight: 0.34,
    lockIdealPitch: 0.22,
    lockYawFollowRate: 8.5,
    lockPitchFollowRate: 5.0,
    pivotFollowRate: 14.0,
    positionFollowRate: 16.0,
    mouseSensitivityX: 0.0026,
    mouseSensitivityY: 0.0022,
    minCameraHeight: 0.55,
    fov: 50,
    sprintFovBoost: 4.5,
  },

  combat: {
    maxHealth: 100,

    /** 体力系统（与架势独立计算） */
    stamina: {
      max: 100,
      regenPerSec: 24,
      regenDelaySec: 0.75,
      sprintCostPerSec: 11,
      blockCostPerSec: 12,
      dodgeCost: 22,
      parryMinRequired: 15,
      parryFailCost: 20, // GAME_DESIGN.md 3.3 初版暂定参数
    },

    /** 架势与破防系统（与体力独立计算） */
    posture: {
      max: 100,
      regenPerSec: 18,
      regenDelaySec: 1.8,
      /** 破防后架势从较低数值开始恢复（GAME_DESIGN.md 6） */
      postGuardBreakReset: 25,
      /** 破防击退距离 1.5 米 */
      guardBreakKnockbackMeters: 1.5,
      /** 阶段一：破防击退时长 0.30 秒（无法行动） */
      guardBreakStage1Sec: 0.3,
      /** 阶段二：受击保护时长 0.35 秒（不无敌，照常受伤，但不延长硬直防无限连） */
      guardBreakStage2Sec: 0.35,
      /** 阶段三恢复行动后的短暂防连控韧性窗 (秒)，仍会受伤但不会被一帧无缝再控死 */
      postBreakStunGraceSec: 0.35,
    },

    /** 红色振刀参数（GAME_DESIGN.md 3.3） */
    parry: {
      activeWindowSec: 0.25,
      successAttackerStunSec: 0.8,
      successDefenderRecoverySec: 0.1,
      failRecoverySec: 0.45,
      failStaminaCost: 20,
      /** 振刀成功后自身架势损伤必须为 0 */
      successSelfPostureDamage: 0,
    },

    /** 蓝色霸体蓄力参数（GAME_DESIGN.md 3.2） */
    heavyCharge: {
      /** 达到可释放蓝霸体的最短蓄力时长 (秒) */
      minReleaseSec: 0.32,
      /** 最长蓄力时长，蓄满自动释放 (秒) */
      maxChargeSec: 1.15,
      /** 蓄力就绪后白攻打中时的蓝霸体换血伤害系数（蓝霸体硬顶减伤，绝不被打断） */
      hyperArmorTradeDamageScale: 0.5,
    },

    /** 动作输入预缓存窗口 (秒)：在收招/硬直末段提前极短时间按键可流畅衔接，绝不导致自动连打 */
    inputBufferSec: 0.1,

    /** 闪避参数（GAME_DESIGN.md 7） */
    dodge: {
      /** 快速位移时长 (秒) */
      moveSec: 0.22,
      /** 动作后摇 (秒) */
      recoverySec: 0.18,
      /** 位移总距离 (米) */
      distanceMeters: 3.3,
      /** 连续闪避冷却 (秒)，防止无限连闪 */
      cooldownSec: 0.35,
    },

    /** 命中打击停顿（Hitstop，仅在渲染/节拍反馈层面，不破坏判定公平） */
    hitstop: {
      whiteHitSec: 0.035,
      blueHitSec: 0.065,
      parrySuccessSec: 0.11,
      guardBreakSec: 0.09,
    },

    /** 首期武器「长剑」各招式独立帧数据（GAME_DESIGN.md 3.1 & 3.2） */
    attacks: {
      lightAttack1: {
        id: 'lightAttack1',
        tier: 'white',
        startupSec: 0.14,
        activeSec: 0.1,
        recoverySec: 0.24,
        comboWindowStartSec: 0.23,
        comboWindowEndSec: 0.62,
        range: 2.6,
        arcHalfAngle: (78 * Math.PI) / 180,
        damage: 10,
        blockedDamage: 2,
        blockPostureDamage: 15, // GAME_DESIGN.md 5.2
        hitstunSec: 0.31,
        lungeDistance: 0.55,
        hitKnockback: 0.36,
        hasHyperArmor: false,
      },
      lightAttack2: {
        id: 'lightAttack2',
        tier: 'white',
        startupSec: 0.13,
        activeSec: 0.1,
        recoverySec: 0.26,
        comboWindowStartSec: 0.22,
        comboWindowEndSec: 0.62,
        range: 2.7,
        arcHalfAngle: (82 * Math.PI) / 180,
        damage: 12,
        blockedDamage: 2.5,
        blockPostureDamage: 15,
        hitstunSec: 0.33,
        lungeDistance: 0.62,
        hitKnockback: 0.42,
        hasHyperArmor: false,
      },
      lightAttack3: {
        id: 'lightAttack3',
        tier: 'white',
        startupSec: 0.17,
        activeSec: 0.12,
        recoverySec: 0.34,
        comboWindowStartSec: 0,
        comboWindowEndSec: 0,
        range: 3.2,
        arcHalfAngle: (48 * Math.PI) / 180,
        damage: 16,
        blockedDamage: 3.5,
        blockPostureDamage: 18,
        hitstunSec: 0.38,
        lungeDistance: 0.98,
        hitKnockback: 0.76,
        hasHyperArmor: false,
      },
      heavyRelease: {
        id: 'heavyRelease',
        tier: 'blue',
        startupSec: 0.19,
        activeSec: 0.14,
        recoverySec: 0.38,
        comboWindowStartSec: 0,
        comboWindowEndSec: 0,
        range: 3.3,
        arcHalfAngle: (88 * Math.PI) / 180,
        damage: 24,
        blockedDamage: 14, // 蓝攻破坏普通格挡并穿透部分伤害
        blockPostureDamage: 55, // 远高于白攻的架势损伤，快速破防
        hitstunSec: 0.48,
        lungeDistance: 1.4,
        hitKnockback: 1.15,
        hasHyperArmor: true,
      },
    } satisfies Record<'lightAttack1' | 'lightAttack2' | 'lightAttack3' | 'heavyRelease', AttackFrameSpec>,
  },

  match: {
    /** 抢二胜（三局两胜制） */
    roundsToWin: 2,
    /** 单回合时长 (秒) */
    roundDurationSec: 99,
    /** 开局「交锋」提示倒计时 (秒) */
    roundIntroSec: 1.35,
    /** 回合结束后切下一回合停顿 (秒) */
    roundOutroSec: 2.2,
  },
} as const;

export type GameConfig = typeof GAME_CONFIG;
