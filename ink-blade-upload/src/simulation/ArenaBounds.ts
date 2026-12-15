/**
 * 擂台物理边界与角色间碰撞分离（纯逻辑，无渲染依赖）
 */

import { GAME_CONFIG } from '../config/gameConfig';
import type { FighterState } from '../core/types';

export interface ArenaBoundsConfig {
  playableRadius: number;
  boundaryWarningMargin: number;
}

const DEFAULT_ARENA_BOUNDS: ArenaBoundsConfig = {
  playableRadius: GAME_CONFIG.arena.playableRadius,
  boundaryWarningMargin: 0.35,
};

/**
 * 将角色位置约束在圆形青石擂台有效半径内，并移除朝台外方向的速度分量，
 * 保证玩家沿擂台边缘跑动时可以自然贴边滑行而不是卡死。
 */
export function constrainFighterToArena(
  fighter: FighterState,
  config: ArenaBoundsConfig = DEFAULT_ARENA_BOUNDS
): void {
  const maxCenterRadius = Math.max(0.5, config.playableRadius - fighter.radius);
  const distSq = fighter.position.x * fighter.position.x + fighter.position.z * fighter.position.z;

  if (distSq <= 1e-10) {
    fighter.nearBoundary = false;
    return;
  }

  const dist = Math.sqrt(distSq);
  fighter.nearBoundary = dist >= maxCenterRadius - config.boundaryWarningMargin;

  if (dist > maxCenterRadius) {
    const nx = fighter.position.x / dist;
    const nz = fighter.position.z / dist;
    fighter.position.x = nx * maxCenterRadius;
    fighter.position.z = nz * maxCenterRadius;

    // 仅剔除朝向擂台外侧的法向速度分量，保留切向滑行速度
    const outwardDot = fighter.velocity.x * nx + fighter.velocity.z * nz;
    if (outwardDot > 0) {
      fighter.velocity.x -= nx * outwardDot;
      fighter.velocity.z -= nz * outwardDot;
      fighter.speed = Math.hypot(fighter.velocity.x, fighter.velocity.z);
    }
  }
}

/**
 * 两名角色之间的圆柱体推挤分离，防止模型穿模重叠。
 */
export function resolveFighterSeparation(a: FighterState, b: FighterState): boolean {
  const dx = b.position.x - a.position.x;
  const dz = b.position.z - a.position.z;
  const minDist = a.radius + b.radius;
  const distSq = dx * dx + dz * dz;

  if (distSq >= minDist * minDist) {
    return false;
  }

  let nx = 0;
  let nz = 1;
  let dist = 0;

  if (distSq > 1e-8) {
    dist = Math.sqrt(distSq);
    nx = dx / dist;
    nz = dz / dist;
  }

  const overlap = minDist - dist;
  const halfPush = overlap * 0.5;

  a.position.x -= nx * halfPush;
  a.position.z -= nz * halfPush;
  b.position.x += nx * halfPush;
  b.position.z += nz * halfPush;

  // 移除双方朝向彼此的挤压速度，避免贴身抖动
  const aTowardB = a.velocity.x * nx + a.velocity.z * nz;
  if (aTowardB > 0) {
    a.velocity.x -= nx * aTowardB;
    a.velocity.z -= nz * aTowardB;
    a.speed = Math.hypot(a.velocity.x, a.velocity.z);
  }

  const bTowardA = b.velocity.x * -nx + b.velocity.z * -nz;
  if (bTowardA > 0) {
    b.velocity.x += nx * bTowardA;
    b.velocity.z += nz * bTowardA;
    b.speed = Math.hypot(b.velocity.x, b.velocity.z);
  }

  return true;
}
