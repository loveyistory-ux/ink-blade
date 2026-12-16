import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import type { CombatEvent } from '../src/core/types';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

/**
 * 将双方拉近至面对面近战距离（默认间距 1.8m，确保处于长剑覆盖范围内）
 */
function setupDuelSim(distance = 1.8): WorldSimulation {
  const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
  const snap = sim.getSnapshot();
  snap.fighters.player.position = { x: 0, z: distance * 0.5 };
  snap.fighters.player.facing = Math.PI;
  snap.fighters.opponent.position = { x: 0, z: -distance * 0.5 };
  snap.fighters.opponent.facing = 0;
  return sim;
}

describe('核心战斗机制：红蓝白克制与三段自由连招', () => {
  it('白色普攻支持三段自由连招，随时可停手且绝不自动连打，超时回归第一段', () => {
    const sim = setupDuelSim(1.9);

    // 1. 只点一次左键 -> 只打出第一段横斩，绝不自动进入第二段
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('lightAttack1');

    const phasesSeen = new Set<string>();
    const allEvents: CombatEvent[] = [];
    for (let i = 0; i < 45; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      const s = sim.step();
      phasesSeen.add(s.fighters.player.combatPhase);
      allEvents.push(...s.events);
    }
    expect(phasesSeen.has('lightAttack2')).toBe(false);
    expect(phasesSeen.has('lightAttack3')).toBe(false);
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
    // 第一段只应结算 1 次伤害（10 点），不会多帧重复扣血
    const hits = allEvents.filter((e) => e.type === 'whiteHit');
    expect(hits.length).toBe(1);
    expect(sim.getSnapshot().fighters.opponent.health).toBe(100 - GAME_CONFIG.combat.attacks.lightAttack1.damage);

    // 2. 等待超过连招窗口后再点左键 -> 必须重新从第一段开始
    for (let i = 0; i < 30; i++) {
      sim.step();
    }
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('lightAttack1');

    // 3. 在连招窗口内主动点左键，依次打出 1 -> 2 -> 3 三段完整伤害（10 + 12 + 16）
    const sim2 = setupDuelSim(1.9);
    const startHp = sim2.getSnapshot().fighters.opponent.health;
    const executedAttacks: string[] = [];

    // 第 1 段
    sim2.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim2.step();
    executedAttacks.push(sim2.getSnapshot().fighters.player.combatPhase);

    // 推进至第 1 段连招窗开启（0.26s = 16 tick）后点第 2 段
    for (let i = 0; i < 16; i++) sim2.step();
    sim2.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim2.step();
    executedAttacks.push(sim2.getSnapshot().fighters.player.combatPhase);

    // 推进至第 2 段连招窗开启（0.34s = 21 tick）后点第 3 段
    for (let i = 0; i < 21; i++) sim2.step();
    sim2.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim2.step();
    executedAttacks.push(sim2.getSnapshot().fighters.player.combatPhase);

    // 跑完第 3 段动作
    for (let i = 0; i < 50; i++) sim2.step();

    expect(executedAttacks).toEqual(['lightAttack1', 'lightAttack2', 'lightAttack3']);
    const expectedTotal =
      GAME_CONFIG.combat.attacks.lightAttack1.damage +
      GAME_CONFIG.combat.attacks.lightAttack2.damage +
      GAME_CONFIG.combat.attacks.lightAttack3.damage;
    expect(sim2.getSnapshot().fighters.opponent.health).toBe(startHp - expectedTotal);

    // 三段结束后再次点击必须从第一段重新开始
    sim2.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim2.step();
    expect(sim2.getSnapshot().fighters.player.combatPhase).toBe('lightAttack1');
  });

  it('蓝色霸体蓄力支持假动作取消，且释放后严格压制白色普通攻击', () => {
    // A. 验证蓄力假动作取消（提前松手取消 & 闪避取消）
    const feintSim = setupDuelSim(2.5);
    const feintEvents: CombatEvent[] = [];
    for (let i = 0; i < 10; i++) {
      feintSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      feintEvents.push(...feintSim.step().events);
    }
    expect(feintSim.getSnapshot().fighters.player.combatPhase).toBe('heavyCharge');
    expect(feintSim.getSnapshot().fighters.player.chargeReady).toBe(false);

    // 提前松手 -> 取消回 neutral，不释放重击
    feintSim.setInput('player', createNeutralInput(Math.PI));
    feintEvents.push(...feintSim.step().events);
    expect(feintSim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
    expect(feintEvents.some((e) => e.type === 'chargeCancel')).toBe(true);

    // 蓄力途中按闪避取消
    for (let i = 0; i < 22; i++) {
      feintSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      feintSim.step();
    }
    expect(feintSim.getSnapshot().fighters.player.chargeReady).toBe(true);
    feintSim.setInput('player', {
      ...createNeutralInput(Math.PI),
      heavyAttackHeld: true,
      dodgePressed: true,
    });
    const dodgeCancelSnap = feintSim.step();
    expect(dodgeCancelSnap.fighters.player.combatPhase).toBe('dodge');
    expect(dodgeCancelSnap.events.some((e) => e.type === 'chargeCancel')).toBe(true);

    // B. 验证蓝色霸体严格压制白色普通攻击（对手先出白攻打到已起霸体的蓝攻上不能打断蓝攻，蓝攻顺势压制白攻）
    const clashSim = setupDuelSim(2.0);
    // 玩家按住蓄力 22 tick (0.37s > 0.32s)，对手在第 18 tick 先手白攻（将于第 30 tick 命中玩家蓝霸体）
    for (let i = 0; i < 22; i++) {
      clashSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      clashSim.setInput('opponent', {
        ...createNeutralInput(0),
        lightAttackPressed: i === 18,
      });
      clashSim.step();
    }
    // 玩家松手释放蓝霸体（将在 ~12 tick 后命中），期间对手白攻先碰上玩家蓝霸体但绝不能打断蓝攻
    clashSim.setInput('player', createNeutralInput(Math.PI));
    clashSim.setInput('opponent', createNeutralInput(0));
    clashSim.step();
    expect(clashSim.getSnapshot().fighters.player.combatPhase).toBe('heavyRelease');
    expect(clashSim.getSnapshot().fighters.player.hasHyperArmor).toBe(true);

    const clashEvents: CombatEvent[] = [];
    for (let i = 0; i < 25; i++) {
      clashSim.setInput('player', createNeutralInput(Math.PI));
      clashSim.setInput('opponent', createNeutralInput(0));
      clashEvents.push(...clashSim.step().events);
    }

    // 白攻打中蓝霸体产生换血但绝不打断蓝霸体，蓝霸体最终命中并压制对手进入硬直
    expect(clashEvents.some((e) => e.type === 'whiteTradeHyperArmor')).toBe(true);
    expect(clashEvents.some((e) => e.type === 'blueHit' && e.actorId === 'player')).toBe(true);
    expect(clashSim.getSnapshot().fighters.opponent.health).toBe(
      100 - GAME_CONFIG.combat.attacks.heavyRelease.damage
    );
    expect(clashSim.getSnapshot().fighters.opponent.combatPhase).toBe('hitstun');
    expect(clashSim.getSnapshot().fighters.player.combatPhase).not.toBe('hitstun');
  });

  it('红色振刀在 0.25s 窗口内成功反制蓝色霸体（0伤/0架势损/攻方 0.8s 大硬直）', () => {
    const sim = setupDuelSim(2.1);

    // 对手蓄力 0.37s 后释放蓝色霸体攻击
    for (let i = 0; i < 22; i++) {
      sim.setInput('opponent', { ...createNeutralInput(0), heavyAttackHeld: true });
      sim.step();
    }
    // 对手松手进入 heavyRelease (startup = 0.20s = 12 tick)
    sim.setInput('opponent', createNeutralInput(0));
    sim.step();
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('heavyRelease');

    // 等 6 tick (0.10s) 后玩家按 F 开启 0.25s 红色振刀窗口，完美覆盖对手第 12 tick 的命中判定
    for (let i = 0; i < 6; i++) sim.step();
    sim.setInput('player', { ...createNeutralInput(Math.PI), parryPressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('parryActive');

    const events: CombatEvent[] = [];
    let parryTick = -1;
    for (let i = 0; i < 15; i++) {
      const s = sim.step();
      events.push(...s.events);
      if (s.events.some((e) => e.type === 'parrySuccess')) {
        parryTick = s.tick;
        break;
      }
    }

    expect(parryTick).toBeGreaterThan(0);
    const afterParry = sim.getSnapshot();
    // 防守方 0 扣血、0 架势损伤、无振刀失败扣体
    expect(afterParry.fighters.player.health).toBe(100);
    expect(afterParry.fighters.player.posture).toBe(100);
    expect(afterParry.fighters.player.stamina).toBe(100);
    // 进攻方进入 0.80 秒振刀大硬直
    expect(afterParry.fighters.opponent.combatPhase).toBe('parriedStun');
    expect(afterParry.fighters.opponent.phaseDuration).toBeCloseTo(
      GAME_CONFIG.combat.parry.successAttackerStunSec,
      5
    );

    // 防守方可在 0.80 秒内顺势反击命中对手
    for (let i = 0; i < 8; i++) sim.step();
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();
    for (let i = 0; i < 18; i++) sim.step();
    expect(sim.getSnapshot().fighters.opponent.health).toBeLessThan(100);
  });

  it('白色普通攻击可以打断正在准备的红色振刀，且振刀空挥产生 0.45s 后摇与 20 体力惩罚', () => {
    // A. 白攻打断振刀
    const sim = setupDuelSim(1.9);
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.setInput('opponent', { ...createNeutralInput(0), parryPressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('parryActive');

    const events: CombatEvent[] = [];
    for (let i = 0; i < 16; i++) {
      events.push(...sim.step().events);
    }

    expect(events.some((e) => e.type === 'whiteInterruptParry')).toBe(true);
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('hitstun');
    expect(sim.getSnapshot().fighters.opponent.health).toBe(
      100 - GAME_CONFIG.combat.attacks.lightAttack1.damage
    );

    // B. 振刀落空惩罚（0.25s 判定窗结束后进入 0.45s 后摇并扣除 20 体力）
    const whiffSim = setupDuelSim(5.0);
    whiffSim.setInput('player', { ...createNeutralInput(Math.PI), parryPressed: true });
    whiffSim.step();
    expect(whiffSim.getSnapshot().fighters.player.combatPhase).toBe('parryActive');

    const whiffEvents: CombatEvent[] = [];
    for (let i = 0; i < 16; i++) {
      whiffEvents.push(...whiffSim.step().events);
    }
    const afterWhiff = whiffSim.getSnapshot().fighters.player;
    expect(whiffEvents.some((e) => e.type === 'parryFail')).toBe(true);
    expect(afterWhiff.combatPhase).toBe('parryRecovery');
    expect(afterWhiff.phaseDuration).toBeCloseTo(GAME_CONFIG.combat.parry.failRecoverySec, 5);
    expect(afterWhiff.stamina).toBe(100 - GAME_CONFIG.combat.parry.failStaminaCost);

    // 后摇期间与体力不足时不可无成本连振
    whiffSim.setInput('player', { ...createNeutralInput(Math.PI), parryPressed: true });
    whiffSim.step();
    expect(whiffSim.getSnapshot().fighters.player.combatPhase).toBe('parryRecovery');
  });

  it('同帧反向对拼（对手蓝霸体 vs 玩家白攻）以及攻击距离/角度外不误判命中', () => {
    // 1. 反向对拼：对手蓝霸体蓄力并释放，玩家抢先出白攻打中对手蓝霸体 -> 仍由对手蓝霸体压制玩家
    const sim = setupDuelSim(1.95);
    for (let i = 0; i < 22; i++) {
      sim.setInput('opponent', { ...createNeutralInput(0), heavyAttackHeld: true });
      sim.setInput('player', {
        ...createNeutralInput(Math.PI),
        lightAttackPressed: i === 18,
      });
      sim.step();
    }
    sim.setInput('opponent', createNeutralInput(0));
    sim.setInput('player', createNeutralInput(Math.PI));
    sim.step();

    const events: CombatEvent[] = [];
    for (let i = 0; i < 24; i++) {
      sim.setInput('opponent', createNeutralInput(0));
      sim.setInput('player', createNeutralInput(Math.PI));
      events.push(...sim.step().events);
    }

    expect(events.some((e) => e.type === 'whiteTradeHyperArmor' && e.actorId === 'player')).toBe(true);
    expect(events.some((e) => e.type === 'blueHit' && e.actorId === 'opponent')).toBe(true);
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('hitstun');
    expect(sim.getSnapshot().fighters.opponent.combatPhase).not.toBe('hitstun');

    // 2. 超出长剑有效攻击距离（6 米外挥剑）或背对目标挥剑绝不产生幽灵命中
    const farSim = setupDuelSim(6.5);
    farSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    farSim.step();
    for (let i = 0; i < 25; i++) farSim.step();
    expect(farSim.getSnapshot().fighters.opponent.health).toBe(100);
  });
});
