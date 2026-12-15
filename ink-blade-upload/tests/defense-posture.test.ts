import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import { distanceXZ } from '../src/core/math';
import type { CombatEvent } from '../src/core/types';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

function setupDuelSim(distance = 1.9): WorldSimulation {
  const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
  const snap = sim.getSnapshot();
  snap.fighters.player.position = { x: 0, z: distance * 0.5 };
  snap.fighters.player.facing = Math.PI;
  snap.fighters.opponent.position = { x: 0, z: -distance * 0.5 };
  snap.fighters.opponent.facing = 0;
  return sim;
}

describe('普通格挡、独立体力/架势、破防三阶段保护与闪避', () => {
  it('普通格挡持续耗体、松手立即解除、格挡期间不可攻击，且对白攻减伤并独立扣除 15 架势', () => {
    const sim = setupDuelSim(1.9);

    // 对手按住 G 格挡，尝试同时出白攻 -> 必须保持格挡不可出招
    sim.setInput('opponent', {
      ...createNeutralInput(0),
      blockHeld: true,
      lightAttackPressed: true,
    });
    sim.step();
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('block');

    // 玩家打出白攻一段，对手持续按住 G 格挡
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
    sim.step();

    const events: CombatEvent[] = [];
    for (let i = 0; i < 16; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      events.push(...sim.step().events);
    }

    const opp = sim.getSnapshot().fighters.opponent;
    expect(events.some((e) => e.type === 'whiteBlocked')).toBe(true);
    // 减伤：原伤害 10 -> 格挡仅扣 2 点
    expect(opp.health).toBe(100 - GAME_CONFIG.combat.attacks.lightAttack1.blockedDamage);
    // 架势独立扣除 15 点
    expect(opp.posture).toBe(100 - GAME_CONFIG.combat.attacks.lightAttack1.blockPostureDamage);
    // 体力随持续格挡独立下降，与架势数值分开
    expect(opp.stamina).toBeLessThan(98);
    expect(opp.stamina).not.toBe(opp.posture);

    // 松开 G 后立刻解除格挡态
    sim.setInput('opponent', createNeutralInput(0));
    sim.step();
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('neutral');
  });

  it('蓝色霸体攻击破坏普通格挡，并造成显著高于白攻的架势损伤', () => {
    const sim = setupDuelSim(2.0);

    // 玩家蓄力蓝霸体，对手保持按住 G 格挡
    for (let i = 0; i < 22; i++) {
      sim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      sim.step();
    }

    // 玩家松手释放蓝霸体
    const events: CombatEvent[] = [];
    for (let i = 0; i < 22; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      events.push(...sim.step().events);
    }

    const opp = sim.getSnapshot().fighters.opponent;
    expect(events.some((e) => e.type === 'blueBreakBlock')).toBe(true);
    // 蓝攻架势损伤 55 远高于白攻 15
    expect(opp.posture).toBe(100 - GAME_CONFIG.combat.attacks.heavyRelease.blockPostureDamage);
    expect(GAME_CONFIG.combat.attacks.heavyRelease.blockPostureDamage).toBeGreaterThan(
      GAME_CONFIG.combat.attacks.lightAttack1.blockPostureDamage
    );
    // 强制破除普通格挡姿态，哪怕对手一直按住 G 也不能维持 block
    expect(opp.combatPhase).not.toBe('block');
    expect(opp.health).toBe(100 - GAME_CONFIG.combat.attacks.heavyRelease.blockedDamage);
  });

  it('累计架势耗尽触发破防（击退 1.5m + 强制解格挡），且破防保护严格做到「不无敌但防无限连」', () => {
    const sim = setupDuelSim(1.8);
    // 预设对手架势仅剩 15（验证按累计架势而非受击次数触发破防）
    sim.getSnapshot().fighters.opponent.posture = 15;
    const zBeforeBreak = sim.getSnapshot().fighters.opponent.position.z;

    // 玩家打出白攻一段命中格挡 -> 架势 15 - 15 = 0 触发破防！
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
    sim.step();

    let breakTick = -1;
    for (let i = 0; i < 20; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      const s = sim.step();
      if (s.events.some((e) => e.type === 'guardBreak')) {
        breakTick = s.tick;
        break;
      }
    }

    expect(breakTick).toBeGreaterThan(0);
    const atBreak = sim.getSnapshot().fighters.opponent;
    expect(atBreak.combatPhase).toBe('guardBreakKnockback');
    // 破防后架势从较低数值（25）开始恢复，而非满值或停在 0
    expect(atBreak.posture).toBe(GAME_CONFIG.combat.posture.postGuardBreakReset);

    // 阶段一（0.30s = 18 tick）结束：击退约 1.5 米并进入阶段二（受击保护 0.35s）
    for (let i = 0; i < 18; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      sim.step();
    }
    const atStage2 = sim.getSnapshot().fighters.opponent;
    expect(atStage2.combatPhase).toBe('guardBreakProtect');
    const knockbackDist = Math.abs(atStage2.position.z - zBeforeBreak);
    expect(knockbackDist).toBeGreaterThan(1.3);
    expect(knockbackDist).toBeLessThan(1.7);

    // 阶段二受击保护核心公平性验证：
    // 1. 拉近追击命中：必须照常造成伤害（不能利用破防骗无敌帧！）
    // 2. 受到攻击绝不重置/延长阶段二硬直，到期必须准时进入阶段三恢复操作权！
    sim.getSnapshot().fighters.player.position.z = atStage2.position.z + 1.5;
    const hpBeforePunish = sim.getSnapshot().fighters.opponent.health;

    // 玩家在阶段二中立刻挥白攻追击
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.setInput('opponent', createNeutralInput(0));
    sim.step();

    // 跑满阶段二（0.35s = 21 tick，共 22 tick 确保越过边界）
    let stage2HitDealt = false;
    for (let i = 0; i < 22; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.setInput('opponent', createNeutralInput(0));
      const s = sim.step();
      if (s.events.some((e) => e.type === 'whiteHit' && e.targetId === 'opponent')) {
        stage2HitDealt = true;
      }
    }

    expect(stage2HitDealt).toBe(true);
    expect(sim.getSnapshot().fighters.opponent.health).toBeLessThan(hpBeforePunish);
    // 即使在阶段二挨了追击，阶段二也绝不延长或变成新 hitstun，已准时恢复至阶段三 neutral！
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('neutral');

    // 阶段三恢复行动权：对手立刻可以闪避脱身，杜绝破防后被无限连
    sim.setInput('opponent', { ...createNeutralInput(0), dodgePressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('dodge');
  });

  it('体力与架势会在停止消耗与脱战后各自独立恢复', () => {
    const sim = setupDuelSim(6.0);
    const player = sim.getSnapshot().fighters.player;
    player.stamina = 40;
    player.staminaRegenDelay = 0.2;
    player.posture = 50;
    player.postureRegenDelay = 0.5;

    // 经过 1.5 秒（90 tick）不格挡、不耗体、不受击
    for (let i = 0; i < 90; i++) {
      sim.step();
    }

    const after = sim.getSnapshot().fighters.player;
    expect(after.stamina).toBeGreaterThan(65);
    expect(after.posture).toBeGreaterThan(60);
  });

  it('闪避消耗体力、产生快速空间位移躲开攻击，且存在冷却无法无限连续闪避', () => {
    const sim = setupDuelSim(2.2);
    const posBefore = { ...sim.getSnapshot().fighters.player.position };

    // 对手起手白攻一段，玩家按 S + Space 向后闪避
    sim.setInput('opponent', { ...createNeutralInput(0), lightAttackPressed: true });
    sim.setInput('player', {
      ...createNeutralInput(Math.PI),
      moveForward: -1,
      dodgePressed: true,
    });
    sim.step();

    const afterStart = sim.getSnapshot().fighters.player;
    expect(afterStart.combatPhase).toBe('dodge');
    expect(afterStart.stamina).toBe(100 - GAME_CONFIG.combat.stamina.dodgeCost);

    for (let i = 0; i < 24; i++) {
      sim.step();
    }

    const afterDodge = sim.getSnapshot().fighters.player;
    // 成功靠空间位移躲出白攻范围，未掉血
    expect(afterDodge.health).toBe(100);
    expect(distanceXZ(posBefore, afterDodge.position)).toBeGreaterThan(2.6);
    expect(afterDodge.combatPhase).toBe('neutral');
    // 冷却尚未结束，立即再次按闪避必须被拒绝（防止无限连闪）
    expect(afterDodge.dodgeCooldown).toBeGreaterThan(0.1);
    sim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
  });

  it('从满架势连续格挡多轮攻击可累计触发破防，且体力归零时无法格挡、闪避、振刀或冲刺', () => {
    // 1. 从满架势（100）开始，连续格挡白攻连招直至累计架势损伤耗尽触发破防
    const sim = setupDuelSim(1.85);
    let guardBroken = false;
    let blockedHits = 0;

    for (let cycle = 0; cycle < 10 && !guardBroken; cycle++) {
      // 确保对手有足够体力维持格挡以测试纯架势破防
      sim.getSnapshot().fighters.opponent.stamina = 100;
      sim.getSnapshot().fighters.player.position = { x: 0, z: 0.9 };
      sim.getSnapshot().fighters.opponent.position = { x: 0, z: -0.9 };

      sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      sim.step();

      for (let t = 0; t < 24; t++) {
        sim.setInput('player', createNeutralInput(Math.PI));
        sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
        const s = sim.step();
        if (s.events.some((e) => e.type === 'whiteBlocked')) blockedHits += 1;
        if (s.events.some((e) => e.type === 'guardBreak')) {
          guardBroken = true;
          break;
        }
      }
    }

    expect(blockedHits).toBeGreaterThanOrEqual(6);
    expect(guardBroken).toBe(true);
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('guardBreakKnockback');

    // 2. 体力归零严格拦截所有消耗体力的动作
    const zeroSim = setupDuelSim(4.0);
    zeroSim.getSnapshot().fighters.player.stamina = 0;
    zeroSim.getSnapshot().fighters.player.staminaRegenDelay = 2.0;

    // 体力为 0 时按闪避、振刀、格挡均不得生效
    zeroSim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    zeroSim.step();
    expect(zeroSim.getSnapshot().fighters.player.combatPhase).toBe('neutral');

    zeroSim.setInput('player', { ...createNeutralInput(Math.PI), parryPressed: true });
    zeroSim.step();
    expect(zeroSim.getSnapshot().fighters.player.combatPhase).toBe('neutral');

    zeroSim.setInput('player', { ...createNeutralInput(Math.PI), blockHeld: true });
    zeroSim.step();
    expect(zeroSim.getSnapshot().fighters.player.combatPhase).toBe('neutral');

    // 体力为 0 时按住 Shift 冲刺只能以常规跑速移动，不可进入 sprint
    for (let i = 0; i < 30; i++) {
      zeroSim.setInput('player', {
        ...createNeutralInput(Math.PI),
        moveForward: 1,
        sprint: true,
      });
      zeroSim.step();
    }
    expect(zeroSim.getSnapshot().fighters.player.locomotion).toBe('run');
    expect(zeroSim.getSnapshot().fighters.player.speed).toBeLessThanOrEqual(
      GAME_CONFIG.movement.runSpeed + 0.05
    );
  });
});
