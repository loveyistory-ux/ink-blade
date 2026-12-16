/**
 * AttackSystem — 纯几何与帧窗口驱动的攻击命中判定系统
 *
 * 严格遵循 GAME_DESIGN.md 11.2 & 11.7：
 * - 攻击判定完全由逻辑帧数据（active 窗口）与空间几何（距离 + 扇形夹角）决定
 * - 不依赖任何 3D 渲染网格或动画回调
 * - 单次招式仅对目标生效一次，避免多帧重复扣血
 * - 若双方同帧同时生效，先评估所有可命中的攻击再统一结算，确保蓝霸体稳定压制白攻、振刀稳定反制蓝攻
 */

import { distanceXZ, forwardFromYaw, normalizeXZ, type Vec2XZ } from '../core/math';
import type { CombatEvent, FighterId, FighterState } from '../core/types';
import { getAttackSpec } from './CombatStateMachine';
import type { DefenseSystem } from './DefenseSystem';

export type LagCompPositionResolver = (
  attackerId: FighterId,
  defenderId: FighterId
) => Vec2XZ | null;

export class AttackSystem {
  private readonly defense: DefenseSystem;

  constructor(defense: DefenseSystem) {
    this.defense = defense;
  }

  /**
   * 检测攻击方当前招式是否覆盖防守方碰撞圆柱（可选传入受限延迟补偿下的历史位置）
   */
  isTargetInAttackZone(
    attacker: FighterState,
    defender: FighterState,
    compensatedDefenderPos: Vec2XZ | null = null
  ): boolean {
    const spec = getAttackSpec(attacker.combatPhase);
    if (!spec) return false;
    if (attacker.attackSubPhase !== 'active') return false;
    if (attacker.attackHasResolvedHit) return false;
    if (defender.combatPhase === 'defeated') return false;

    // V1.1 闪避无敌帧（前 0.14s）：免疫白色普通攻击的伤害、硬直与击退；
    // 蓝攻、振刀等特殊机制与破防保护规则严格保持独立
    if (spec.tier === 'white' && defender.isDodgeInvincible) {
      return false;
    }

    if (this.checkGeometryHit(attacker, defender.position, defender.radius, spec.range, spec.arcHalfAngle)) {
      return true;
    }

    // 仅在防守方未主动闪避时应用受限空间延迟补偿，确保闪避与振刀的防守响应始终公平
    if (compensatedDefenderPos && defender.combatPhase !== 'dodge') {
      return this.checkGeometryHit(
        attacker,
        compensatedDefenderPos,
        defender.radius,
        spec.range,
        spec.arcHalfAngle
      );
    }

    return false;
  }

  private checkGeometryHit(
    attacker: FighterState,
    defenderPos: Vec2XZ,
    defenderRadius: number,
    range: number,
    arcHalfAngle: number
  ): boolean {
    const dist = distanceXZ(attacker.position, defenderPos);
    const effectiveRange = range + defenderRadius;
    if (dist > effectiveRange) {
      return false;
    }

    // 仅在双方中心几乎重叠（<= 0.35m）时豁免扇形角度，保证贴身侧移与绕背切实受攻击角度约束
    if (dist <= 0.35) {
      return true;
    }

    const toTarget = normalizeXZ(
      defenderPos.x - attacker.position.x,
      defenderPos.z - attacker.position.z
    );
    const forward = forwardFromYaw(attacker.facing);
    const dot = forward.x * toTarget.x + forward.z * toTarget.z;
    const minCos = Math.cos(arcHalfAngle);
    return dot >= minCos;
  }

  /**
   * 结算双方本帧的所有攻击命中判定
   */
  resolveFrameAttacks(
    fighterA: FighterState,
    fighterB: FighterState,
    tick: number,
    events: CombatEvent[],
    lagCompResolver?: LagCompPositionResolver
  ): void {
    const aHitsB = this.isTargetInAttackZone(
      fighterA,
      fighterB,
      lagCompResolver?.(fighterA.id, fighterB.id) ?? null
    );
    const bHitsA = this.isTargetInAttackZone(
      fighterB,
      fighterA,
      lagCompResolver?.(fighterB.id, fighterA.id) ?? null
    );

    if (!aHitsB && !bHitsA) return;

    const specA = aHitsB ? getAttackSpec(fighterA.combatPhase) : null;
    const specB = bHitsA ? getAttackSpec(fighterB.combatPhase) : null;

    // 双方同帧互相命中：若一方为蓝霸体而另一方为白攻，先结算白攻对蓝霸体的换血（不打断蓝），
    // 再结算蓝霸体对白攻的压制，保证蓝霸体克制白攻绝对稳定！
    if (specA && specB) {
      if (specA.tier === 'white' && specB.tier === 'blue') {
        fighterA.attackHasResolvedHit = true;
        this.defense.resolveHit(fighterA, fighterB, specA, tick, events);
        if (fighterB.health > 0 && fighterB.combatPhase === 'heavyRelease') {
          fighterB.attackHasResolvedHit = true;
          this.defense.resolveHit(fighterB, fighterA, specB, tick, events);
        }
        return;
      }

      if (specB.tier === 'white' && specA.tier === 'blue') {
        fighterB.attackHasResolvedHit = true;
        this.defense.resolveHit(fighterB, fighterA, specB, tick, events);
        if (fighterA.health > 0 && fighterA.combatPhase === 'heavyRelease') {
          fighterA.attackHasResolvedHit = true;
          this.defense.resolveHit(fighterA, fighterB, specA, tick, events);
        }
        return;
      }

      // 同级对拼（白对白 或 蓝对蓝）：双方同步互换伤害
      fighterA.attackHasResolvedHit = true;
      fighterB.attackHasResolvedHit = true;
      this.defense.resolveHit(fighterA, fighterB, specA, tick, events);
      this.defense.resolveHit(fighterB, fighterA, specB, tick, events);
      return;
    }

    if (specA) {
      fighterA.attackHasResolvedHit = true;
      this.defense.resolveHit(fighterA, fighterB, specA, tick, events);
    }

    if (specB) {
      fighterB.attackHasResolvedHit = true;
      this.defense.resolveHit(fighterB, fighterA, specB, tick, events);
    }
  }
}
