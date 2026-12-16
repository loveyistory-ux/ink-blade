/**
 * CameraController — 第三人称动作摄像机控制器（纯数学状态，与 Three.js 解耦）
 *
 * 特性：
 * - 自由环绕视角：鼠标平滑控制水平偏航 (yaw) 与俯仰 (pitch)，滚轮缩放臂长
 * - 锁定目标视角：自动越肩构图，让玩家角色与对手始终清晰同框，近身时防剧烈甩头
 * - 帧率无关的指数阻尼跟随 + 冲刺微幅动态 FOV + 防穿地约束
 */

import { GAME_CONFIG } from '../config/gameConfig';
import {
  clamp,
  damp,
  dampAngle,
  distanceXZ,
  forwardFromYaw,
  normalizeAngle,
  rightFromYaw,
  type Vec2XZ,
  type Vec3,
  yawFromDirection,
} from '../core/math';

export interface CameraPose {
  position: Vec3;
  lookAt: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
  fov: number;
}

export interface CameraUpdateParams {
  playerPos: Vec2XZ;
  opponentPos: Vec2XZ | null;
  lockedOn: boolean;
  isSprinting: boolean;
  mouseDeltaX: number;
  mouseDeltaY: number;
  wheelDelta: number;
  dt: number;
}

export class CameraController {
  private yaw: number;
  private pitch: number;
  private targetDistance: number;
  private currentDistance: number;
  private currentFov: number;
  private currentShoulderOffset: number;
  private sensitivityScale = 1.0;

  private pivot: Vec3;
  private position: Vec3;
  private lookAt: Vec3;

  constructor(initialPlayerPos: Vec2XZ = { x: 0, z: GAME_CONFIG.arena.spawnOffsetZ }) {
    const cfg = GAME_CONFIG.camera;
    this.yaw = Math.PI; // 默认朝向 -Z，直面擂台中央与对手
    this.pitch = cfg.defaultPitch;
    this.targetDistance = cfg.defaultDistance;
    this.currentDistance = cfg.defaultDistance;
    this.currentFov = cfg.fov;
    this.currentShoulderOffset = cfg.shoulderOffset;

    this.pivot = {
      x: initialPlayerPos.x,
      y: cfg.pivotHeight,
      z: initialPlayerPos.z,
    };

    const initialPose = this.computeIdealCameraCoords(
      this.pivot,
      this.yaw,
      this.pitch,
      this.currentDistance,
      this.currentShoulderOffset,
      null,
      false
    );
    this.position = { ...initialPose.position };
    this.lookAt = { ...initialPose.lookAt };
  }

  reset(
    initialPlayerPos: Vec2XZ = { x: 0, z: GAME_CONFIG.arena.spawnOffsetZ },
    initialYaw: number = Math.PI
  ): void {
    const cfg = GAME_CONFIG.camera;
    this.yaw = initialYaw;
    this.pitch = cfg.defaultPitch;
    this.targetDistance = cfg.defaultDistance;
    this.currentDistance = cfg.defaultDistance;
    this.currentFov = cfg.fov;
    this.currentShoulderOffset = cfg.shoulderOffset;

    this.pivot = {
      x: initialPlayerPos.x,
      y: cfg.pivotHeight,
      z: initialPlayerPos.z,
    };

    const pose = this.computeIdealCameraCoords(
      this.pivot,
      this.yaw,
      this.pitch,
      this.currentDistance,
      this.currentShoulderOffset,
      null,
      false
    );
    this.position = { ...pose.position };
    this.lookAt = { ...pose.lookAt };
  }

  update(params: CameraUpdateParams): CameraPose {
    const cfg = GAME_CONFIG.camera;
    const dt = Math.max(0, params.dt);

    // 1. 滚轮调距
    if (params.wheelDelta !== 0) {
      const sign = Math.sign(params.wheelDelta);
      this.targetDistance = clamp(
        this.targetDistance + sign * cfg.zoomStep,
        cfg.minDistance,
        cfg.maxDistance
      );
    }
    this.currentDistance = damp(this.currentDistance, this.targetDistance, 12, dt);

    // 2. 更新偏航角 (yaw) 与俯仰角 (pitch)
    const activeLock = params.lockedOn && params.opponentPos !== null;

    if (activeLock && params.opponentPos) {
      const dx = params.opponentPos.x - params.playerPos.x;
      const dz = params.opponentPos.z - params.playerPos.z;
      const pairDist = Math.hypot(dx, dz);

      if (pairDist > 0.35) {
        const targetYaw = yawFromDirection(dx, dz);
        // 近身时适度放缓追踪角速度，防止双方极近距离擦肩时镜头甩动
        const nearScale = clamp((pairDist - 0.35) / 2.2, 0.35, 1.0);
        this.yaw = dampAngle(this.yaw, targetYaw, cfg.lockYawFollowRate * nearScale, dt);
      }

      // 锁定状态下仍允许微调俯仰角，无输入时缓慢回归舒适对战俯角
      if (Math.abs(params.mouseDeltaY) > 0.01) {
        this.pitch = clamp(
          this.pitch + params.mouseDeltaY * cfg.mouseSensitivityY * this.sensitivityScale,
          cfg.minPitch,
          cfg.maxPitch
        );
      } else {
        this.pitch = damp(this.pitch, cfg.lockIdealPitch, cfg.lockPitchFollowRate * 0.45, dt);
      }
    } else {
      // 自由第三人称鼠标控制：鼠标右移(dx > 0) 视角顺时针右转，即 yaw 减小
      this.yaw = normalizeAngle(
        this.yaw - params.mouseDeltaX * cfg.mouseSensitivityX * this.sensitivityScale
      );
      // 鼠标上移(dy < 0) 抬头看天，即摄像机俯仰角减小
      this.pitch = clamp(
        this.pitch + params.mouseDeltaY * cfg.mouseSensitivityY * this.sensitivityScale,
        cfg.minPitch,
        cfg.maxPitch
      );
    }

    // 3. 平滑跟随主角焦点（肩胸高度）
    this.pivot.x = damp(this.pivot.x, params.playerPos.x, cfg.pivotFollowRate, dt);
    this.pivot.y = cfg.pivotHeight;
    this.pivot.z = damp(this.pivot.z, params.playerPos.z, cfg.pivotFollowRate, dt);

    // 4. 越肩偏移与冲刺 FOV 平滑过渡
    const targetShoulder = activeLock ? cfg.lockShoulderOffset : cfg.shoulderOffset;
    this.currentShoulderOffset = damp(this.currentShoulderOffset, targetShoulder, 8.5, dt);

    const targetFov = cfg.fov + (params.isSprinting ? cfg.sprintFovBoost : 0);
    this.currentFov = damp(this.currentFov, targetFov, 7.5, dt);

    // 5. 计算理想摄像机位置与注视点
    const ideal = this.computeIdealCameraCoords(
      this.pivot,
      this.yaw,
      this.pitch,
      this.currentDistance,
      this.currentShoulderOffset,
      params.opponentPos,
      activeLock
    );

    this.position.x = damp(this.position.x, ideal.position.x, cfg.positionFollowRate, dt);
    this.position.y = Math.max(
      cfg.minCameraHeight,
      damp(this.position.y, ideal.position.y, cfg.positionFollowRate, dt)
    );
    this.position.z = damp(this.position.z, ideal.position.z, cfg.positionFollowRate, dt);

    this.lookAt.x = damp(this.lookAt.x, ideal.lookAt.x, cfg.positionFollowRate, dt);
    this.lookAt.y = damp(this.lookAt.y, ideal.lookAt.y, cfg.positionFollowRate, dt);
    this.lookAt.z = damp(this.lookAt.z, ideal.lookAt.z, cfg.positionFollowRate, dt);

    return this.getPose();
  }

  private computeIdealCameraCoords(
    pivot: Vec3,
    yaw: number,
    pitch: number,
    distance: number,
    shoulderOffset: number,
    opponentPos: Vec2XZ | null,
    activeLock: boolean
  ): { position: Vec3; lookAt: Vec3 } {
    const cfg = GAME_CONFIG.camera;
    const forward = forwardFromYaw(yaw);
    const right = rightFromYaw(yaw);

    // 锁定且对手较远时，适度微增臂长让双方身姿完整入画
    let effectiveDistance = distance;
    if (activeLock && opponentPos) {
      const pairDist = distanceXZ({ x: pivot.x, z: pivot.z }, opponentPos);
      effectiveDistance = clamp(distance + (pairDist - 6.0) * 0.12, cfg.minDistance, cfg.maxDistance);
    }

    const cosPitch = Math.cos(pitch);
    const sinPitch = Math.sin(pitch);

    const camX = pivot.x - forward.x * effectiveDistance * cosPitch + right.x * shoulderOffset;
    const camY = Math.max(cfg.minCameraHeight, pivot.y + effectiveDistance * sinPitch);
    const camZ = pivot.z - forward.z * effectiveDistance * cosPitch + right.z * shoulderOffset;

    // 默认注视角色前方偏肩部一点的位置；锁定态将注视点向对手方向权重偏移
    let lookX = pivot.x + right.x * (shoulderOffset * 0.45) + forward.x * 1.4;
    let lookY = pivot.y - 0.08;
    let lookZ = pivot.z + right.z * (shoulderOffset * 0.45) + forward.z * 1.4;

    if (activeLock && opponentPos) {
      const w = cfg.lockFocusOpponentWeight;
      lookX = pivot.x * (1 - w) + opponentPos.x * w;
      lookY = pivot.y - 0.12;
      lookZ = pivot.z * (1 - w) + opponentPos.z * w;
    }

    return {
      position: { x: camX, y: camY, z: camZ },
      lookAt: { x: lookX, y: lookY, z: lookZ },
    };
  }

  setSensitivityScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.sensitivityScale = clamp(scale, 0.3, 2.5);
  }

  getSensitivityScale(): number {
    return this.sensitivityScale;
  }

  getYaw(): number {
    return this.yaw;
  }

  getPitch(): number {
    return this.pitch;
  }

  getDistance(): number {
    return this.currentDistance;
  }

  getPose(): CameraPose {
    return {
      position: { ...this.position },
      lookAt: { ...this.lookAt },
      yaw: this.yaw,
      pitch: this.pitch,
      distance: this.currentDistance,
      fov: this.currentFov,
    };
  }
}
