/**
 * StaminaSystem — 独立体力系统（与架势严格分离）
 * 覆盖：持续格挡消耗、冲刺消耗、闪避消耗、振刀失败消耗、耗尽限制与延迟恢复。
 */

import { GAME_CONFIG } from '../config/gameConfig';
import { clamp } from '../core/math';
import type { FighterState } from '../core/types';

export class StaminaSystem {
  canAfford(fighter: FighterState, amount: number): boolean {
    return fighter.stamina + 1e-6 >= amount;
  }

  hasAny(fighter: FighterState): boolean {
    return fighter.stamina > 0.5;
  }

  /**
   * 扣除一次性体力消耗，并重置体力恢复延迟
   */
  spend(fighter: FighterState, amount: number): boolean {
    if (amount <= 0) return true;
    fighter.stamina = clamp(fighter.stamina - amount, 0, fighter.maxStamina);
    fighter.staminaRegenDelay = GAME_CONFIG.combat.stamina.regenDelaySec;
    return fighter.stamina > 0;
  }

  /**
   * 按速率持续消耗体力（用于持续格挡与冲刺）；返回消耗后是否仍有剩余体力
   */
  drainContinuous(fighter: FighterState, ratePerSec: number, dt: number): boolean {
    if (ratePerSec <= 0 || dt <= 0) return this.hasAny(fighter);
    fighter.stamina = clamp(fighter.stamina - ratePerSec * dt, 0, fighter.maxStamina);
    fighter.staminaRegenDelay = GAME_CONFIG.combat.stamina.regenDelaySec;
    return fighter.stamina > 0.01;
  }

  /**
   * 停止体力消耗后按延迟逐步恢复体力
   */
  tickRegen(fighter: FighterState, dt: number, allowRegen: boolean): void {
    if (!allowRegen || fighter.combatPhase === 'defeated') {
      return;
    }

    if (fighter.staminaRegenDelay > 0) {
      fighter.staminaRegenDelay = Math.max(0, fighter.staminaRegenDelay - dt);
      return;
    }

    if (fighter.stamina < fighter.maxStamina) {
      fighter.stamina = clamp(
        fighter.stamina + GAME_CONFIG.combat.stamina.regenPerSec * dt,
        0,
        fighter.maxStamina
      );
    }
  }
}
