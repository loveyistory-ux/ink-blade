import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import { distanceXZ, lengthXZ } from '../src/core/math';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

describe('simulation/ArenaBounds', () => {
  const createSim = () => new WorldSimulation({ skipIntro: true, botMode: 'idle' });

  it('strictly keeps player inside circular bluestone playable radius while allowing tangential slide', () => {
    const sim = createSim();
    const maxRadius = GAME_CONFIG.arena.playableRadius - GAME_CONFIG.movement.actorRadius;

    // 持续朝后外侧(+Z)全速冲刺 4 秒，验证绝不越界
    for (let i = 0; i < 240; i++) {
      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        moveForward: -1,
        sprint: true,
      });
      sim.step();
    }

    const atEdge = sim.getSnapshot().fighters.player;
    const distFromCenter = lengthXZ(atEdge.position.x, atEdge.position.z);
    expect(distFromCenter).toBeLessThanOrEqual(maxRadius + 1e-4);
    expect(atEdge.nearBoundary).toBe(true);

    // 贴边斜向向右移动时应沿切线平滑滑动，而不是原地卡死
    const xBeforeSlide = atEdge.position.x;
    for (let i = 0; i < 30; i++) {
      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        moveForward: -1,
        moveRight: 1,
        sprint: true,
      });
      sim.step();
    }
    const afterSlide = sim.getSnapshot().fighters.player;
    expect(afterSlide.position.x).toBeGreaterThan(xBeforeSlide + 1.0);
    expect(lengthXZ(afterSlide.position.x, afterSlide.position.z)).toBeLessThanOrEqual(
      maxRadius + 1e-4
    );
  });

  it('prevents player and opponent from overlapping when colliding head-on', () => {
    const sim = createSim();
    const minDist = GAME_CONFIG.movement.actorRadius * 2;

    // 直线向对手全速冲刺 3 秒
    for (let i = 0; i < 180; i++) {
      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        moveForward: 1,
        sprint: true,
      });
      sim.step();

      const { player, opponent } = sim.getSnapshot().fighters;
      const dist = distanceXZ(player.position, opponent.position);
      expect(dist).toBeGreaterThanOrEqual(minDist - 1e-4);
    }
  });
});
