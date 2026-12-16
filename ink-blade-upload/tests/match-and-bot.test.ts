import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import type { CombatEvent } from '../src/core/types';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

describe('比赛流程、胜负判定与人机攻防循环测试', () => {
  it('完整走通开场提示 -> 交锋击倒 -> 比分累加 -> 两胜结算全流程', () => {
    const sim = new WorldSimulation({ skipIntro: false, manualOpponent: true, botMode: 'idle' });
    expect(sim.getSnapshot().match.phase).toBe('intro');
    expect(sim.getSnapshot().match.scores).toEqual({ player: 0, opponent: 0 });

    // 跑完开场提示（1.35s = 81 tick）进入 fighting
    for (let i = 0; i < 85; i++) sim.step();
    expect(sim.getSnapshot().match.phase).toBe('fighting');

    // 第一回合：拉近并把对手打到 0 血 -> 墨客 1:0 领先进入 roundOver
    const snap1 = sim.getSnapshot();
    snap1.fighters.player.position = { x: 0, z: 0.9 };
    snap1.fighters.opponent.position = { x: 0, z: -0.9 };
    snap1.fighters.opponent.health = GAME_CONFIG.combat.attacks.lightAttack1.damage;

    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();
    for (let i = 0; i < 18; i++) sim.step();

    expect(sim.getSnapshot().fighters.opponent.health).toBe(0);
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('defeated');
    expect(sim.getSnapshot().match.phase).toBe('roundOver');
    expect(sim.getSnapshot().match.scores).toEqual({ player: 1, opponent: 0 });

    // 等回合过渡（2.2s）+ 第二回合开场（1.35s）进入第二回合 fighting，血量恢复满值
    for (let i = 0; i < 225; i++) sim.step();
    expect(sim.getSnapshot().match.roundNumber).toBe(2);
    expect(sim.getSnapshot().match.phase).toBe('fighting');
    expect(sim.getSnapshot().fighters.opponent.health).toBe(100);

    // 第二回合再次击倒 -> 2:0 结束整场比赛并判玩家胜利
    const snap2 = sim.getSnapshot();
    snap2.fighters.player.position = { x: 0, z: 0.9 };
    snap2.fighters.opponent.position = { x: 0, z: -0.9 };
    snap2.fighters.opponent.health = GAME_CONFIG.combat.attacks.lightAttack1.damage;

    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();
    for (let i = 0; i < 18; i++) sim.step();

    expect(sim.getSnapshot().match.phase).toBe('matchOver');
    expect(sim.getSnapshot().match.scores).toEqual({ player: 2, opponent: 0 });
    expect(sim.getSnapshot().match.matchWinner).toBe('player');
  });

  it('超时按剩余血量正确判定回合胜负', () => {
    const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
    sim.getSnapshot().fighters.player.health = 82;
    sim.getSnapshot().fighters.opponent.health = 65;
    sim.getSnapshot().match.roundTimer = 0.05;

    for (let i = 0; i < 5; i++) sim.step();
    expect(sim.getSnapshot().match.phase).toBe('roundOver');
    expect(sim.getSnapshot().match.lastRoundWinner).toBe('player');
    expect(sim.getSnapshot().match.scores.player).toBe(1);
  });

  it('实战人机 AI 能主动接敌并完成真实攻防循环（攻击/格挡/蓄力/走位）', () => {
    const sim = new WorldSimulation({ skipIntro: true, botMode: 'duel' });
    const events: CombatEvent[] = [];

    // 模拟一名会前进、出白攻、偶发格挡的测试玩家与实战 AI 对打 12 秒
    for (let tick = 0; tick < 720; tick++) {
      const snap = sim.getSnapshot();
      if (snap.match.phase !== 'fighting') break;

      const dist = Math.hypot(
        snap.fighters.opponent.position.x - snap.fighters.player.position.x,
        snap.fighters.opponent.position.z - snap.fighters.player.position.z
      );

      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        lockedOn: true,
        moveForward: dist > 2.3 ? 1 : 0,
        lightAttackPressed: dist <= 2.5 && tick % 35 === 0,
        blockHeld: tick % 90 > 60 && tick % 90 < 85,
      });
      events.push(...sim.step().events);
    }

    // 实战人机应真正发起攻击且与玩家产生真实伤害/防御交互
    expect(events.some((e) => e.actorId === 'opponent' && e.type === 'attackStart')).toBe(true);
    const combatContacts = events.filter(
      (e) =>
        e.type === 'whiteHit' ||
        e.type === 'blueHit' ||
        e.type === 'whiteBlocked' ||
        e.type === 'blueBreakBlock' ||
        e.type === 'parrySuccess'
    );
    expect(combatContacts.length).toBeGreaterThan(2);
  });

  it('陪练模式（蓝攻桩/格挡桩/振刀桩）可稳定测试各项核心克制循环', () => {
    // 1. 蓝攻桩 -> 玩家看准蓝霸体起手按 F 成功振刀
    const blueSim = new WorldSimulation({ skipIntro: true, botMode: 'blueDummy' });
    blueSim.getSnapshot().fighters.player.position = { x: 0, z: 1.0 };
    blueSim.getSnapshot().fighters.opponent.position = { x: 0, z: -1.0 };

    let parried = false;
    for (let t = 0; t < 180; t++) {
      const opp = blueSim.getSnapshot().fighters.opponent;
      const shouldParry = opp.combatPhase === 'heavyRelease' && opp.phaseTime >= 0.08 && opp.phaseTime <= 0.14;
      blueSim.setInput('player', {
        ...createNeutralInput(Math.PI),
        lockedOn: true,
        parryPressed: shouldParry,
      });
      const s = blueSim.step();
      if (s.events.some((e) => e.type === 'parrySuccess' && e.actorId === 'player')) {
        parried = true;
        break;
      }
    }
    expect(parried).toBe(true);

    // 2. 振刀桩 -> 玩家用白攻打断其振刀
    const parrySim = new WorldSimulation({ skipIntro: true, botMode: 'parryDummy' });
    parrySim.getSnapshot().fighters.player.position = { x: 0, z: 1.0 };
    parrySim.getSnapshot().fighters.opponent.position = { x: 0, z: -1.0 };

    let interrupted = false;
    for (let t = 0; t < 180; t++) {
      const opp = parrySim.getSnapshot().fighters.opponent;
      parrySim.setInput('player', {
        ...createNeutralInput(Math.PI),
        lockedOn: true,
        lightAttackPressed: opp.combatPhase === 'parryActive',
      });
      const s = parrySim.step();
      if (s.events.some((e) => e.type === 'whiteInterruptParry')) {
        interrupted = true;
        break;
      }
    }
    expect(interrupted).toBe(true);
  });
});
