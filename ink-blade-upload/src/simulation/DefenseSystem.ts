/**
 * DefenseSystem — 格挡与振刀防御判定系统
 *
 * 严格实现 GAME_DESIGN.md 第四/五/六/八节的防御与克制判定：
 * - 红色振刀克制蓝色霸体（0 伤害、0 架势损、攻方硬直 0.8s）
 * - 白色普通攻击打断红色振刀（全额伤害 + 攻断硬直）
 * - 普通格挡减免白攻伤害并累计架势损伤（满损触发破防）
 * - 蓝色霸体破坏普通格挡（高额架势损伤 + 强制破除格挡姿态）
 */

import { GAME_CONFIG, type AttackFrameSpec } from '../config/gameConfig';
import { forwardFromYaw, normalizeXZ, type Vec2XZ } from '../core/math';
import type { CombatEvent, FighterState } from '../core/types';
import type { CombatStateMachine } from './CombatStateMachine';
import type { PostureSystem } from './PostureSystem';

export type HitResolutionOutcome =
  | 'parrySuccess'
  | 'whiteInterruptParry'
  | 'whiteBlocked'
  | 'whiteTradeHyperArmor'
  | 'blueBreakBlock'
  | 'guardBreak'
  | 'directHit';

export class DefenseSystem {
  private readonly posture: PostureSystem;
  private readonly stateMachine: CombatStateMachine;

  constructor(posture: PostureSystem, stateMachine: CombatStateMachine) {
    this.posture = posture;
    this.stateMachine = stateMachine;
  }

  /**
   * 判定防守方正面防卫扇区是否面向攻击方（约 220° 宽容正面护角，避免对峙角度误判）
   */
  isFacingAttacker(defender: FighterState, attacker: FighterState): boolean {
    const dirToAttacker = normalizeXZ(
      attacker.position.x - defender.position.x,
      attacker.position.z - defender.position.z
    );
    if (Math.hypot(dirToAttacker.x, dirToAttacker.z) < 1e-4) {
      return true;
    }
    const defForward = forwardFromYaw(defender.facing);
    const dot = defForward.x * dirToAttacker.x + defForward.z * dirToAttacker.z;
    return dot >= -0.35;
  }

  /**
   * 结算一次有效进入命中范围的攻击交互
   */
  resolveHit(
    attacker: FighterState,
    defender: FighterState,
    spec: AttackFrameSpec,
    tick: number,
    events: CombatEvent[]
  ): HitResolutionOutcome {
    const awayFromAttacker: Vec2XZ = normalizeXZ(
      defender.position.x - attacker.position.x,
      defender.position.z - attacker.position.z
    );
    const safeAway =
      Math.hypot(awayFromAttacker.x, awayFromAttacker.z) > 1e-4
        ? awayFromAttacker
        : forwardFromYaw(attacker.facing);
    const awayFromDefender = { x: -safeAway.x, z: -safeAway.z };
    const midPoint = {
      x: (attacker.position.x + defender.position.x) * 0.5,
      z: (attacker.position.z + defender.position.z) * 0.5,
    };

    const facingAttacker = this.isFacingAttacker(defender, attacker);

    // 1. 红色振刀 vs 蓝色霸体：振刀成功！（GAME_DESIGN.md 3.3 & 8）
    if (
      spec.tier === 'blue' &&
      defender.combatPhase === 'parryActive' &&
      facingAttacker
    ) {
      // 振刀成功：0 伤害、0 自身架势损伤、攻方进入 0.8s 振刀大硬直
      this.stateMachine.applyParrySuccess(attacker, defender, awayFromDefender);
      events.push({
        tick,
        type: 'parrySuccess',
        actorId: defender.id,
        targetId: attacker.id,
        position: midPoint,
        damage: 0,
        postureDamage: GAME_CONFIG.combat.parry.successSelfPostureDamage,
      });
      return 'parrySuccess';
    }

    // 2. 白色普通攻击 vs 红色振刀：白攻打断振刀！（GAME_DESIGN.md 3.1 & 8）
    if (
      spec.tier === 'white' &&
      (defender.combatPhase === 'parryActive' || defender.combatPhase === 'parryRecovery')
    ) {
      this.applyHealthDamage(defender, spec.damage);
      if (defender.health <= 0) {
        this.stateMachine.enterDefeated(defender);
      } else {
        this.stateMachine.applyHitstun(defender, spec.hitstunSec, safeAway, spec.hitKnockback);
      }
      events.push({
        tick,
        type: 'whiteInterruptParry',
        actorId: attacker.id,
        targetId: defender.id,
        position: midPoint,
        damage: spec.damage,
      });
      return 'whiteInterruptParry';
    }

    // 3. 白色普通攻击 vs 蓝色霸体：蓝霸体压制白攻（不可被打断，仅承受换血伤害并继续出招）
    if (spec.tier === 'white' && defender.hasHyperArmor) {
      const tradeDamage = Number(
        (spec.damage * GAME_CONFIG.combat.heavyCharge.hyperArmorTradeDamageScale).toFixed(2)
      );
      this.applyHealthDamage(defender, tradeDamage);
      if (defender.health <= 0) {
        this.stateMachine.enterDefeated(defender);
      }
      events.push({
        tick,
        type: 'whiteTradeHyperArmor',
        actorId: attacker.id,
        targetId: defender.id,
        position: midPoint,
        damage: tradeDamage,
      });
      return 'whiteTradeHyperArmor';
    }

    // 4. 命中普通格挡（G 键）
    if (defender.combatPhase === 'block' && facingAttacker) {
      if (spec.tier === 'white') {
        // 白攻命中普通格挡：大幅减伤 + 累计架势损伤（15/18）；若架势归零触发破防
        this.applyHealthDamage(defender, spec.blockedDamage);
        const guardBroken = this.posture.applyPostureDamage(defender, spec.blockPostureDamage);

        if (defender.health <= 0) {
          this.stateMachine.enterDefeated(defender);
        } else if (guardBroken) {
          this.stateMachine.triggerGuardBreak(defender, safeAway, tick, events);
          events.push({
            tick,
            type: 'whiteBlocked',
            actorId: attacker.id,
            targetId: defender.id,
            position: midPoint,
            damage: spec.blockedDamage,
            postureDamage: spec.blockPostureDamage,
            detail: 'triggeredGuardBreak',
          });
          return 'guardBreak';
        } else {
          // 轻微格挡后坐推力，保持格挡态
          defender.impulseDir = safeAway;
          defender.impulseSpeed = 2.0;
        }

        events.push({
          tick,
          type: 'whiteBlocked',
          actorId: attacker.id,
          targetId: defender.id,
          position: midPoint,
          damage: spec.blockedDamage,
          postureDamage: spec.blockPostureDamage,
        });
        return 'whiteBlocked';
      }

      // 蓝色霸体命中普通格挡：破坏普通格挡 + 高额架势损伤（55）+ 穿透部分伤害
      this.applyHealthDamage(defender, spec.blockedDamage);
      const guardBroken = this.posture.applyPostureDamage(defender, spec.blockPostureDamage);

      events.push({
        tick,
        type: 'blueBreakBlock',
        actorId: attacker.id,
        targetId: defender.id,
        position: midPoint,
        damage: spec.blockedDamage,
        postureDamage: spec.blockPostureDamage,
      });

      if (defender.health <= 0) {
        this.stateMachine.enterDefeated(defender);
      } else if (guardBroken) {
        this.stateMachine.triggerGuardBreak(defender, safeAway, tick, events);
        return 'guardBreak';
      } else {
        // 即使单次未清空架势，蓝色霸体仍强制打散普通格挡姿态
        this.stateMachine.applyHitstun(defender, spec.hitstunSec * 0.8, safeAway, spec.hitKnockback * 0.85);
      }
      return 'blueBreakBlock';
    }

    // 5. 直接命中（含对破防保护期内目标的追击：不无敌、正常扣血，但 applyHitstun 内保护不延长硬直）
    this.applyHealthDamage(defender, spec.damage);
    if (defender.health <= 0) {
      this.stateMachine.enterDefeated(defender);
    } else {
      this.stateMachine.applyHitstun(defender, spec.hitstunSec, safeAway, spec.hitKnockback);
    }

    events.push({
      tick,
      type: spec.tier === 'blue' ? 'blueHit' : 'whiteHit',
      actorId: attacker.id,
      targetId: defender.id,
      position: midPoint,
      damage: spec.damage,
      detail: spec.id,
    });
    return 'directHit';
  }

  private applyHealthDamage(target: FighterState, amount: number): void {
    if (amount <= 0) return;
    target.health = Math.max(0, Number((target.health - amount).toFixed(2)));
  }
}
