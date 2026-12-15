/**
 * PlayerController — 角色三维平面移动、冲刺耗体、格挡/蓄力慢步、锁定步法与平滑转向逻辑
 * 严格与渲染解耦，仅读写 FighterState 与 FighterInputCommand。
 */

import { GAME_CONFIG } from '../config/gameConfig';
import {
  forwardFromYaw,
  lengthXZ,
  moveAngleTowards,
  normalizeXZ,
  rightFromYaw,
  shortestAngleDiff,
  yawFromDirection,
} from '../core/math';
import type { FighterInputCommand, FighterState } from '../core/types';
import type { StaminaSystem } from './StaminaSystem';

const SPEED_EPSILON = 0.08;
const INPUT_DEADZONE = 0.01;

export class PlayerController {
  /**
   * 推进单个角色一帧固定逻辑步长的常规移动与转向（受战斗状态机速度上限与体力约束）
   */
  stepFighter(
    fighter: FighterState,
    input: FighterInputCommand,
    target: FighterState | null,
    dt: number,
    options: {
      speedCap?: number | null;
      stamina?: StaminaSystem;
      allowSprint?: boolean;
    } = {}
  ): void {
    const cfg = GAME_CONFIG.movement;
    const prevFacing = fighter.facing;
    const speedCap = options.speedCap ?? null;
    const allowSprint = options.allowSprint ?? speedCap === null;

    // 1. 解析锁定目标
    const isLocked = input.lockedOn && target !== null;
    fighter.lockedTargetId = isLocked && target ? target.id : null;

    // 2. 将 WASD 映射到世界 XZ 方向（基于当前摄像机水平朝向）
    const camForward = forwardFromYaw(input.cameraYaw);
    const camRight = rightFromYaw(input.cameraYaw);

    const rawWishX = camForward.x * input.moveForward + camRight.x * input.moveRight;
    const rawWishZ = camForward.z * input.moveForward + camRight.z * input.moveRight;
    const wishLen = lengthXZ(rawWishX, rawWishZ);
    const hasMoveInput = wishLen > INPUT_DEADZONE;
    const wishDir = hasMoveInput ? normalizeXZ(rawWishX, rawWishZ) : { x: 0, z: 0 };

    // 3. 计算冲刺资格（接入独立体力系统：体力归零时无法继续冲刺）
    let isSprinting = false;
    if (hasMoveInput && input.sprint && allowSprint) {
      if (!options.stamina || options.stamina.hasAny(fighter)) {
        isSprinting = true;
        if (options.stamina) {
          const remaining = options.stamina.drainContinuous(
            fighter,
            GAME_CONFIG.combat.stamina.sprintCostPerSec,
            dt
          );
          if (!remaining) {
            isSprinting = false;
          }
        }
      }
    }

    // 4. 计算目标速率（区分自由跑动、Shift 冲刺、锁定步法、格挡/蓄力慢步）
    let maxSpeed: number = cfg.runSpeed;

    if (speedCap !== null) {
      maxSpeed = speedCap;
      isSprinting = false;
    } else if (isSprinting) {
      maxSpeed = cfg.sprintSpeed;
    } else if (isLocked && target && hasMoveInput) {
      const toTarget = normalizeXZ(
        target.position.x - fighter.position.x,
        target.position.z - fighter.position.z
      );
      const forwardDot = wishDir.x * toTarget.x + wishDir.z * toTarget.z;
      const absForward = Math.abs(forwardDot);
      const sideWeight = Math.sqrt(Math.max(0, 1 - forwardDot * forwardDot));
      const axialSpeed = forwardDot >= 0 ? cfg.lockForwardSpeed : cfg.lockBackwardSpeed;
      maxSpeed = axialSpeed * absForward + cfg.lockStrafeSpeed * sideWeight;
    }

    const desiredVx = wishDir.x * maxSpeed;
    const desiredVz = wishDir.z * maxSpeed;

    // 5. 带地面惯性的加减速逼近
    const dvx = desiredVx - fighter.velocity.x;
    const dvz = desiredVz - fighter.velocity.z;
    const dvLen = lengthXZ(dvx, dvz);
    const accelRate = hasMoveInput ? cfg.acceleration : cfg.deceleration;
    const maxDeltaV = accelRate * dt;

    if (dvLen <= maxDeltaV || dvLen < 1e-6) {
      fighter.velocity.x = desiredVx;
      fighter.velocity.z = desiredVz;
    } else {
      const ratio = maxDeltaV / dvLen;
      fighter.velocity.x += dvx * ratio;
      fighter.velocity.z += dvz * ratio;
    }

    fighter.speed = lengthXZ(fighter.velocity.x, fighter.velocity.z);
    if (!hasMoveInput && fighter.speed < SPEED_EPSILON) {
      fighter.velocity.x = 0;
      fighter.velocity.z = 0;
      fighter.speed = 0;
    }

    // 6. 积分位置
    fighter.position.x += fighter.velocity.x * dt;
    fighter.position.z += fighter.velocity.z * dt;

    // 7. 平滑转向：格挡/蓄力/锁定时面对对手；自由跑动与冲刺朝向移动方向
    let desiredFacing = fighter.facing;
    let turnSpeed: number = cfg.turnSpeed;
    const faceTarget = (isLocked && !isSprinting) || fighter.combatPhase === 'block' || fighter.combatPhase === 'heavyCharge';

    if (faceTarget && target) {
      const dx = target.position.x - fighter.position.x;
      const dz = target.position.z - fighter.position.z;
      if (dx * dx + dz * dz > 1e-6) {
        desiredFacing = yawFromDirection(dx, dz);
        turnSpeed = cfg.lockTurnSpeed;
      }
    } else if (hasMoveInput) {
      desiredFacing = yawFromDirection(wishDir.x, wishDir.z);
      turnSpeed = isSprinting ? cfg.sprintTurnSpeed : cfg.turnSpeed;
    }

    fighter.facing = moveAngleTowards(fighter.facing, desiredFacing, turnSpeed * dt);
    fighter.turnRate = dt > 0 ? shortestAngleDiff(prevFacing, fighter.facing) / dt : 0;

    // 8. 投影局部前后/左右速度
    const bodyForward = forwardFromYaw(fighter.facing);
    const bodyRight = rightFromYaw(fighter.facing);
    fighter.localForwardSpeed =
      fighter.velocity.x * bodyForward.x + fighter.velocity.z * bodyForward.z;
    fighter.localRightSpeed =
      fighter.velocity.x * bodyRight.x + fighter.velocity.z * bodyRight.z;

    // 9. 更新移动状态机标签
    if (fighter.speed < SPEED_EPSILON) {
      fighter.locomotion = 'idle';
    } else if (isSprinting && fighter.speed > cfg.runSpeed * 1.08) {
      fighter.locomotion = 'sprint';
    } else if ((isLocked || speedCap !== null) && !isSprinting) {
      fighter.locomotion = 'lockStrafe';
    } else {
      fighter.locomotion = 'run';
    }
  }

  /**
   * 静止待机模式：仅保持平滑面向对手，不主动位移
   */
  stepStandingOpponent(opponent: FighterState, player: FighterState, dt: number): void {
    const prevFacing = opponent.facing;
    const dx = player.position.x - opponent.position.x;
    const dz = player.position.z - opponent.position.z;

    if (dx * dx + dz * dz > 1e-6) {
      const desiredFacing = yawFromDirection(dx, dz);
      opponent.facing = moveAngleTowards(
        opponent.facing,
        desiredFacing,
        GAME_CONFIG.movement.turnSpeed * 0.65 * dt
      );
    }

    opponent.turnRate = dt > 0 ? shortestAngleDiff(prevFacing, opponent.facing) / dt : 0;

    const decel = GAME_CONFIG.movement.deceleration * dt;
    const speed = lengthXZ(opponent.velocity.x, opponent.velocity.z);
    if (speed <= decel || speed < SPEED_EPSILON) {
      opponent.velocity.x = 0;
      opponent.velocity.z = 0;
      opponent.speed = 0;
    } else {
      const scale = (speed - decel) / speed;
      opponent.velocity.x *= scale;
      opponent.velocity.z *= scale;
      opponent.speed = speed - decel;
    }

    opponent.position.x += opponent.velocity.x * dt;
    opponent.position.z += opponent.velocity.z * dt;
    opponent.localForwardSpeed = 0;
    opponent.localRightSpeed = 0;
    opponent.locomotion = 'idle';
    opponent.lockedTargetId = player.id;
  }
}
