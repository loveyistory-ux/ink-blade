/**
 * BotController — 人机对手行为控制器（支持实战 AI + 陪练验证模式）
 *
 * 严格输出标准 FighterInputCommand，完全遵守与玩家一致的体力、架势、帧数据与红蓝白克制规则。
 * 内置确定性伪随机生成器，确保单元测试与对战复现稳定可控。
 */

import { distanceXZ, yawFromDirection } from '../core/math';
import type { BotMode, FighterInputCommand, FighterState } from '../core/types';

type BotPlan =
  | 'approach'
  | 'strafe'
  | 'whiteCombo'
  | 'blueCharge'
  | 'blockHold'
  | 'parryAttempt'
  | 'retreat';

export class BotController {
  private seed = 20261216;
  private sequence = 0;
  private plan: BotPlan = 'approach';
  private planTimer = 0.5;
  private strafeSign: 1 | -1 = 1;
  private comboTargetHits = 2;
  private comboHitsSent = 0;
  private comboClickCooldown = 0;
  private dummyCycleTimer = 0;
  private reactionCooldown = 0;

  reset(seed = 20261216): void {
    this.seed = seed;
    this.sequence = 0;
    this.plan = 'approach';
    this.planTimer = 0.45;
    this.strafeSign = 1;
    this.comboTargetHits = 2;
    this.comboHitsSent = 0;
    this.comboClickCooldown = 0;
    this.dummyCycleTimer = 0.4;
    this.reactionCooldown = 0;
  }

  private rand(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  decideInput(
    mode: BotMode,
    bot: FighterState,
    player: FighterState,
    dt: number
  ): FighterInputCommand {
    const dx = player.position.x - bot.position.x;
    const dz = player.position.z - bot.position.z;
    const dist = distanceXZ(bot.position, player.position);
    const camYaw = dx * dx + dz * dz > 1e-6 ? yawFromDirection(dx, dz) : bot.facing;

    const cmd: FighterInputCommand = {
      sequence: ++this.sequence,
      moveForward: 0,
      moveRight: 0,
      sprint: false,
      cameraYaw: camYaw,
      lockedOn: true,
      lightAttackPressed: false,
      heavyAttackHeld: false,
      parryPressed: false,
      blockHeld: false,
      dodgePressed: false,
    };

    if (mode === 'idle' || bot.combatPhase === 'defeated' || player.combatPhase === 'defeated') {
      return cmd;
    }

    if (mode === 'blockDummy') {
      return this.stepBlockDummy(cmd, bot, dist);
    }
    if (mode === 'blueDummy') {
      return this.stepBlueDummy(cmd, bot, dist, dt);
    }
    if (mode === 'parryDummy') {
      return this.stepParryDummy(cmd, bot, dist, dt);
    }

    return this.stepDuelAI(cmd, bot, player, dist, dt);
  }

  /**
   * 陪练模式 2：靠近后常驻普通格挡，用于实测白攻减伤、架势破防与蓝攻破防
   */
  private stepBlockDummy(
    cmd: FighterInputCommand,
    bot: FighterState,
    dist: number
  ): FighterInputCommand {
    if (dist > 2.35 && bot.combatPhase !== 'block') {
      cmd.moveForward = 1;
    }
    if (bot.stamina > 12 || (bot.combatPhase === 'block' && bot.stamina > 1)) {
      cmd.blockHeld = true;
    }
    return cmd;
  }

  /**
   * 陪练模式 3：靠近后有节奏地蓄力并释放蓝色霸体攻击，用于实测红色振刀反制
   */
  private stepBlueDummy(
    cmd: FighterInputCommand,
    bot: FighterState,
    dist: number,
    dt: number
  ): FighterInputCommand {
    this.dummyCycleTimer -= dt;
    if (bot.combatPhase === 'heavyCharge') {
      // 蓄力满 0.48s 后松手释放清晰的蓝霸体斩击
      if (bot.phaseTime < 0.48) {
        cmd.heavyAttackHeld = true;
      } else {
        this.dummyCycleTimer = 1.6;
      }
      return cmd;
    }

    if (dist > 2.65) {
      cmd.moveForward = 1;
      return cmd;
    }

    if (this.dummyCycleTimer <= 0 && bot.combatPhase === 'neutral') {
      cmd.heavyAttackHeld = true;
    }
    return cmd;
  }

  /**
   * 陪练模式 4：靠近后周期性发动红色振刀，用于实测白攻打断振刀与振刀失败罚则
   */
  private stepParryDummy(
    cmd: FighterInputCommand,
    bot: FighterState,
    dist: number,
    dt: number
  ): FighterInputCommand {
    this.dummyCycleTimer -= dt;
    if (dist > 2.5) {
      cmd.moveForward = 1;
      return cmd;
    }
    if (this.dummyCycleTimer <= 0 && bot.combatPhase === 'neutral' && bot.stamina >= 20) {
      cmd.parryPressed = true;
      this.dummyCycleTimer = 1.35;
    }
    return cmd;
  }

  /**
   * 实战模式 1：完整的红蓝白攻防博弈人机
   */
  private stepDuelAI(
    cmd: FighterInputCommand,
    bot: FighterState,
    player: FighterState,
    dist: number,
    dt: number
  ): FighterInputCommand {
    this.planTimer = Math.max(0, this.planTimer - dt);
    this.comboClickCooldown = Math.max(0, this.comboClickCooldown - dt);
    this.reactionCooldown = Math.max(0, this.reactionCooldown - dt);

    // 1. 正在蓄力中：蓄够 0.44s 后释放蓝霸体，或在玩家极近且已出振刀时偶发假动作闪避取消
    if (bot.combatPhase === 'heavyCharge') {
      if (player.combatPhase === 'parryActive' && bot.phaseTime > 0.16 && this.rand() < 0.12) {
        cmd.dodgePressed = true;
        cmd.moveRight = this.strafeSign;
        this.enterPlan('strafe', 0.45);
        return cmd;
      }
      if (bot.phaseTime < 0.46) {
        cmd.heavyAttackHeld = true;
      } else {
        this.enterPlan('strafe', 0.55);
      }
      return cmd;
    }

    // 2. 抓住玩家大硬直（破防或被振刀）时果断追击
    if (
      bot.combatPhase === 'neutral' &&
      (player.combatPhase === 'parriedStun' || player.combatPhase === 'guardBreakKnockback')
    ) {
      if (dist > 2.4) {
        cmd.moveForward = 1;
        cmd.sprint = dist > 3.6 && bot.stamina > 30;
      } else {
        cmd.lightAttackPressed = true;
        this.comboTargetHits = 2;
        this.comboHitsSent = 1;
        this.comboClickCooldown = 0.32;
        this.enterPlan('whiteCombo', 0.95);
      }
      return cmd;
    }

    // 3. 响应玩家进攻（带合理反应冷却，不作弊读帧）
    if (bot.combatPhase === 'neutral' && this.reactionCooldown <= 0 && dist <= 3.7) {
      const playerChargingBlue =
        (player.combatPhase === 'heavyCharge' && player.chargeReady) ||
        (player.combatPhase === 'heavyRelease' && player.attackSubPhase === 'startup');

      if (playerChargingBlue) {
        this.reactionCooldown = 0.55;
        const roll = this.rand();
        if (roll < 0.42 && bot.stamina >= 20) {
          cmd.parryPressed = true;
          this.enterPlan('parryAttempt', 0.35);
          return cmd;
        }
        if (roll < 0.68 && bot.stamina >= 25 && bot.dodgeCooldown <= 0) {
          cmd.dodgePressed = true;
          cmd.moveForward = -1;
          this.enterPlan('strafe', 0.45);
          return cmd;
        }
        if (roll < 0.82 && bot.stamina >= 20) {
          this.enterPlan('blockHold', 0.45);
        }
      } else if (
        (player.combatPhase === 'lightAttack1' ||
          player.combatPhase === 'lightAttack2' ||
          player.combatPhase === 'lightAttack3') &&
        player.attackSubPhase === 'startup' &&
        dist <= 3.1
      ) {
        this.reactionCooldown = 0.62;
        const roll = this.rand();
        if (roll < 0.42 && bot.stamina >= 22 && bot.posture >= 30) {
          this.enterPlan('blockHold', 0.55);
        } else if (roll < 0.62 && bot.stamina >= 25 && bot.dodgeCooldown <= 0) {
          cmd.dodgePressed = true;
          cmd.moveRight = this.strafeSign;
          this.enterPlan('strafe', 0.4);
          return cmd;
        }
      }
    }

    // 4. 格挡计划执行（体力或架势偏低时主动撤手防被破防）
    if (this.plan === 'blockHold') {
      if (this.planTimer > 0 && bot.stamina > 18 && bot.posture > 24 && dist < 4.0) {
        cmd.blockHeld = true;
        cmd.moveForward = -0.35;
        return cmd;
      }
      this.enterPlan('strafe', 0.45);
    }

    // 5. 白攻连招计划（1~3 段自由组合，不全程无脑三连）
    if (this.plan === 'whiteCombo') {
      if (dist > 2.75 && bot.combatPhase === 'neutral') {
        cmd.moveForward = 1;
      } else if (
        this.comboHitsSent < this.comboTargetHits &&
        this.comboClickCooldown <= 0 &&
        bot.stamina >= 10
      ) {
        cmd.lightAttackPressed = true;
        this.comboHitsSent += 1;
        this.comboClickCooldown = this.comboHitsSent === 1 ? 0.31 : 0.37;
      }
      if (this.planTimer <= 0 || this.comboHitsSent >= this.comboTargetHits) {
        if (bot.combatPhase === 'neutral') {
          this.enterPlan('strafe', 0.65);
        }
      }
      return cmd;
    }

    // 6. 计划到期后根据距离与状态挑选下一轮攻防策略
    if (this.planTimer <= 0) {
      if (dist > 3.2) {
        this.enterPlan('approach', 0.65);
      } else if (bot.stamina < 25 || bot.posture < 35) {
        this.enterPlan('retreat', 0.75);
      } else {
        const r = this.rand();
        this.strafeSign = this.rand() > 0.5 ? 1 : -1;
        if (r < 0.36) {
          this.comboTargetHits = this.rand() < 0.45 ? 2 : this.rand() < 0.8 ? 3 : 1;
          this.comboHitsSent = 0;
          this.comboClickCooldown = 0;
          this.enterPlan('whiteCombo', 0.95);
        } else if (r < 0.6) {
          this.enterPlan('blueCharge', 0.7);
        } else if (r < 0.76) {
          this.enterPlan('blockHold', 0.6);
        } else if (r < 0.88) {
          this.enterPlan('strafe', 0.65);
        } else {
          this.enterPlan('parryAttempt', 0.35);
        }
      }
    }

    // 7. 执行移动/起手计划
    if (this.plan === 'approach') {
      cmd.moveForward = 1;
      cmd.sprint = dist > 5.0 && bot.stamina > 35;
      if (dist <= 2.55) {
        this.planTimer = 0;
      }
    } else if (this.plan === 'strafe') {
      cmd.moveRight = this.strafeSign;
      if (dist > 3.5) cmd.moveForward = 0.7;
      else if (dist < 1.9) cmd.moveForward = -0.6;
    } else if (this.plan === 'retreat') {
      cmd.moveForward = -1;
      cmd.moveRight = this.strafeSign * 0.5;
    } else if (this.plan === 'blueCharge') {
      if (dist > 2.95) {
        cmd.moveForward = 1;
      } else if (bot.combatPhase === 'neutral') {
        cmd.heavyAttackHeld = true;
      }
    } else if (this.plan === 'parryAttempt') {
      if (bot.combatPhase === 'neutral' && bot.stamina >= 22) {
        cmd.parryPressed = true;
      }
      this.enterPlan('strafe', 0.55);
    }

    return cmd;
  }

  private enterPlan(plan: BotPlan, durationSec: number): void {
    this.plan = plan;
    this.planTimer = durationSec;
  }
}
