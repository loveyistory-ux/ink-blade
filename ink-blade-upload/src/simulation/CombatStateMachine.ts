/**
 * CombatStateMachine — 战斗动作与状态转换核心状态机
 *
 * 严格遵循 GAME_DESIGN.md：
 * - 三段白色自由连招（可随时停手，绝不自动连打，连招窗结束后重置回第一段）
 * - 蓝色霸体蓄力攻击（蓄力前摇明显、具备霸体、支持假动作取消）
 * - 红色振刀（0.25s 判定窗，失败 0.45s 后摇 + 20 体力消耗，成功使攻方硬直 0.8s）
 * - 普通格挡（按住 G 持续耗体，松开立刻解除，格挡期间不可攻击）
 * - 闪避（短距快速位移 + 耗体 + 后摇 + 冷却防连闪）
 * - 破防三阶段保护（0.30s 击退 1.5m -> 0.35s 受击保护不无敌但防延长硬直 -> 恢复行动）
 */

import { GAME_CONFIG, type AttackFrameSpec } from '../config/gameConfig';
import {
  clamp,
  distanceXZ,
  forwardFromYaw,
  moveAngleTowards,
  normalizeXZ,
  rightFromYaw,
  type Vec2XZ,
  yawFromDirection,
} from '../core/math';
import type {
  CombatEvent,
  CombatPhase,
  FighterInputCommand,
  FighterState,
} from '../core/types';
import { PostureSystem } from './PostureSystem';
import { StaminaSystem } from './StaminaSystem';

export function isAttackPhase(
  phase: CombatPhase
): phase is 'lightAttack1' | 'lightAttack2' | 'lightAttack3' | 'heavyRelease' {
  return (
    phase === 'lightAttack1' ||
    phase === 'lightAttack2' ||
    phase === 'lightAttack3' ||
    phase === 'heavyRelease'
  );
}

export function getAttackSpec(phase: CombatPhase): AttackFrameSpec | null {
  if (!isAttackPhase(phase)) return null;
  return GAME_CONFIG.combat.attacks[phase];
}

export class CombatStateMachine {
  private readonly stamina: StaminaSystem;
  private readonly posture: PostureSystem;

  constructor(stamina: StaminaSystem, posture: PostureSystem) {
    this.stamina = stamina;
    this.posture = posture;
  }

  /**
   * 角色当前是否允许走常规移动/步法控制器
   */
  canUseLocomotion(fighter: FighterState): boolean {
    return (
      fighter.combatPhase === 'neutral' ||
      fighter.combatPhase === 'block' ||
      fighter.combatPhase === 'heavyCharge'
    );
  }

  /**
   * 获取当前状态下最大移动速率（普通移动 / 格挡步法 / 蓄力慢步）
   */
  getMovementSpeedCap(fighter: FighterState): number | null {
    if (fighter.combatPhase === 'block') {
      return GAME_CONFIG.movement.blockMoveSpeed;
    }
    if (fighter.combatPhase === 'heavyCharge') {
      return GAME_CONFIG.movement.chargeMoveSpeed;
    }
    return null;
  }

  /**
   * 推进角色战斗状态机一个固定步长（输入响应 + 计时器 + 状态流转 + 招式位移）
   */
  stepFighterCombat(
    fighter: FighterState,
    input: FighterInputCommand,
    target: FighterState | null,
    tick: number,
    dt: number,
    allowInput: boolean,
    events: CombatEvent[]
  ): void {
    // 1. 递减独立冷却与窗口计时器
    if (fighter.dodgeCooldown > 0) {
      fighter.dodgeCooldown = Math.max(0, fighter.dodgeCooldown - dt);
    }
    if (fighter.stunImmunityTimer > 0) {
      fighter.stunImmunityTimer = Math.max(0, fighter.stunImmunityTimer - dt);
    }
    if (fighter.comboWindowRemaining > 0 && !isAttackPhase(fighter.combatPhase)) {
      fighter.comboWindowRemaining = Math.max(0, fighter.comboWindowRemaining - dt);
      if (fighter.comboWindowRemaining <= 0) {
        fighter.comboStep = 0;
      }
    }
    if (fighter.bufferedActionTimer > 0) {
      fighter.bufferedActionTimer = Math.max(0, fighter.bufferedActionTimer - dt);
      if (fighter.bufferedActionTimer <= 0) {
        fighter.bufferedAction = 'none';
      }
    }

    if (fighter.combatPhase === 'defeated') {
      fighter.velocity.x = 0;
      fighter.velocity.z = 0;
      fighter.speed = 0;
      fighter.hasHyperArmor = false;
      fighter.isDodgeInvincible = false;
      fighter.attackSubPhase = 'none';
      return;
    }

    // 2. 处理当前状态的输入响应（仅在战斗进行中允许操作；非战斗态自动退出持续格挡/蓄力）
    if (allowInput) {
      this.processInputs(fighter, input, target, tick, dt, events);
    } else if (fighter.combatPhase === 'block' || fighter.combatPhase === 'heavyCharge') {
      this.enterNeutral(fighter);
    }

    // 3. 推进当前状态计时器与自动状态转换
    this.advanceStateTimers(fighter, target, tick, dt, events);

    // 4. 应用攻击前踏 / 闪避 / 击退的纯逻辑位移
    this.applyCombatMotion(fighter, dt);

    // 5. 更新体力与架势恢复（攻击、格挡、闪避与冲刺期间不恢复体力）
    const isSpendingStamina =
      fighter.combatPhase === 'block' ||
      fighter.combatPhase === 'dodge' ||
      isAttackPhase(fighter.combatPhase) ||
      (fighter.combatPhase === 'neutral' && fighter.locomotion === 'sprint');

    this.stamina.tickRegen(fighter, dt, !isSpendingStamina);
    this.posture.tickRegen(fighter, dt);
  }

  private processInputs(
    fighter: FighterState,
    input: FighterInputCommand,
    target: FighterState | null,
    tick: number,
    dt: number,
    events: CombatEvent[]
  ): void {
    const phase = fighter.combatPhase;

    // A. 自由态（neutral）可发起一切基础攻防动作（含刚离开硬直/后摇时消费极短预缓存）
    if (phase === 'neutral') {
      const wantDodge = input.dodgePressed || fighter.bufferedAction === 'dodge';
      const wantParry = input.parryPressed || fighter.bufferedAction === 'parry';
      const wantLight = input.lightAttackPressed || fighter.bufferedAction === 'light';

      // 优先级：闪避 > 振刀 > 格挡 > 蓝蓄力 > 白普攻
      if (wantDodge && this.tryStartDodge(fighter, input, target, tick, events)) {
        this.clearBuffer(fighter);
        return;
      }
      if (wantParry && this.tryStartParry(fighter, target, tick, events)) {
        this.clearBuffer(fighter);
        return;
      }
      if (input.blockHeld && this.stamina.hasAny(fighter)) {
        this.clearBuffer(fighter);
        this.enterBlock(fighter);
        return;
      }
      if (input.heavyAttackHeld) {
        this.clearBuffer(fighter);
        this.enterHeavyCharge(fighter, target, tick, events);
        return;
      }
      if (wantLight) {
        this.clearBuffer(fighter);
        this.startNextLightAttack(fighter, target, tick, events);
        return;
      }
      return;
    }

    // B. 普通格挡态（block）：持续耗体；松开 G 立刻解除；期间不能攻击，但允许紧急闪避或转振刀
    if (phase === 'block') {
      if (input.dodgePressed && this.tryStartDodge(fighter, input, target, tick, events)) {
        return;
      }
      if (input.parryPressed && this.tryStartParry(fighter, target, tick, events)) {
        return;
      }
      if (!input.blockHeld) {
        this.enterNeutral(fighter);
        return;
      }
      const stillHasStamina = this.stamina.drainContinuous(
        fighter,
        GAME_CONFIG.combat.stamina.blockCostPerSec,
        dt
      );
      if (!stillHasStamina) {
        this.enterNeutral(fighter);
      }
      return;
    }

    // C. 蓝色蓄力态（heavyCharge）：支持闪避/格挡/振刀/提前松手假动作取消，蓄满或达阈值松手释放蓝霸体
    if (phase === 'heavyCharge') {
      if (input.dodgePressed && this.tryStartDodge(fighter, input, target, tick, events)) {
        events.push({
          tick,
          type: 'chargeCancel',
          actorId: fighter.id,
          position: { ...fighter.position },
          detail: 'dodgeCancel',
        });
        return;
      }
      if (input.parryPressed && this.tryStartParry(fighter, target, tick, events)) {
        events.push({
          tick,
          type: 'chargeCancel',
          actorId: fighter.id,
          position: { ...fighter.position },
          detail: 'parryCancel',
        });
        return;
      }
      if (input.blockHeld && this.stamina.hasAny(fighter)) {
        events.push({
          tick,
          type: 'chargeCancel',
          actorId: fighter.id,
          position: { ...fighter.position },
          detail: 'blockCancel',
        });
        this.enterBlock(fighter);
        return;
      }

      // 松开右键：若已过最短蓄力阈值则释放蓝霸体斩击，否则视为假动作取消
      if (!input.heavyAttackHeld) {
        if (fighter.chargeReady) {
          this.releaseHeavyAttack(fighter, target, tick, events);
        } else {
          events.push({
            tick,
            type: 'chargeCancel',
            actorId: fighter.id,
            position: { ...fighter.position },
            detail: 'earlyReleaseFeint',
          });
          this.enterNeutral(fighter);
        }
      }
      return;
    }

    // D. 白攻连招与后摇取消窗口：
    //    - 玩家可随时在任意一段停手，绝不自动播放三段
    //    - 只有在有效连招窗口内主动再次按下左键才接下一段
    //    - 攻击进入后摇（recovery）时允许用闪避或振刀取消收招，提升实战博弈流畅度
    if (phase === 'lightAttack1' || phase === 'lightAttack2' || phase === 'lightAttack3') {
      const spec = GAME_CONFIG.combat.attacks[phase];
      const canChain = phase !== 'lightAttack3' && spec.comboWindowStartSec > 0;

      if (canChain && input.lightAttackPressed) {
        if (fighter.phaseTime >= spec.comboWindowStartSec) {
          this.startNextLightAttack(fighter, target, tick, events);
          return;
        }
        // 在 active 末段提前一两帧点左键可缓存 1 次衔接输入
        if (fighter.phaseTime >= spec.startupSec) {
          fighter.comboQueued = true;
        }
      }

      if (fighter.attackSubPhase === 'recovery') {
        if (input.dodgePressed && this.tryStartDodge(fighter, input, target, tick, events)) {
          return;
        }
        if (input.parryPressed && this.tryStartParry(fighter, target, tick, events)) {
          return;
        }
      }
      return;
    }

    // E. 蓝霸体释放后摇（仅后摇末允许闪避取消）
    if (phase === 'heavyRelease' && fighter.attackSubPhase === 'recovery') {
      if (input.dodgePressed && this.tryStartDodge(fighter, input, target, tick, events)) {
        return;
      }
    }

    // F. 处于短暂硬直/振刀反击准备/闪避末段时，提供 0.10s 动作预缓存（仅缓存闪避/振刀/起手白攻，提升跟手度）
    const remaining = fighter.phaseDuration > 0 ? fighter.phaseDuration - fighter.phaseTime : 999;
    if (
      remaining <= GAME_CONFIG.combat.inputBufferSec + 0.04 &&
      (phase === 'parryCounterReady' ||
        phase === 'dodge' ||
        phase === 'hitstun' ||
        phase === 'guardBreakProtect')
    ) {
      if (input.dodgePressed) {
        this.setBuffer(fighter, 'dodge');
      } else if (input.parryPressed) {
        this.setBuffer(fighter, 'parry');
      } else if (input.lightAttackPressed) {
        this.setBuffer(fighter, 'light');
      }
    }
  }

  private advanceStateTimers(
    fighter: FighterState,
    target: FighterState | null,
    tick: number,
    dt: number,
    events: CombatEvent[]
  ): void {
    const phase = fighter.combatPhase;
    if (phase === 'neutral' || phase === 'block') {
      fighter.phaseTime += dt;
      fighter.attackSubPhase = 'none';
      fighter.hasHyperArmor = false;
      fighter.isDodgeInvincible = false;
      fighter.chargeRatio = 0;
      fighter.chargeReady = false;
      return;
    }

    fighter.phaseTime += dt;

    // 1. 蓝色蓄力读条推进：
    //    - 达到 hyperArmorStartSec (0.18s) 提前获得蓝色霸体（可硬顶白攻反制，但尚不可释放）
    //    - 达到 minReleaseSec (0.32s) 解锁释放并派发一次 chargeReady 提示
    if (phase === 'heavyCharge') {
      const cfg = GAME_CONFIG.combat.heavyCharge;
      const wasReady = fighter.chargeReady;
      fighter.isDodgeInvincible = false;
      fighter.chargeRatio = clamp(fighter.phaseTime / cfg.minReleaseSec, 0, 1);
      fighter.hasHyperArmor = fighter.phaseTime >= cfg.hyperArmorStartSec;
      fighter.chargeReady = fighter.phaseTime >= cfg.minReleaseSec;
      fighter.attackSubPhase = 'startup';

      if (!wasReady && fighter.chargeReady) {
        events.push({
          tick,
          type: 'chargeReady',
          actorId: fighter.id,
          position: { ...fighter.position },
        });
      }

      // 蓄力满自动释放，避免无限卡蓄力
      if (fighter.phaseTime >= cfg.maxChargeSec) {
        this.releaseHeavyAttack(fighter, target, tick, events);
      }
      return;
    }

    // 2. 四种攻击招式（白1 / 白2 / 白3 / 蓝霸体释放）
    if (isAttackPhase(phase)) {
      const spec = GAME_CONFIG.combat.attacks[phase];
      const activeEnd = spec.startupSec + spec.activeSec;
      const totalSec = activeEnd + spec.recoverySec;

      if (fighter.phaseTime < spec.startupSec) {
        fighter.attackSubPhase = 'startup';
      } else if (fighter.phaseTime < activeEnd) {
        fighter.attackSubPhase = 'active';
      } else {
        fighter.attackSubPhase = 'recovery';
      }

      // 蓝霸体在起手与命中窗口内始终具备霸体（可压制白攻）
      fighter.hasHyperArmor = spec.hasHyperArmor && fighter.phaseTime < activeEnd;

      // 消费缓存的一次连招输入（绝不自动续连，必须是玩家主动点过左键）
      if (
        fighter.comboQueued &&
        phase !== 'lightAttack3' &&
        fighter.phaseTime >= spec.comboWindowStartSec
      ) {
        fighter.comboQueued = false;
        this.startNextLightAttack(fighter, target, tick, events);
        return;
      }

      if (fighter.phaseTime >= totalSec) {
        // 攻击结束返回自由态，并根据该段剩余的连招窗保留连招记忆
        const extraWindow = Math.max(0, spec.comboWindowEndSec - totalSec);
        if (phase === 'lightAttack1') {
          fighter.comboStep = 1;
          fighter.comboWindowRemaining = extraWindow;
        } else if (phase === 'lightAttack2') {
          fighter.comboStep = 2;
          fighter.comboWindowRemaining = extraWindow;
        } else {
          fighter.comboStep = 0;
          fighter.comboWindowRemaining = 0;
        }
        this.enterNeutral(fighter);
      }
      return;
    }

    // 3. 红色振刀有效判定窗口（0.25s）到期 -> 振刀失败惩罚（0.45s 后摇 + 20 体力）
    if (phase === 'parryActive') {
      if (fighter.phaseTime >= fighter.phaseDuration) {
        const cfg = GAME_CONFIG.combat.parry;
        this.stamina.spend(fighter, cfg.failStaminaCost);
        fighter.combatPhase = 'parryRecovery';
        fighter.phaseTime = 0;
        fighter.phaseDuration = cfg.failRecoverySec;
        fighter.attackSubPhase = 'recovery';
        fighter.hasHyperArmor = false;
        events.push({
          tick,
          type: 'parryFail',
          actorId: fighter.id,
          position: { ...fighter.position },
        });
      }
      return;
    }

    // 4. 破防三阶段保护自动推进（阶段一击退 -> 阶段二受击保护 -> 阶段三恢复行动）
    if (phase === 'guardBreakKnockback') {
      if (fighter.phaseTime >= fighter.phaseDuration) {
        fighter.combatPhase = 'guardBreakProtect';
        fighter.phaseTime = 0;
        fighter.phaseDuration = GAME_CONFIG.combat.posture.guardBreakStage2Sec;
        fighter.impulseSpeed = 0;
      }
      return;
    }

    if (phase === 'guardBreakProtect') {
      if (fighter.phaseTime >= fighter.phaseDuration) {
        // 阶段三：恢复正常操作，并赋予短暂防连控韧性窗（不无敌，仅防无限硬直）
        fighter.stunImmunityTimer = GAME_CONFIG.combat.posture.postBreakStunGraceSec;
        this.enterNeutral(fighter);
      }
      return;
    }

    // 5. 闪避无敌帧窗口精确维护（前 invincibleSec=0.14s 免疫白攻，超时立即恢复受击判定）
    if (phase === 'dodge') {
      fighter.isDodgeInvincible = fighter.phaseTime < GAME_CONFIG.combat.dodge.invincibleSec;
      if (fighter.phaseTime >= fighter.phaseDuration) {
        this.enterNeutral(fighter);
      }
      return;
    }

    fighter.isDodgeInvincible = false;

    // 6. 其他定长状态（parryRecovery / parryCounterReady / hitstun / parriedStun）
    if (fighter.phaseDuration > 0 && fighter.phaseTime >= fighter.phaseDuration) {
      this.enterNeutral(fighter);
    }
  }

  private applyCombatMotion(fighter: FighterState, dt: number): void {
    const phase = fighter.combatPhase;

    if (this.canUseLocomotion(fighter)) {
      fighter.impulseSpeed = 0;
      return;
    }

    if (phase === 'dodge') {
      const cfg = GAME_CONFIG.combat.dodge;
      if (fighter.phaseTime <= cfg.moveSec) {
        const speed = cfg.distanceMeters / cfg.moveSec;
        fighter.velocity.x = fighter.dodgeDir.x * speed;
        fighter.velocity.z = fighter.dodgeDir.z * speed;
      } else {
        // 闪避后摇平滑减速
        fighter.velocity.x *= Math.max(0, 1 - 16 * dt);
        fighter.velocity.z *= Math.max(0, 1 - 16 * dt);
      }
      fighter.position.x += fighter.velocity.x * dt;
      fighter.position.z += fighter.velocity.z * dt;
      fighter.speed = Math.hypot(fighter.velocity.x, fighter.velocity.z);
      fighter.locomotion = 'idle';
      return;
    }

    if (phase === 'guardBreakKnockback') {
      // 阶段一稳定向后踉跄总计 1.5 米
      fighter.velocity.x = fighter.impulseDir.x * fighter.impulseSpeed;
      fighter.velocity.z = fighter.impulseDir.z * fighter.impulseSpeed;
      fighter.position.x += fighter.velocity.x * dt;
      fighter.position.z += fighter.velocity.z * dt;
      fighter.speed = Math.hypot(fighter.velocity.x, fighter.velocity.z);
      fighter.locomotion = 'idle';
      return;
    }

    if (isAttackPhase(phase)) {
      const spec = GAME_CONFIG.combat.attacks[phase];
      const lungeWindow = spec.startupSec + spec.activeSec * 0.5;
      if (fighter.phaseTime <= lungeWindow && spec.lungeDistance > 0) {
        const speed = spec.lungeDistance / Math.max(0.05, lungeWindow);
        fighter.velocity.x = fighter.impulseDir.x * speed;
        fighter.velocity.z = fighter.impulseDir.z * speed;
      } else {
        fighter.velocity.x *= Math.max(0, 1 - 18 * dt);
        fighter.velocity.z *= Math.max(0, 1 - 18 * dt);
      }
      fighter.position.x += fighter.velocity.x * dt;
      fighter.position.z += fighter.velocity.z * dt;
      fighter.speed = Math.hypot(fighter.velocity.x, fighter.velocity.z);
      fighter.locomotion = 'idle';
      return;
    }

    // hitstun / parriedStun / guardBreakProtect / parryActive / parryRecovery：惯性衰减
    if (fighter.impulseSpeed > 0.05) {
      fighter.velocity.x = fighter.impulseDir.x * fighter.impulseSpeed;
      fighter.velocity.z = fighter.impulseDir.z * fighter.impulseSpeed;
      fighter.impulseSpeed = Math.max(0, fighter.impulseSpeed - 18 * dt);
    } else {
      fighter.velocity.x *= Math.max(0, 1 - 18 * dt);
      fighter.velocity.z *= Math.max(0, 1 - 18 * dt);
    }
    fighter.position.x += fighter.velocity.x * dt;
    fighter.position.z += fighter.velocity.z * dt;
    fighter.speed = Math.hypot(fighter.velocity.x, fighter.velocity.z);
    fighter.locomotion = 'idle';
  }

  enterNeutral(fighter: FighterState): void {
    fighter.combatPhase = 'neutral';
    fighter.phaseTime = 0;
    fighter.phaseDuration = 0;
    fighter.attackSubPhase = 'none';
    fighter.attackHasResolvedHit = false;
    fighter.hasHyperArmor = false;
    fighter.isDodgeInvincible = false;
    fighter.chargeRatio = 0;
    fighter.chargeReady = false;
    fighter.comboQueued = false;
    fighter.impulseSpeed = 0;
  }

  enterBlock(fighter: FighterState): void {
    fighter.combatPhase = 'block';
    fighter.phaseTime = 0;
    fighter.phaseDuration = 0;
    fighter.attackSubPhase = 'none';
    fighter.hasHyperArmor = false;
    fighter.isDodgeInvincible = false;
    fighter.chargeRatio = 0;
    fighter.chargeReady = false;
    fighter.comboQueued = false;
    fighter.comboStep = 0;
    fighter.comboWindowRemaining = 0;
    fighter.impulseSpeed = 0;
  }

  enterHeavyCharge(
    fighter: FighterState,
    target: FighterState | null,
    tick: number,
    events: CombatEvent[]
  ): void {
    const assist = GAME_CONFIG.combat.attackAssist;
    this.orientTowardTargetIfClose(fighter, target, assist.blueAssistRange, assist.blueMaxTurnRad);
    fighter.combatPhase = 'heavyCharge';
    fighter.phaseTime = 0;
    fighter.phaseDuration = GAME_CONFIG.combat.heavyCharge.maxChargeSec;
    fighter.attackSubPhase = 'startup';
    fighter.attackHasResolvedHit = false;
    fighter.hasHyperArmor = false;
    fighter.isDodgeInvincible = false;
    fighter.chargeRatio = 0;
    fighter.chargeReady = false;
    fighter.comboQueued = false;
    fighter.comboStep = 0;
    fighter.comboWindowRemaining = 0;

    events.push({
      tick,
      type: 'chargeStart',
      actorId: fighter.id,
      position: { ...fighter.position },
    });
  }

  releaseHeavyAttack(
    fighter: FighterState,
    target: FighterState | null,
    tick: number,
    events: CombatEvent[]
  ): void {
    const assist = GAME_CONFIG.combat.attackAssist;
    this.orientTowardTargetIfClose(fighter, target, assist.blueAssistRange, assist.blueMaxTurnRad);
    const spec = GAME_CONFIG.combat.attacks.heavyRelease;
    fighter.combatPhase = 'heavyRelease';
    fighter.phaseTime = 0;
    fighter.phaseDuration = spec.startupSec + spec.activeSec + spec.recoverySec;
    fighter.attackSubPhase = 'startup';
    fighter.attackHasResolvedHit = false;
    fighter.hasHyperArmor = true;
    fighter.isDodgeInvincible = false;
    fighter.chargeRatio = 1;
    fighter.chargeReady = true;
    fighter.comboStep = 0;
    fighter.comboWindowRemaining = 0;
    fighter.comboQueued = false;
    fighter.impulseDir = forwardFromYaw(fighter.facing);
    fighter.impulseSpeed = 0;

    events.push({
      tick,
      type: 'attackStart',
      actorId: fighter.id,
      position: { ...fighter.position },
      detail: 'heavyRelease',
    });
  }

  startNextLightAttack(
    fighter: FighterState,
    target: FighterState | null,
    tick: number,
    events: CombatEvent[]
  ): boolean {
    let nextPhase: 'lightAttack1' | 'lightAttack2' | 'lightAttack3' = 'lightAttack1';
    if (
      fighter.combatPhase === 'lightAttack1' ||
      (fighter.combatPhase === 'neutral' &&
        fighter.comboStep === 1 &&
        fighter.comboWindowRemaining > 0)
    ) {
      nextPhase = 'lightAttack2';
    } else if (
      fighter.combatPhase === 'lightAttack2' ||
      (fighter.combatPhase === 'neutral' &&
        fighter.comboStep === 2 &&
        fighter.comboWindowRemaining > 0)
    ) {
      nextPhase = 'lightAttack3';
    }

    const spec = GAME_CONFIG.combat.attacks[nextPhase];

    // 白攻起手体力校验与统一单次扣费（命中、格挡、落空均扣除一次，绝不重复扣费或绕过）
    if (spec.staminaCost > 0) {
      if (!this.stamina.canAfford(fighter, spec.staminaCost)) {
        fighter.comboQueued = false;
        return false;
      }
      this.stamina.spend(fighter, spec.staminaCost);
    }

    const assist = GAME_CONFIG.combat.attackAssist;
    this.orientTowardTargetIfClose(fighter, target, assist.whiteAssistRange, assist.whiteMaxTurnRad);

    fighter.combatPhase = nextPhase;
    fighter.phaseTime = 0;
    fighter.phaseDuration = spec.startupSec + spec.activeSec + spec.recoverySec;
    fighter.attackSubPhase = 'startup';
    fighter.attackHasResolvedHit = false;
    fighter.hasHyperArmor = false;
    fighter.isDodgeInvincible = false;
    fighter.chargeRatio = 0;
    fighter.chargeReady = false;
    fighter.comboQueued = false;
    fighter.comboWindowRemaining = 0;
    fighter.impulseDir = forwardFromYaw(fighter.facing);
    fighter.impulseSpeed = 0;

    events.push({
      tick,
      type: 'attackStart',
      actorId: fighter.id,
      position: { ...fighter.position },
      detail: nextPhase,
    });
    return true;
  }

  tryStartParry(
    fighter: FighterState,
    target: FighterState | null,
    tick: number,
    events: CombatEvent[]
  ): boolean {
    if (!this.stamina.canAfford(fighter, GAME_CONFIG.combat.stamina.parryMinRequired)) {
      return false;
    }

    const assist = GAME_CONFIG.combat.attackAssist;
    this.orientTowardTargetIfClose(fighter, target, assist.parryAssistRange, assist.parryMaxTurnRad);
    fighter.combatPhase = 'parryActive';
    fighter.phaseTime = 0;
    fighter.phaseDuration = GAME_CONFIG.combat.parry.activeWindowSec;
    fighter.attackSubPhase = 'active';
    fighter.attackHasResolvedHit = false;
    fighter.hasHyperArmor = false;
    fighter.isDodgeInvincible = false;
    fighter.chargeRatio = 0;
    fighter.chargeReady = false;
    fighter.comboQueued = false;
    fighter.comboStep = 0;
    fighter.comboWindowRemaining = 0;
    fighter.impulseSpeed = 0;

    events.push({
      tick,
      type: 'parryStart',
      actorId: fighter.id,
      position: { ...fighter.position },
    });
    return true;
  }

  tryStartDodge(
    fighter: FighterState,
    input: FighterInputCommand,
    target: FighterState | null,
    tick: number,
    events: CombatEvent[]
  ): boolean {
    if (fighter.dodgeCooldown > 0) return false;
    if (!this.stamina.canAfford(fighter, GAME_CONFIG.combat.stamina.dodgeCost)) return false;

    this.stamina.spend(fighter, GAME_CONFIG.combat.stamina.dodgeCost);

    // 解析闪避方向：优先按 WASD 相对镜头方向，未按方向键时默认向后撤步
    const camForward = forwardFromYaw(input.cameraYaw);
    const camRight = rightFromYaw(input.cameraYaw);
    const wishX = camForward.x * input.moveForward + camRight.x * input.moveRight;
    const wishZ = camForward.z * input.moveForward + camRight.z * input.moveRight;

    let dodgeDir: Vec2XZ;
    if (Math.hypot(wishX, wishZ) > 0.05) {
      dodgeDir = normalizeXZ(wishX, wishZ);
    } else if (target) {
      const away = normalizeXZ(
        fighter.position.x - target.position.x,
        fighter.position.z - target.position.z
      );
      dodgeDir = Math.hypot(away.x, away.z) > 0.05 ? away : forwardFromYaw(fighter.facing + Math.PI);
    } else {
      dodgeDir = forwardFromYaw(fighter.facing + Math.PI);
    }

    const cfg = GAME_CONFIG.combat.dodge;
    fighter.combatPhase = 'dodge';
    fighter.phaseTime = 0;
    fighter.phaseDuration = cfg.moveSec + cfg.recoverySec;
    fighter.dodgeCooldown = cfg.moveSec + cfg.recoverySec + cfg.cooldownSec;
    fighter.isDodgeInvincible = cfg.invincibleSec > 0;
    fighter.dodgeDir = dodgeDir;
    fighter.facing = yawFromDirection(dodgeDir.x, dodgeDir.z);
    fighter.attackSubPhase = 'none';
    fighter.attackHasResolvedHit = false;
    fighter.hasHyperArmor = false;
    fighter.chargeRatio = 0;
    fighter.chargeReady = false;
    fighter.comboQueued = false;
    fighter.comboStep = 0;
    fighter.comboWindowRemaining = 0;

    events.push({
      tick,
      type: 'dodge',
      actorId: fighter.id,
      position: { ...fighter.position },
    });
    return true;
  }

  /**
   * 振刀成功：进攻方立即进入 0.8s 振刀大硬直，防守方无架势/生命损失并快速进入反击态势
   */
  applyParrySuccess(attacker: FighterState, defender: FighterState, awayFromDefender: Vec2XZ): void {
    const cfg = GAME_CONFIG.combat.parry;

    attacker.combatPhase = 'parriedStun';
    attacker.phaseTime = 0;
    attacker.phaseDuration = cfg.successAttackerStunSec;
    attacker.attackSubPhase = 'none';
    attacker.attackHasResolvedHit = true;
    attacker.hasHyperArmor = false;
    attacker.chargeRatio = 0;
    attacker.chargeReady = false;
    attacker.comboStep = 0;
    attacker.comboWindowRemaining = 0;
    attacker.comboQueued = false;
    attacker.impulseDir = awayFromDefender;
    attacker.impulseSpeed = 4.2;

    defender.combatPhase = 'parryCounterReady';
    defender.phaseTime = 0;
    defender.phaseDuration = cfg.successDefenderRecoverySec;
    defender.attackSubPhase = 'none';
    defender.hasHyperArmor = false;
    defender.impulseSpeed = 0;
  }

  /**
   * 触发破防三阶段保护：
   * 阶段一（0.30s）：强制解除格挡，向后踉跄击退 1.5m，无法主动行动
   * 阶段二（0.35s）：受击保护（不无敌，仍会受伤，但不再延长硬直、防无限连）
   * 阶段三：自动恢复自由行动 + 短暂防连控韧性窗
   */
  triggerGuardBreak(
    victim: FighterState,
    awayFromAttacker: Vec2XZ,
    tick: number,
    events: CombatEvent[]
  ): void {
    const cfg = GAME_CONFIG.combat.posture;
    this.posture.resetAfterGuardBreak(victim);

    victim.combatPhase = 'guardBreakKnockback';
    victim.phaseTime = 0;
    victim.phaseDuration = cfg.guardBreakStage1Sec;
    victim.attackSubPhase = 'none';
    victim.attackHasResolvedHit = false;
    victim.hasHyperArmor = false;
    victim.isDodgeInvincible = false;
    victim.chargeRatio = 0;
    victim.chargeReady = false;
    victim.comboStep = 0;
    victim.comboWindowRemaining = 0;
    victim.comboQueued = false;
    victim.impulseDir = awayFromAttacker;
    victim.impulseSpeed = cfg.guardBreakKnockbackMeters / cfg.guardBreakStage1Sec;

    events.push({
      tick,
      type: 'guardBreak',
      actorId: victim.id,
      position: { ...victim.position },
    });
  }

  /**
   * 施加受击硬直（严格遵守破防保护原则：不提供无敌，但保护期间不重置/延长硬直）
   */
  applyHitstun(
    victim: FighterState,
    durationSec: number,
    knockbackDir: Vec2XZ,
    knockbackDist: number
  ): void {
    // 破防阶段一/二与恢复韧性窗期间：照常扣血（不无敌），但绝不覆盖或延长硬直
    if (
      victim.combatPhase === 'guardBreakKnockback' ||
      victim.combatPhase === 'guardBreakProtect' ||
      victim.stunImmunityTimer > 0
    ) {
      return;
    }

    victim.combatPhase = 'hitstun';
    victim.phaseTime = 0;
    victim.phaseDuration = durationSec;
    victim.attackSubPhase = 'none';
    victim.attackHasResolvedHit = false;
    victim.hasHyperArmor = false;
    victim.isDodgeInvincible = false;
    victim.chargeRatio = 0;
    victim.chargeReady = false;
    victim.comboStep = 0;
    victim.comboWindowRemaining = 0;
    victim.comboQueued = false;
    victim.impulseDir = knockbackDir;
    victim.impulseSpeed = knockbackDist / Math.max(0.12, durationSec * 0.55);
  }

  /**
   * 角色生命值归零进入败北态
   */
  enterDefeated(fighter: FighterState): void {
    fighter.health = 0;
    fighter.combatPhase = 'defeated';
    fighter.phaseTime = 0;
    fighter.phaseDuration = 0;
    fighter.attackSubPhase = 'none';
    fighter.hasHyperArmor = false;
    fighter.velocity.x = 0;
    fighter.velocity.z = 0;
    fighter.speed = 0;
    fighter.impulseSpeed = 0;
  }

  private setBuffer(fighter: FighterState, action: 'parry' | 'dodge' | 'light'): void {
    fighter.bufferedAction = action;
    fighter.bufferedActionTimer = GAME_CONFIG.combat.inputBufferSec;
  }

  private clearBuffer(fighter: FighterState): void {
    fighter.bufferedAction = 'none';
    fighter.bufferedActionTimer = 0;
  }

  /**
   * 有限角度的出招辅助转向：
   * - 仅在 assistRange 内生效，且单次起手最大转向不超过 maxTurnRad（例如白攻 45°）
   * - 避免攻击瞬间 180° 甩头锁死对手，让侧向走位与绕背真正影响命中
   */
  private orientTowardTargetIfClose(
    fighter: FighterState,
    target: FighterState | null,
    assistRange: number,
    maxTurnRad: number
  ): void {
    if (!target) return;
    const dist = distanceXZ(fighter.position, target.position);
    if (dist <= assistRange) {
      const dx = target.position.x - fighter.position.x;
      const dz = target.position.z - fighter.position.z;
      if (dx * dx + dz * dz > 1e-6) {
        const desiredYaw = yawFromDirection(dx, dz);
        fighter.facing = moveAngleTowards(fighter.facing, desiredYaw, maxTurnRad);
      }
    }
  }
}
