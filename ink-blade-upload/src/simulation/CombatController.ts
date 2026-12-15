/**
 * CombatController — 战斗子系统协调器（按 GAME_DESIGN.md 第十一节模块划分）
 * 统一串联 StaminaSystem、PostureSystem、CombatStateMachine、DefenseSystem 与 AttackSystem。
 */

import type { CombatEvent, FighterInputCommand, FighterState } from '../core/types';
import { AttackSystem, type LagCompPositionResolver } from './AttackSystem';
import { CombatStateMachine } from './CombatStateMachine';
import { DefenseSystem } from './DefenseSystem';
import { PostureSystem } from './PostureSystem';
import { StaminaSystem } from './StaminaSystem';

export class CombatController {
  public readonly stamina: StaminaSystem;
  public readonly posture: PostureSystem;
  public readonly stateMachine: CombatStateMachine;
  public readonly defense: DefenseSystem;
  public readonly attacks: AttackSystem;

  constructor() {
    this.stamina = new StaminaSystem();
    this.posture = new PostureSystem();
    this.stateMachine = new CombatStateMachine(this.stamina, this.posture);
    this.defense = new DefenseSystem(this.posture, this.stateMachine);
    this.attacks = new AttackSystem(this.defense);
  }

  stepCombat(
    player: FighterState,
    opponent: FighterState,
    playerInput: FighterInputCommand,
    opponentInput: FighterInputCommand,
    tick: number,
    dt: number,
    allowCombatInput: boolean,
    events: CombatEvent[],
    lagCompResolver?: LagCompPositionResolver
  ): void {
    this.stateMachine.stepFighterCombat(
      player,
      playerInput,
      opponent,
      tick,
      dt,
      allowCombatInput,
      events
    );

    this.stateMachine.stepFighterCombat(
      opponent,
      opponentInput,
      player,
      tick,
      dt,
      allowCombatInput,
      events
    );

    if (allowCombatInput) {
      this.attacks.resolveFrameAttacks(player, opponent, tick, events, lagCompResolver);
    }
  }
}
