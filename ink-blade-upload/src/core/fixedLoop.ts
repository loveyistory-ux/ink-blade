/**
 * 固定步长逻辑循环控制器（60 Hz）
 * 确保无论显示器是 60Hz / 144Hz / 240Hz，移动距离、转向手感与后续战斗帧判定完全一致。
 */

import { GAME_CONFIG } from '../config/gameConfig';

export interface FixedLoopResult {
  stepsExecuted: number;
  alpha: number;
}

export class FixedTimestepLoop {
  private accumulator = 0;
  private readonly fixedDt: number;
  private readonly maxFrameDelta: number;

  constructor(
    fixedDt: number = GAME_CONFIG.simulation.fixedDt,
    maxFrameDelta: number = GAME_CONFIG.simulation.maxFrameDelta
  ) {
    this.fixedDt = fixedDt;
    this.maxFrameDelta = maxFrameDelta;
  }

  advance(rawFrameDeltaSec: number, onFixedStep: (dt: number) => void): FixedLoopResult {
    const clampedDelta = Math.max(0, Math.min(rawFrameDeltaSec, this.maxFrameDelta));
    this.accumulator += clampedDelta;

    const epsilon = 1e-9;
    let stepsExecuted = 0;
    while (this.accumulator + epsilon >= this.fixedDt) {
      onFixedStep(this.fixedDt);
      this.accumulator = Math.max(0, this.accumulator - this.fixedDt);
      stepsExecuted += 1;
    }

    return {
      stepsExecuted,
      alpha: Math.min(1, this.accumulator / this.fixedDt),
    };
  }

  reset(): void {
    this.accumulator = 0;
  }
}
