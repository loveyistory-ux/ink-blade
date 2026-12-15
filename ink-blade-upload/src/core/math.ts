/**
 * 轻量数学工具（纯函数，无 Three.js 依赖，便于仿真逻辑独立测试与未来服务端复用）
 *
 * 坐标系约定（与 Three.js 右手 Y-up 一致）：
 * - +Y 为上方，地面在 Y = 0
 * - 偏航角 yaw = 0 朝向 +Z
 * - 前方向量 forward(yaw) = (sin(yaw), 0, cos(yaw))
 * - 右方向量 right(yaw)   = forward × up = (-cos(yaw), 0, sin(yaw))
 */

export interface Vec2XZ {
  x: number;
  z: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const TWO_PI = Math.PI * 2;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 帧率无关的指数平滑阻尼因子 */
export function dampFactor(rate: number, dt: number): number {
  if (dt <= 0) return 0;
  return 1 - Math.exp(-rate * dt);
}

export function damp(current: number, target: number, rate: number, dt: number): number {
  return lerp(current, target, dampFactor(rate, dt));
}

/** 将角度归一化到 (-PI, PI] */
export function normalizeAngle(angle: number): number {
  let a = angle % TWO_PI;
  if (a <= -Math.PI) a += TWO_PI;
  if (a > Math.PI) a -= TWO_PI;
  return a;
}

/** 计算从 from 到 to 的最短有符号角差 (-PI, PI] */
export function shortestAngleDiff(from: number, to: number): number {
  return normalizeAngle(to - from);
}

/** 以固定最大角速度向目标角度旋转 */
export function moveAngleTowards(current: number, target: number, maxStep: number): number {
  const diff = shortestAngleDiff(current, target);
  if (Math.abs(diff) <= maxStep) {
    return normalizeAngle(target);
  }
  return normalizeAngle(current + Math.sign(diff) * maxStep);
}

/** 以帧率无关阻尼向目标角度插值 */
export function dampAngle(current: number, target: number, rate: number, dt: number): number {
  const diff = shortestAngleDiff(current, target);
  return normalizeAngle(current + diff * dampFactor(rate, dt));
}

/** 角度线性插值（用于渲染帧插值） */
export function lerpAngle(a: number, b: number, t: number): number {
  return normalizeAngle(a + shortestAngleDiff(a, b) * t);
}

export function forwardFromYaw(yaw: number): Vec2XZ {
  return { x: Math.sin(yaw), z: Math.cos(yaw) };
}

export function rightFromYaw(yaw: number): Vec2XZ {
  return { x: -Math.cos(yaw), z: Math.sin(yaw) };
}

export function yawFromDirection(dx: number, dz: number): number {
  return Math.atan2(dx, dz);
}

export function lengthXZ(x: number, z: number): number {
  return Math.hypot(x, z);
}

export function normalizeXZ(x: number, z: number): Vec2XZ {
  const len = Math.hypot(x, z);
  if (len < 1e-6) {
    return { x: 0, z: 0 };
  }
  return { x: x / len, z: z / len };
}

export function distanceXZ(a: Vec2XZ, b: Vec2XZ): number {
  return Math.hypot(b.x - a.x, b.z - a.z);
}
