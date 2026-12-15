import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import { FixedTimestepLoop } from '../src/core/fixedLoop';
import { distanceXZ, shortestAngleDiff, yawFromDirection } from '../src/core/math';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

describe('simulation/PlayerController & WorldSimulation', () => {
  const createSim = () => new WorldSimulation({ skipIntro: true, botMode: 'idle' });

  it('moves camera-relatively with WASD and normalizes diagonal speed', () => {
    const sim = createSim();
    const startZ = sim.getSnapshot().fighters.player.position.z;

    // 镜头朝 -Z 时，按 W 应向 -Z 前进（靠近对手）
    for (let i = 0; i < 30; i++) {
      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        sequence: i + 1,
        moveForward: 1,
      });
      sim.step();
    }
    const afterForward = sim.getSnapshot().fighters.player;
    expect(afterForward.position.z).toBeLessThan(startZ - 1.5);
    expect(Math.abs(afterForward.position.x)).toBeLessThan(0.01);
    expect(afterForward.speed).toBeCloseTo(GAME_CONFIG.movement.runSpeed, 2);
    expect(afterForward.locomotion).toBe('run');

    // 验证斜向移动（W + D）不会超速
    sim.reset();
    for (let i = 0; i < 45; i++) {
      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        sequence: i + 1,
        moveForward: 1,
        moveRight: 1,
      });
      sim.step();
    }
    const afterDiag = sim.getSnapshot().fighters.player;
    expect(afterDiag.position.x).toBeGreaterThan(1.0);
    expect(afterDiag.position.z).toBeLessThan(startZ - 1.0);
    expect(afterDiag.speed).toBeCloseTo(GAME_CONFIG.movement.runSpeed, 2);
  });

  it('accelerates smoothly, sprints with Shift, and stops crisply without sliding forever', () => {
    const sim = createSim();

    // 首帧不应瞬移至满速（有物理加速度）
    sim.setInput('player', { ...createNeutralInput(Math.PI), moveForward: 1, sprint: true });
    sim.step();
    const tick1Speed = sim.getSnapshot().fighters.player.speed;
    expect(tick1Speed).toBeGreaterThan(0.2);
    expect(tick1Speed).toBeLessThan(GAME_CONFIG.movement.runSpeed);

    // 持续按住 Shift + W 达到冲刺速率
    for (let i = 0; i < 40; i++) {
      sim.setInput('player', { ...createNeutralInput(Math.PI), moveForward: 1, sprint: true });
      sim.step();
    }
    const sprinting = sim.getSnapshot().fighters.player;
    expect(sprinting.speed).toBeCloseTo(GAME_CONFIG.movement.sprintSpeed, 2);
    expect(sprinting.locomotion).toBe('sprint');

    // 松开方向键后应在 0.35 秒内干净停步归零
    for (let i = 0; i < 21; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.step();
    }
    const stopped = sim.getSnapshot().fighters.player;
    expect(stopped.speed).toBe(0);
    expect(stopped.locomotion).toBe('idle');
  });

  it('smoothly turns toward movement direction in free mode and faces opponent during lock-on strafe', () => {
    const sim = createSim();

    // 自由模式按 D 向 +X 移动，角色应平滑转向 +X (yaw = +PI/2)
    for (let i = 0; i < 40; i++) {
      sim.setInput('player', { ...createNeutralInput(Math.PI), moveRight: 1 });
      sim.step();
    }
    const freeRight = sim.getSnapshot().fighters.player;
    expect(Math.abs(shortestAngleDiff(freeRight.facing, Math.PI / 2))).toBeLessThan(0.05);

    // 开启锁定按 D 横向绕步，角色始终面向对手且进入 lockStrafe 状态
    sim.reset();
    for (let i = 0; i < 45; i++) {
      const snap = sim.getSnapshot();
      const camYaw = yawFromDirection(
        snap.fighters.opponent.position.x - snap.fighters.player.position.x,
        snap.fighters.opponent.position.z - snap.fighters.player.position.z
      );
      sim.setInput('player', {
        ...createNeutralInput(camYaw),
        moveRight: 1,
        lockedOn: true,
      });
      sim.step();
    }

    const lockedSnap = sim.getSnapshot();
    const { player, opponent } = lockedSnap.fighters;
    const expectedFacingToOpp = yawFromDirection(
      opponent.position.x - player.position.x,
      opponent.position.z - player.position.z
    );
    expect(player.locomotion).toBe('lockStrafe');
    expect(Math.abs(shortestAngleDiff(player.facing, expectedFacingToOpp))).toBeLessThan(0.06);
    // 横向绕步局部右速度应显著大于局部前速度
    expect(Math.abs(player.localRightSpeed)).toBeGreaterThan(3.0);

    // 对手也应平滑转向注视绕行中的玩家
    const expectedOppFacing = yawFromDirection(
      player.position.x - opponent.position.x,
      player.position.z - opponent.position.z
    );
    expect(Math.abs(shortestAngleDiff(opponent.facing, expectedOppFacing))).toBeLessThan(0.15);
  });

  it('produces identical movement trajectories at 60Hz and 144Hz render rates via FixedTimestepLoop', () => {
    const runAtFps = (fps: number) => {
      const sim = createSim();
      const loop = new FixedTimestepLoop();
      const totalSec = 1.0;
      const frames = fps;
      const frameDt = totalSec / frames;

      for (let f = 0; f < frames; f++) {
        sim.setInput('player', {
          ...createNeutralInput(Math.PI),
          sequence: f + 1,
          moveForward: 1,
          moveRight: 1,
          sprint: true,
        });
        loop.advance(frameDt, (dt) => sim.step(dt));
      }
      return sim.getSnapshot();
    };

    const snap60 = runAtFps(60);
    const snap144 = runAtFps(144);

    expect(snap60.tick).toBe(60);
    expect(snap144.tick).toBe(60);
    expect(distanceXZ(snap60.fighters.player.position, snap144.fighters.player.position)).toBeLessThan(
      1e-5
    );
  });
});
