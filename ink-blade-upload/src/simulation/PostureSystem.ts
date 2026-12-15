/**
 * PostureSystem — 独立架势与破防阈值计算系统（与体力严格分离）
 * 遵循 GAME_DESIGN.md 5.2 & 6：
 * - 使用累计架势损伤，而非按受击次数判定破防
 * - 振刀成功不造成自身架势损伤
 * - 停止格挡且未受攻击时逐渐恢复
 * - 破防后架势从较低数值开始恢复
 */

import { GAME_CONFIG } from '../config/gameConfig';
import { clamp } from '../core/math';
import type { FighterState } from '../core/types';

export class PostureSystem {
  /**
   * 施加架势损伤；若架势耗尽（<= 0）则返回 true 表示触发破防
   */
  applyPostureDamage(fighter: FighterState, amount: number): boolean {
    if (amount <= 0) return false;
    fighter.posture = clamp(fighter.posture - amount, 0, fighter.maxPosture);
    fighter.postureRegenDelay = GAME_CONFIG.combat.posture.regenDelaySec;
    return fighter.posture <= 0.0001;
  }

  /**
   * 触发破防后将架势重置至较低基线值，待破防结束后从低位恢复
   */
  resetAfterGuardBreak(fighter: FighterState): void {
    fighter.posture = GAME_CONFIG.combat.posture.postGuardBreakReset;
    fighter.postureRegenDelay = 0.45;
  }

  /**
   * 仅在未格挡且未处于破防/受击状态、且延迟结束后逐步恢复架势
   */
  tickRegen(fighter: FighterState, dt: number): void {
    const blockedFromRegen =
      fighter.combatPhase === 'block' ||
      fighter.combatPhase === 'guardBreakKnockback' ||
      fighter.combatPhase === 'guardBreakProtect' ||
      fighter.combatPhase === 'defeated';

    if (blockedFromRegen) {
      return;
    }

    if (fighter.postureRegenDelay > 0) {
      fighter.postureRegenDelay = Math.max(0, fighter.postureRegenDelay - dt);
      return;
    }

    if (fighter.posture < fighter.maxPosture) {
      fighter.posture = clamp(
        fighter.posture + GAME_CONFIG.combat.posture.regenPerSec * dt,
        0,
        fighter.maxPosture
      );
    }
  }
}
