/**
 * 《墨刃》V1.1 战斗系统平衡性调整专项自动化验证（覆盖任务书测试 A / B / C / D / E）
 */

import { describe, expect, it } from 'vitest';
import { GAME_CONFIG } from '../src/config/gameConfig';
import { shortestAngleDiff } from '../src/core/math';
import type { CombatEvent } from '../src/core/types';
import { createNeutralInput, WorldSimulation } from '../src/simulation/WorldSimulation';

const DT = GAME_CONFIG.simulation.fixedDt;

function setupCloseDuel(distance = 1.85): WorldSimulation {
  const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
  const snap = sim.getSnapshot();
  snap.fighters.player.position = { x: 0, z: distance * 0.5 };
  snap.fighters.player.facing = Math.PI;
  snap.fighters.opponent.position = { x: 0, z: -distance * 0.5 };
  snap.fighters.opponent.facing = 0;
  return sim;
}

describe('V1.1 测试 A：白攻时间轴、白1→白2真连、白2→白3逃生窗口（0.15~0.18s）与缩小攻击范围', () => {
  it('A1: 白1（0.20s前摇 / 0.27s硬直）命中后，白1→白2 保持可靠真连，对手按住格挡或连按闪避均无法打断白2', () => {
    for (const defenseAction of ['block', 'dodge'] as const) {
      const sim = setupCloseDuel(1.85);
      const events: CombatEvent[] = [];

      // Tick 0: 攻方出白1
      sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      sim.setInput('opponent', createNeutralInput(0));
      events.push(...sim.step().events);

      let hit1Tick = -1;
      let hit2Tick = -1;

      for (let t = 1; t <= 42; t++) {
        // 攻方在白1进入 active 后提前点左键（尝试最快衔接白2）
        sim.setInput('player', {
          ...createNeutralInput(Math.PI),
          lightAttackPressed: t === 14 || t === 16,
        });
        // 防守方在吃下白1后的每一帧都拼命按格挡或闪避试图逃生
        sim.setInput('opponent', {
          ...createNeutralInput(0),
          blockHeld: hit1Tick > 0 && defenseAction === 'block',
          dodgePressed: hit1Tick > 0 && defenseAction === 'dodge',
        });

        const s = sim.step();
        events.push(...s.events);
        for (const ev of s.events) {
          if (ev.type === 'whiteHit' && ev.detail === 'lightAttack1') hit1Tick = s.tick;
          if (ev.type === 'whiteHit' && ev.detail === 'lightAttack2') hit2Tick = s.tick;
        }
      }

      expect(hit1Tick).toBeGreaterThan(0);
      expect(hit2Tick).toBeGreaterThan(hit1Tick);
      // 确认白1(7) + 白2(8) = 15 点真连伤害全部打实，未被格挡或闪避
      expect(sim.getSnapshot().fighters.opponent.health).toBe(100 - 7 - 8);
      expect(events.some((e) => e.type === 'whiteBlocked')).toBe(false);
    }
  });

  it('A2: 白2命中后即使攻方每帧连点缓存白3，防守方依然拥有 0.15~0.18s 有效逃生窗，可成功格挡或闪避白3', () => {
    // 1. 精确测量白2命中后，防守方首次可操作 tick 到攻方最快白3生效 tick 的实测有效逃生窗口
    const measureSim = setupCloseDuel(1.85);
    measureSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    measureSim.step();

    let hit2Tick = -1;
    let defenderFirstFreeTick = -1;
    let hit3Tick = -1;
    let wasInHitstunAfterHit2 = false;

    for (let t = 1; t <= 95; t++) {
      // 攻方疯狂每帧连点白攻，验证无法靠提前输入或 comboQueued 绕过防守窗口
      measureSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      measureSim.setInput('opponent', createNeutralInput(0));
      const s = measureSim.step();

      if (s.events.some((e) => e.type === 'whiteHit' && e.detail === 'lightAttack2')) {
        hit2Tick = s.tick;
        wasInHitstunAfterHit2 = true;
      }
      if (
        wasInHitstunAfterHit2 &&
        defenderFirstFreeTick < 0 &&
        s.tick > hit2Tick &&
        s.fighters.opponent.combatPhase === 'neutral'
      ) {
        // 本 tick 末退出 hitstun，下一 tick 的 processInputs 即可响应格挡/闪避
        defenderFirstFreeTick = s.tick + 1;
      }
      if (s.events.some((e) => e.type === 'whiteHit' && e.detail === 'lightAttack3')) {
        hit3Tick = s.tick;
        break;
      }
    }

    expect(hit2Tick).toBeGreaterThan(0);
    expect(defenderFirstFreeTick).toBeGreaterThan(hit2Tick);
    expect(hit3Tick).toBeGreaterThan(defenderFirstFreeTick);

    // 实测有效逃生窗口（包含首帧可响应与命中前帧）：必须精准落在 0.15s ~ 0.18s
    const actionableTicksBeforeHit3 = hit3Tick - defenderFirstFreeTick + 1; // 含 hit3Tick 当帧先于判定的 processInputs
    const escapeWindowSec = actionableTicksBeforeHit3 * DT;
    expect(escapeWindowSec).toBeGreaterThanOrEqual(0.15);
    expect(escapeWindowSec).toBeLessThanOrEqual(0.18);

    // 不逃生时，三段总伤害严格为 7 + 8 + 11 = 26
    expect(measureSim.getSnapshot().fighters.opponent.health).toBe(100 - 26);

    // 2. 验证防守方在白2命中后持续按住 G -> 必定成功格挡白3（仅受 2.5 削血而非 11 全伤）
    const blockSim = setupCloseDuel(1.85);
    blockSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    blockSim.step();
    let seenHit2 = false;
    let blockedHit3 = false;
    for (let t = 1; t <= 95; t++) {
      blockSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      blockSim.setInput('opponent', { ...createNeutralInput(0), blockHeld: seenHit2 });
      const s = blockSim.step();
      if (s.events.some((e) => e.type === 'whiteHit' && e.detail === 'lightAttack2')) {
        seenHit2 = true;
      }
      if (seenHit2 && s.events.some((e) => e.type === 'whiteBlocked')) {
        blockedHit3 = true;
        break;
      }
    }
    expect(blockedHit3).toBe(true);
    expect(blockSim.getSnapshot().fighters.opponent.health).toBe(100 - 7 - 8 - 2.5);

    // 3. 验证防守方在白2硬直结束前利用 0.10s 输入缓存按 Space -> 硬直中绝不误执行，恢复首帧立刻闪避成功逃脱白3
    const dodgeSim = setupCloseDuel(1.85);
    dodgeSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    dodgeSim.step();
    let hit2TickDodge = -1;
    let dodgedDuringHitstun = false;
    let dodgedAfterRecovery = false;
    let hit3Landed = false;

    for (let t = 1; t <= 95; t++) {
      const oppBefore = dodgeSim.getSnapshot().fighters.opponent;
      const inHit2StunTail =
        hit2TickDodge > 0 &&
        oppBefore.combatPhase === 'hitstun' &&
        oppBefore.phaseDuration - oppBefore.phaseTime <= 0.08;

      dodgeSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      dodgeSim.setInput('opponent', {
        ...createNeutralInput(0),
        moveRight: 1,
        dodgePressed: inHit2StunTail,
      });
      const s = dodgeSim.step();

      if (s.events.some((e) => e.type === 'whiteHit' && e.detail === 'lightAttack2')) {
        hit2TickDodge = s.tick;
      }
      if (s.events.some((e) => e.type === 'dodge' && e.actorId === 'opponent')) {
        if (oppBefore.combatPhase === 'hitstun') {
          dodgedDuringHitstun = true;
        } else {
          dodgedAfterRecovery = true;
        }
      }
      if (s.events.some((e) => e.type === 'whiteHit' && e.detail === 'lightAttack3')) {
        hit3Landed = true;
      }
    }

    expect(dodgedDuringHitstun).toBe(false);
    expect(dodgedAfterRecovery).toBe(true);
    expect(hit3Landed).toBe(false);
    expect(dodgeSim.getSnapshot().fighters.opponent.health).toBe(100 - 7 - 8);
  });

  it('A3: 缩小白攻扇形半角（58°/62°/44°）并限制出招自动转向角（最大45°），侧向绕背可有效规避白攻', () => {
    const sim = setupCloseDuel(2.0);
    // 将对手置于玩家侧后方 135°（距离 1.5m，仍在 2.6m 半径内但位于侧后方）
    const snap = sim.getSnapshot();
    snap.fighters.player.position = { x: 0, z: 0 };
    snap.fighters.player.facing = 0; // 面向 +Z
    snap.fighters.opponent.position = { x: 1.06, z: -1.06 }; // 位于 +135°（右后方，距 1.5m）

    sim.setInput('player', { ...createNeutralInput(0), lightAttackPressed: true });
    sim.step();

    // 自动转向被限制在 45° 内，绝不会瞬间甩头 135° 锁定绕背目标
    const turnedAngle = Math.abs(shortestAngleDiff(0, sim.getSnapshot().fighters.player.facing));
    expect(turnedAngle).toBeLessThanOrEqual((45 * Math.PI) / 180 + 1e-4);

    for (let i = 0; i < 25; i++) sim.step();
    // 玩家挥空，对手绕背成功未受任何伤害
    expect(sim.getSnapshot().fighters.opponent.health).toBe(100);
  });
});

describe('V1.1 测试 B：闪避无敌帧（0.14s）独立生效、到期恢复受击、耗体 22 与防连闪', () => {
  it('B1: 闪避前 0.14s 无敌帧内贴脸吃白攻 0 伤害、0 硬直、0 击退；0.14s 后立即恢复正常受击判定', () => {
    // 1. 无敌帧内贴脸吃白1（强行钉住双方距离 1.2m，纯粹测试无敌帧而非空间位移）
    const invSim = setupCloseDuel(1.2);
    // 对手先起手白1（前摇 0.20s = 12 tick）
    invSim.setInput('opponent', { ...createNeutralInput(0), lightAttackPressed: true });
    invSim.step();
    for (let i = 0; i < 7; i++) invSim.step();

    // 在第 8 tick（白1 即将命中前 4 tick = 0.067s），玩家按 Space 闪避进入 0.14s 无敌帧
    invSim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    invSim.step();
    expect(invSim.getSnapshot().fighters.player.combatPhase).toBe('dodge');
    expect(invSim.getSnapshot().fighters.player.isDodgeInvincible).toBe(true);
    expect(invSim.getSnapshot().fighters.player.stamina).toBe(100 - 22);

    // 期间固定双方贴脸 1.2m，白1 全程扫过玩家处于无敌帧内的位置
    for (let i = 0; i < 7; i++) {
      invSim.getSnapshot().fighters.player.position = { x: 0, z: 0.6 };
      invSim.getSnapshot().fighters.opponent.position = { x: 0, z: -0.6 };
      invSim.step();
    }

    // 确认 0 伤害、未进入 hitstun（仍在 dodge 中，未被白攻打断或击退）
    expect(invSim.getSnapshot().fighters.player.health).toBe(100);
    expect(invSim.getSnapshot().fighters.player.combatPhase).toBe('dodge');

    // 2. 无敌帧结束后（phaseTime >= 0.14s，处于 dodge 恢复期），贴脸吃白1必须立刻恢复正常受击判定
    const vulnSim = setupCloseDuel(1.2);
    // 玩家先按 Space 闪避，跑过 10 tick (0.167s > 0.14s 无敌帧已结束但仍在 0.40s 闪避后摇内)
    vulnSim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    vulnSim.step();
    // 对手在第 1 tick 出白1（将在第 13 tick = 玩家闪避第 0.217s 时进入 active，此时无敌帧已过期）
    vulnSim.setInput('opponent', { ...createNeutralInput(0), lightAttackPressed: true });
    vulnSim.step();

    for (let i = 0; i < 16; i++) {
      vulnSim.getSnapshot().fighters.player.position = { x: 0, z: 0.6 };
      vulnSim.getSnapshot().fighters.opponent.position = { x: 0, z: -0.6 };
      vulnSim.step();
    }

    expect(vulnSim.getSnapshot().fighters.player.isDodgeInvincible).toBe(false);
    expect(vulnSim.getSnapshot().fighters.player.health).toBe(100 - 7);
    expect(vulnSim.getSnapshot().fighters.player.combatPhase).toBe('hitstun');
  });

  it('B2: 闪避后存在恢复期与冷却，无法连续无成本无限闪避；且闪避无敌帧不绕过破防硬直', () => {
    const sim = setupCloseDuel(3.0);
    sim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.stamina).toBe(78);

    // 闪避总时长 0.40s (24 tick) 结束瞬间，冷却仍有 0.35s，不可连闪
    for (let i = 0; i < 25; i++) sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
    sim.setInput('player', { ...createNeutralInput(Math.PI), dodgePressed: true });
    sim.step();
    expect(sim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
    expect(sim.getSnapshot().fighters.player.isDodgeInvincible).toBe(false);

    // 破防阶段一/二中按闪避绝不可获得无敌帧或打断破防
    const gbSim = setupCloseDuel(1.8);
    gbSim.getSnapshot().fighters.opponent.posture = 15;
    gbSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    gbSim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
    gbSim.step();
    for (let i = 0; i < 15; i++) {
      gbSim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      gbSim.step();
    }
    expect(gbSim.getSnapshot().fighters.opponent.combatPhase).toBe('guardBreakKnockback');

    gbSim.setInput('opponent', { ...createNeutralInput(0), dodgePressed: true });
    gbSim.step();
    expect(gbSim.getSnapshot().fighters.opponent.combatPhase).toBe('guardBreakKnockback');
    expect(gbSim.getSnapshot().fighters.opponent.isDodgeInvincible).toBe(false);
  });
});

describe('V1.1 测试 C：蓝霸体提前至 0.18s 生效，但最低释放时间保持 0.32s', () => {
  it('C1: 蓄力 0.18s 前可被白攻打断；0.18s~0.32s 期间已获霸体抗白攻但不可释放蓝攻；0.32s 后可释放且仍被红振刀反制', () => {
    // 1. 0.10s (< 0.18s) 尚无霸体 -> 白攻直接打断蓄力
    const earlySim = setupCloseDuel(1.8);
    earlySim.setInput('opponent', { ...createNeutralInput(0), lightAttackPressed: true });
    earlySim.step();
    // 让对手白1 先跑 8 tick，再让玩家开始蓄力（碰撞发生时玩家仅蓄力 0.067s < 0.18s）
    for (let i = 0; i < 7; i++) earlySim.step();
    for (let i = 0; i < 6; i++) {
      earlySim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      earlySim.step();
    }
    expect(earlySim.getSnapshot().fighters.player.combatPhase).toBe('hitstun');

    // 2. 0.18s ~ 0.32s 期间：已获霸体（hasHyperArmor=true），但 chargeReady=false 不可释放蓝攻
    const midSim = setupCloseDuel(1.85);
    for (let i = 0; i < 11; i++) {
      midSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      midSim.step();
    }
    const at183ms = midSim.getSnapshot().fighters.player;
    expect(at183ms.combatPhase).toBe('heavyCharge');
    expect(at183ms.hasHyperArmor).toBe(true);
    expect(at183ms.chargeReady).toBe(false);

    // 此时提前松手（0.20s < 0.32s）必须视为假动作取消而非释放蓝攻
    midSim.setInput('player', createNeutralInput(Math.PI));
    const cancelSnap = midSim.step();
    expect(cancelSnap.fighters.player.combatPhase).toBe('neutral');
    expect(cancelSnap.events.some((e) => e.type === 'chargeCancel')).toBe(true);

    // 3. 在 0.18s~0.32s 霸体蓄力窗口内承受白1命中：蓝蓄力绝不被打断且承受 50% 换血伤害（霸体不等于无敌）
    const armorTradeSim = setupCloseDuel(1.85);
    // 第 0 tick 双方同时起手：玩家开始蓝蓄力，对手出白1（0.20s = 12 tick 后命中；玩家于 0.183s = 11 tick 已获霸体！）
    armorTradeSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
    armorTradeSim.setInput('opponent', { ...createNeutralInput(0), lightAttackPressed: true });
    armorTradeSim.step();

    const tradeEvents: CombatEvent[] = [];
    for (let i = 0; i < 14; i++) {
      armorTradeSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      armorTradeSim.setInput('opponent', createNeutralInput(0));
      tradeEvents.push(...armorTradeSim.step().events);
    }

    expect(tradeEvents.some((e) => e.type === 'whiteTradeHyperArmor')).toBe(true);
    expect(armorTradeSim.getSnapshot().fighters.player.combatPhase).toBe('heavyCharge');
    expect(armorTradeSim.getSnapshot().fighters.player.health).toBe(100 - 7 * 0.5);

    // 玩家继续蓄到 >= 0.32s 松手释放蓝攻，同时验证对手仍可用红色振刀 F 完美反制
    for (let i = 0; i < 6; i++) {
      armorTradeSim.setInput('player', { ...createNeutralInput(Math.PI), heavyAttackHeld: true });
      armorTradeSim.step();
    }
    expect(armorTradeSim.getSnapshot().fighters.player.chargeReady).toBe(true);

    // 松手释放蓝攻
    armorTradeSim.setInput('player', createNeutralInput(Math.PI));
    armorTradeSim.step();
    expect(armorTradeSim.getSnapshot().fighters.player.combatPhase).toBe('heavyRelease');

    // 对手等 6 tick 后按 F 振刀反制
    for (let i = 0; i < 6; i++) armorTradeSim.step();
    armorTradeSim.setInput('opponent', { ...createNeutralInput(0), parryPressed: true });
    armorTradeSim.step();

    let parried = false;
    for (let i = 0; i < 12; i++) {
      const s = armorTradeSim.step();
      if (s.events.some((e) => e.type === 'parrySuccess')) {
        parried = true;
        break;
      }
    }
    expect(parried).toBe(true);
    expect(armorTradeSim.getSnapshot().fighters.player.combatPhase).toBe('parriedStun');
  });
});

describe('V1.1 测试 E：白攻体力消耗（6/7/10）命中/格挡/落空一致扣除、无漏洞且体力不足拦招', () => {
  it('E1: 白1/白2/白3 严格扣除 6/7/10 体力（落空与命中一致），连点不重复扣费且体力不足拒绝出招', () => {
    // 1. 空挥三段（距离 8m 绝不命中）-> 体力精确按 100 -> 94 -> 87 -> 77 扣除
    const whiffSim = setupCloseDuel(8.0);
    whiffSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    whiffSim.step();
    expect(whiffSim.getSnapshot().fighters.player.stamina).toBe(94);

    // 期间疯狂连点左键，在白1未到 0.26s 衔接窗前绝不重复扣体
    for (let i = 0; i < 14; i++) {
      whiffSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      whiffSim.step();
    }
    expect(whiffSim.getSnapshot().fighters.player.stamina).toBe(94);

    // 到达白1连招窗（第 16 tick）衔接白2 -> 扣除 7 点至 87
    whiffSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    whiffSim.step();
    expect(whiffSim.getSnapshot().fighters.player.combatPhase).toBe('lightAttack2');
    expect(whiffSim.getSnapshot().fighters.player.stamina).toBe(87);

    // 到达白2连招窗（21 tick 后）衔接白3 -> 扣除 10 点至 77
    for (let i = 0; i < 20; i++) whiffSim.step();
    whiffSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    whiffSim.step();
    expect(whiffSim.getSnapshot().fighters.player.combatPhase).toBe('lightAttack3');
    expect(whiffSim.getSnapshot().fighters.player.stamina).toBe(77);

    // 2. 体力不足时无法发起对应白攻（例如体力仅剩 5 点无法起白1；仅剩 9 点无法接白3）
    const lowSim = setupCloseDuel(1.9);
    lowSim.getSnapshot().fighters.player.stamina = 5;
    lowSim.getSnapshot().fighters.player.staminaRegenDelay = 2.0;
    lowSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    lowSim.step();
    expect(lowSim.getSnapshot().fighters.player.combatPhase).toBe('neutral');
    expect(lowSim.getSnapshot().fighters.player.stamina).toBe(5);

    // 体力 20 点：够打白1(6) + 白2(7) = 13，剩余 7 点不够白3(10)，不能打出白3
    const partialSim = setupCloseDuel(1.9);
    partialSim.getSnapshot().fighters.player.stamina = 20;
    partialSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    partialSim.step();
    expect(partialSim.getSnapshot().fighters.player.stamina).toBe(14);
    for (let i = 0; i < 16; i++) partialSim.step();
    partialSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    partialSim.step();
    expect(partialSim.getSnapshot().fighters.player.combatPhase).toBe('lightAttack2');
    expect(partialSim.getSnapshot().fighters.player.stamina).toBe(7);

    for (let i = 0; i < 21; i++) partialSim.step();
    partialSim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    partialSim.step();
    // 体力 7 < 10，拒绝启动白3，体力保持 7 不会扣成负数
    expect(partialSim.getSnapshot().fighters.player.combatPhase).not.toBe('lightAttack3');
    expect(partialSim.getSnapshot().fighters.player.stamina).toBe(7);
  });
});

describe('V1.1 测试 D：既有破防机制完全不受本次平衡修改影响', () => {
  it('D1: 连续格挡累计架势归零仍触发 1.5m 击退 + 阶段一(0.30s)/阶段二(0.35s)受击保护（不无敌但防无限硬直）与低位恢复', () => {
    const sim = setupCloseDuel(1.85);
    sim.getSnapshot().fighters.opponent.posture = 15;
    const zBefore = sim.getSnapshot().fighters.opponent.position.z;

    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
    sim.step();

    let broke = false;
    for (let i = 0; i < 16; i++) {
      sim.setInput('player', createNeutralInput(Math.PI));
      sim.setInput('opponent', { ...createNeutralInput(0), blockHeld: true });
      const s = sim.step();
      if (s.events.some((e) => e.type === 'guardBreak')) {
        broke = true;
        break;
      }
    }
    expect(broke).toBe(true);
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('guardBreakKnockback');
    expect(sim.getSnapshot().fighters.opponent.isDodgeInvincible).toBe(false);
    expect(sim.getSnapshot().fighters.opponent.posture).toBe(25);

    // 阶段一 0.30s = 18 tick 后完成 ~1.5m 击退并进入阶段二 guardBreakProtect
    for (let i = 0; i < 18; i++) sim.step();
    const stage2Opp = sim.getSnapshot().fighters.opponent;
    expect(stage2Opp.combatPhase).toBe('guardBreakProtect');
    expect(Math.abs(stage2Opp.position.z - zBefore)).toBeGreaterThan(1.3);

    // 阶段二受击保护：白1破防后 0.30s 内无缝接白2追击，照常吃白2 8点伤害（不无敌），且阶段二 0.35s 准时恢复行动权不延长硬直
    sim.getSnapshot().fighters.player.position.z = stage2Opp.position.z + 1.5;
    const hpBefore = stage2Opp.health;
    sim.setInput('opponent', createNeutralInput(0));
    sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
    sim.step();
    for (let i = 0; i < 22; i++) sim.step();
    expect(sim.getSnapshot().fighters.opponent.health).toBe(
      hpBefore - GAME_CONFIG.combat.attacks.lightAttack2.damage
    );
    expect(sim.getSnapshot().fighters.opponent.combatPhase).toBe('neutral');
  });
});
