import { describe, expect, it } from 'vitest';
import { CameraController } from '../src/camera/CameraController';
import { GAME_CONFIG } from '../src/config/gameConfig';
import { shortestAngleDiff, yawFromDirection } from '../src/core/math';

describe('camera/CameraController', () => {
  it('rotates yaw clockwise on rightward mouse movement and clamps pitch & height', () => {
    const cam = new CameraController({ x: 0, z: 5.5 });
    const initialYaw = cam.getYaw();

    // 鼠标右移 (dx > 0) 应减小 yaw（顺时针右转视角）
    const poseAfterRight = cam.update({
      playerPos: { x: 0, z: 5.5 },
      opponentPos: { x: 0, z: -5.5 },
      lockedOn: false,
      isSprinting: false,
      mouseDeltaX: 120,
      mouseDeltaY: 0,
      wheelDelta: 0,
      dt: 1 / 60,
    });
    expect(shortestAngleDiff(initialYaw, poseAfterRight.yaw)).toBeLessThan(-0.15);

    // 极端向下/向上拖拽均应严格限制在 pitch 范围与最小离地高度内
    for (let i = 0; i < 40; i++) {
      cam.update({
        playerPos: { x: 0, z: 5.5 },
        opponentPos: { x: 0, z: -5.5 },
        lockedOn: false,
        isSprinting: false,
        mouseDeltaX: 0,
        mouseDeltaY: -800,
        wheelDelta: 0,
        dt: 1 / 60,
      });
    }
    const lowPose = cam.getPose();
    expect(lowPose.pitch).toBeGreaterThanOrEqual(GAME_CONFIG.camera.minPitch - 1e-6);
    expect(lowPose.position.y).toBeGreaterThanOrEqual(GAME_CONFIG.camera.minCameraHeight - 1e-6);

    for (let i = 0; i < 40; i++) {
      cam.update({
        playerPos: { x: 0, z: 5.5 },
        opponentPos: { x: 0, z: -5.5 },
        lockedOn: false,
        isSprinting: false,
        mouseDeltaX: 0,
        mouseDeltaY: 800,
        wheelDelta: 0,
        dt: 1 / 60,
      });
    }
    expect(cam.getPitch()).toBeLessThanOrEqual(GAME_CONFIG.camera.maxPitch + 1e-6);
  });

  it('tracks opponent smoothly in lock-on mode and respects zoom & sprint FOV', () => {
    const cam = new CameraController({ x: 4, z: 4 });
    const playerPos = { x: 4, z: 4 };
    const opponentPos = { x: -4, z: -4 };
    const idealYaw = yawFromDirection(opponentPos.x - playerPos.x, opponentPos.z - playerPos.z);

    // 开启锁定持续更新 1.5 秒，镜头水平角应对准对手且焦点偏移向双方之间
    for (let i = 0; i < 90; i++) {
      cam.update({
        playerPos,
        opponentPos,
        lockedOn: true,
        isSprinting: true,
        mouseDeltaX: 0,
        mouseDeltaY: 0,
        wheelDelta: i < 20 ? -120 : 0, // 拉近滚轮
        dt: 1 / 60,
      });
    }

    const pose = cam.getPose();
    expect(Math.abs(shortestAngleDiff(pose.yaw, idealYaw))).toBeLessThan(0.05);
    // 锁定注视点应落在玩家与对手之间（而非纯玩家原点）
    expect(pose.lookAt.x).toBeLessThan(playerPos.x - 1.5);
    expect(pose.lookAt.z).toBeLessThan(playerPos.z - 1.5);
    // 滚轮拉近应停在最小距离下限，冲刺 FOV 应高于基础 FOV
    expect(pose.distance).toBeGreaterThanOrEqual(GAME_CONFIG.camera.minDistance - 0.05);
    expect(pose.distance).toBeLessThan(GAME_CONFIG.camera.defaultDistance - 1.5);
    expect(pose.fov).toBeGreaterThan(GAME_CONFIG.camera.fov + 3.0);
  });
});
