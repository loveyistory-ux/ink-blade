import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import type { CombatEvent } from '../src/core/types';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

function setupDuelSim(distance = 2.4): WorldSimulation {
  const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
  const snap = sim.getSnapshot();
  snap.fighters.player.position = { x: 0, z: distance * 0.5 };
  snap.fighters.player.facing = Math.PI;
  snap.fighters.opponent.position = { x: 0, z: -distance * 0.5 };
  snap.fighters.opponent.facing = 0;
  return sim;
}

describe('第三阶段战斗打磨：判定调优、蓄力提示、输入预缓存与反击窗口平衡', () => {
  it('蓝霸体蓄力准确派发 chargeStart 与 chargeReady 事件以驱动清晰蓄力光效与音效', () => {
    const sim = setupDuelSim(3.0);
    const events: CombatEvent[] = [];

    for (let i = 0; i < 24; i++) {
      sim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      events.push(...sim.step().events);
    }

    const startEvents = events.filter((e) => e.type === 'chargeStart');
    const readyEvents = events.filter((e) => e.type === 'chargeReady');
    expect(startEvents.length).toBe(1);
    expect(readyEvents.length).toBe(1);
    // chargeReady 应在 0.32s（约第 19~20 tick）准时触发一次且不重复刷屏
    expect(readyEvents[0].tick).toBeGreaterThanOrEqual(19);
    expect(readyEvents[0].tick).toBeLessThanOrEqual(21);
  });

  it('从实战接敌距离 2.4m 起手的三段白攻可凭前踏位移自然全中（无二三段莫名挥空）', () => {
    const sim = setupDuelSim(2.4);
    const hits: CombatEvent[] = [];

    // 第 1 段
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    hits.push(...sim.step().events);
    for (let i = 0; i < 15; i++) hits.push(...sim.step().events);

    // 第 2 段
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    hits.push(...sim.step().events);
    for (let i = 0; i < 15; i++) hits.push(...sim.step().events);

    // 第 3 段
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    hits.push(...sim.step().events);
    for (let i = 0; i < 40; i++) hits.push(...sim.step().events);

    const whiteHits = hits.filter((e) => e.type === 'whiteHit');
    expect(whiteHits.length).toBe(3);
    const expectedDmg =
      GAME_CONFIG.combat.attacks.lightAttack1.damage +
      GAME_CONFIG.combat.attacks.lightAttack2.damage +
      GAME_CONFIG.combat.attacks.lightAttack3.damage;
    expect(sim.getSnapshot().fighters.opponent.health).toBe(100 - expectedDmg);
  });

  it('振刀成功后的 0.80s 攻方硬直窗口内，防守方可稳定打出两段白攻反击且对手到期准时恢复', () => {
    const sim = setupDuelSim(2.1);

    // 对手蓄力后释放蓝霸体
    for (let i = 0; i < 22; i++) {
      sim.setInput('opponent', { ...createNeutralInput(0), heavyAttackHeld: true });
      sim.step();
    }
    sim.setInput('opponent', createNeutralInput(0));
    sim.step();

    // 玩家在合适时机按 F 成功振刀
    for (let i = 0; i < 6; i++) sim.step();
    sim.setInput('player', { ...createNeutralInput(Math.PI), parryPressed: true });
    sim.step();

    let parried = false;
    for (let i = 0; i < 12; i++) {
      const s = sim.step();
      if (s.events.some((e) => e.type === 'parrySuccess')) {
        parried = true;
        break;
      }
    }
    expect(parried).toBe(true);

    // 利用 0.10s 动作预缓存，防守方提前在 parryCounterReady 末段按左键即可无缝接出两段白攻反击
    for (let i = 0; i < 3; i++) sim.step();
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();

    for (let i = 0; i < 18; i++) sim.step();
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();

    for (let i = 0; i < 25; i++) sim.step();

    // 两段白攻反击共计 22 点回报伤害
    expect(sim.getSnapshot().fighters.opponent.health).toBe(
      100 -
        GAME_CONFIG.combat.attacks.lightAttack1.damage -
        GAME_CONFIG.combat.attacks.lightAttack2.damage
    );
  });

  it('动作预缓存（0.10s）在受击硬直末段生效，可无缝脱身闪避且回合结束时自动解除格挡', () => {
    const sim = setupDuelSim(2.0);
    // 手动将玩家置于仅剩 3 tick (0.05s) 的 hitstun 末段
    const p = sim.getSnapshot().fighters.player;
    p.combatPhase = 'hitstun';
    p.phaseTime = 0.25;
    p.phaseDuration = 0.3;

    // 提前 0.05s 按下 Space 闪避，进入预缓存
    sim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('hitstun');
    expect(sim.getSnapshot().fighters.player.bufferedAction).toBe('dodge');

    // 再推进 4 tick（hitstun 结束的下一逻辑步）应无缝消费预缓存直接进入 dodge
    for (let i = 0; i < 4; i++) sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('dodge');

    // 验证回合结束后（roundOver，非交锋态）格挡姿态自动退出，不会卡死
    const endSim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
    endSim.setInput('player', { ...createNeutralInput(Math.PI), blockHeld: true });
    endSim.step();
    expect(endSim.getSnapshot().fighters.player.combatPhase).toBe('block');

    endSim.getSnapshot().match.roundTimer = 0.01;
    endSim.getSnapshot().fighters.player.health = 90;
    endSim.getSnapshot().fighters.opponent.health = 50;
    for (let i = 0; i < 3; i++) {
      endSim.setInput('player', { ...createNeutralInput(Math.PI), blockHeld: true });
      endSim.step();
    }
    expect(endSim.getSnapshot().match.phase).toBe('roundOver');
    expect(endSim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
  });
});
