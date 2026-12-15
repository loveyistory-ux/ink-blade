import { describe, expect, it } from 'vitest';
import {
  forwardFromYaw,
  moveAngleTowards,
  normalizeAngle,
  rightFromYaw,
  shortestAngleDiff,
} from '../src/core/math';

describe('core/math', () => {
  it('wraps angles into (-PI, PI] and computes shortest arc across the seam', () => {
    expect(normalizeAngle(Math.PI * 3)).toBeCloseTo(Math.PI, 6);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI, 6);

    const diff = shortestAngleDiff(Math.PI - 0.1, -Math.PI + 0.1);
    expect(diff).toBeCloseTo(0.2, 6);

    const stepped = moveAngleTowards(Math.PI - 0.05, -Math.PI + 0.05, 0.2);
    expect(stepped).toBeCloseTo(-Math.PI + 0.05, 6);
  });

  it('keeps forward and right basis orthonormal for arbitrary yaw angles', () => {
    const samples = [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI * 0.75];
    for (const yaw of samples) {
      const f = forwardFromYaw(yaw);
      const r = rightFromYaw(yaw);
      expect(Math.hypot(f.x, f.z)).toBeCloseTo(1, 6);
      expect(Math.hypot(r.x, r.z)).toBeCloseTo(1, 6);
      // 正交性
      expect(f.x * r.x + f.z * r.z).toBeCloseTo(0, 6);
    }

    // 朝向 -Z（yaw = PI）时，屏幕右侧应为 +X
    const fNorth = forwardFromYaw(Math.PI);
    const rNorth = rightFromYaw(Math.PI);
    expect(fNorth.x).toBeCloseTo(0, 6);
    expect(fNorth.z).toBeCloseTo(-1, 6);
    expect(rNorth.x).toBeCloseTo(1, 6);
    expect(rNorth.z).toBeCloseTo(0, 6);
  });
});
