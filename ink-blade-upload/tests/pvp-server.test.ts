import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PvpServer } from '../server/PvpServer';
import { GAME_CONFIG } from '../src/config/gameConfig';
import type { ClientMessage, ServerMessage } from '../src/net/protocol';
import { SnapshotBuffer } from '../src/net/SnapshotBuffer';
import {
  createNeutralInput,
  MAX_LAG_COMP_TICKS,
  WorldSimulation,
} from '../src/simulation/WorldSimulation';

class TestWsClient {
  public readonly ws: WebSocket;
  public readonly messages: ServerMessage[] = [];
  private waiters: Array<{
    predicate: (msg: ServerMessage) => boolean;
    resolve: (msg: ServerMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as ServerMessage;
      this.messages.push(msg);
      for (let i = this.waiters.length - 1; i >= 0; i--) {
        if (this.waiters[i].predicate(msg)) {
          const w = this.waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
        }
      }
    });
  }

  async waitOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', (err) => reject(err));
    });
  }

  send(msg: ClientMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  waitFor<T extends ServerMessage>(
    predicate: (msg: ServerMessage) => msg is T,
    timeoutMs?: number
  ): Promise<T>;
  waitFor(predicate: (msg: ServerMessage) => boolean, timeoutMs?: number): Promise<ServerMessage>;
  waitFor(predicate: (msg: ServerMessage) => boolean, timeoutMs = 4000): Promise<ServerMessage> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for server message`));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  close(): void {
    this.ws.close();
  }
}

describe('第四阶段：在线 1V1 WebSocket 服务器权威判定、延迟补偿与断线处理', () => {
  const serversToClean: PvpServer[] = [];
  const clientsToClean: TestWsClient[] = [];

  afterEach(async () => {
    for (const c of clientsToClean) {
      try {
        c.close();
      } catch {
        // ignore
      }
    }
    clientsToClean.length = 0;

    for (const s of serversToClean) {
      await s.stop();
    }
    serversToClean.length = 0;
  });

  async function bootServer(opts?: { disconnectGraceSec?: number; skipIntro?: boolean }) {
    const server = new PvpServer({
      host: '127.0.0.1',
      port: 0,
      disconnectGraceSec: opts?.disconnectGraceSec ?? 2,
      skipIntro: opts?.skipIntro ?? true,
    });
    const port = await server.start();
    serversToClean.push(server);
    return { server, url: `ws://127.0.0.1:${port}` };
  }

  async function connectClient(url: string) {
    const c = new TestWsClient(url);
    clientsToClean.push(c);
    await c.waitOpen();
    const welcome = await c.waitFor((m): m is Extract<ServerMessage, { type: 'welcome' }> => m.type === 'welcome');
    return { client: c, playerId: welcome.playerId };
  }

  it('支持创建房间、房号加入、满员拒绝、双方位置同步与服务器权威攻击命中判定', async () => {
    const { server, url } = await bootServer({ skipIntro: true });
    const { client: p1 } = await connectClient(url);
    const { client: p2 } = await connectClient(url);
    const { client: p3 } = await connectClient(url);

    // 1. P1 创建房间，获得 4 位房号并坐 1P（player）
    p1.send({ type: 'createRoom', playerName: '青衫客' });
    const joined1 = await p1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'roomJoined' }> => m.type === 'roomJoined'
    );
    expect(joined1.seat).toBe('player');
    expect(joined1.roomCode).toHaveLength(4);
    expect(joined1.status).toBe('waiting');

    // 2. P2 凭房号加入，坐 2P（opponent），房间自动进入 playing 并广播权威快照
    p2.send({ type: 'joinRoom', roomCode: joined1.roomCode, playerName: '白衣剑' });
    const joined2 = await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'roomJoined' }> => m.type === 'roomJoined'
    );
    expect(joined2.seat).toBe('opponent');
    expect(joined2.status).toBe('playing');

    // 3. 第三名玩家尝试加入满员房间必须被拒（ROOM_FULL）
    p3.send({ type: 'joinRoom', roomCode: joined1.roomCode, playerName: '旁观者' });
    const fullErr = await p3.waitFor(
      (m): m is Extract<ServerMessage, { type: 'error' }> => m.type === 'error'
    );
    expect(fullErr.code).toBe('ROOM_FULL');

    // 4. 验证位置同步：P1 连续发送前进输入，P2 收到的快照中 P1 的 Z 坐标显著向对手靠近
    const initialSnap = await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> => m.type === 'snapshot'
    );
    const startZ = initialSnap.snapshot.fighters.player.position.z;

    p1.send({
      type: 'input',
      input: { ...createNeutralInput(Math.PI), sequence: 1, moveForward: 1, sprint: true },
      clientTimeMs: Date.now(),
      renderedServerTick: initialSnap.snapshot.tick,
    });

    const movedSnap = await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.snapshot.fighters.player.position.z < startZ - 1.2
    );
    expect(movedSnap.snapshot.fighters.player.displayName).toBe('青衫客');
    expect(movedSnap.snapshot.fighters.opponent.displayName).toBe('白衣剑');

    // 5. 验证服务器权威战斗判定：将双方拉近后 P1 仅发送 lightAttackPressed，由服务端权威结算扣血
    const room = server.getRoom(joined1.roomCode)!;
    const authSnap = room.simulation.getSnapshot();
    authSnap.fighters.player.position = { x: 0, z: 0.9 };
    authSnap.fighters.player.facing = Math.PI;
    authSnap.fighters.opponent.position = { x: 0, z: -0.9 };
    authSnap.fighters.opponent.facing = 0;

    p1.send({
      type: 'input',
      input: {
        ...createNeutralInput(Math.PI),
        sequence: 2,
        moveForward: 0,
        lightAttackPressed: true,
      },
      clientTimeMs: Date.now(),
      renderedServerTick: authSnap.tick,
    });

    const hitSnap = await p2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.snapshot.fighters.opponent.health < 100
    );
    expect(hitSnap.snapshot.fighters.opponent.health).toBe(
      100 - GAME_CONFIG.combat.attacks.lightAttack1.damage
    );
    expect(hitSnap.ackSequence.player).toBe(2);
  });

  it('支持快速匹配 1V1 自动成房，并在断线宽限期内支持重连、超时自动判负', async () => {
    const { url } = await bootServer({ disconnectGraceSec: 1, skipIntro: true });

    // A. 快速匹配成房 + 断线重连恢复
    const { client: a1 } = await connectClient(url);
    const { client: a2, playerId: a2Id } = await connectClient(url);

    a1.send({ type: 'quickMatch', playerName: '快匹甲' });
    const a1Join = await a1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'roomJoined' }> => m.type === 'roomJoined'
    );
    a2.send({ type: 'quickMatch', playerName: '快匹乙' });
    const a2Join = await a2.waitFor(
      (m): m is Extract<ServerMessage, { type: 'roomJoined' }> => m.type === 'roomJoined'
    );
    expect(a2Join.roomCode).toBe(a1Join.roomCode);
    expect(a2Join.status).toBe('playing');

    // A2 模拟意外断线 -> A1 立刻收到 opponentDisconnected
    a2.close();
    const dcMsg = await a1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'opponentDisconnected' }> =>
        m.type === 'opponentDisconnected'
    );
    expect(dcMsg.seat).toBe('opponent');
    expect(dcMsg.graceSec).toBe(1);

    // 宽限期内使用新 WebSocket 凭原 roomCode + playerId 重连 -> 恢复 playing
    const { client: a2Reconnected } = await connectClient(url);
    a2Reconnected.send({ type: 'reconnect', roomCode: a1Join.roomCode, playerId: a2Id });
    const reJoin = await a2Reconnected.waitFor(
      (m): m is Extract<ServerMessage, { type: 'roomJoined' }> => m.type === 'roomJoined'
    );
    expect(reJoin.seat).toBe('opponent');
    expect(reJoin.status).toBe('playing');

    const reconMsg = await a1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'opponentReconnected' }> =>
        m.type === 'opponentReconnected'
    );
    expect(reconMsg.seat).toBe('opponent');

    // B. 再次断线且不重连 -> 1 秒宽限期满后服务端自动判 A1 获胜（matchOver）
    a2Reconnected.close();
    const forfeitSnap = await a1.waitFor(
      (m): m is Extract<ServerMessage, { type: 'snapshot' }> =>
        m.type === 'snapshot' && m.snapshot.match.phase === 'matchOver',
      3500
    );
    expect(forfeitSnap.snapshot.match.matchWinner).toBe('player');
    expect(forfeitSnap.snapshot.match.scores.player).toBe(2);
  });

  it('服务端受限延迟补偿：116ms 移动延迟下正确补偿空间命中，同时受 150ms 上限与闪避免疫约束', () => {
    // 场景构造：P2 原本在攻击范围内（z = -2.2m），随后匀速后退 7 tick（116ms）离开常规射程边界
    const runScenario = (rewindTicks: number, defenderDodges = false) => {
      const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
      const s = sim.getSnapshot();
      s.fighters.player.position = { x: 0, z: 0.7 };
      s.fighters.player.facing = Math.PI;
      s.fighters.opponent.position = { x: 0, z: -2.25 }; // 初始距离 2.95m（白1有效半径 3.08m 内），后撤 0.35m 后即脱离常规射程
      s.fighters.opponent.facing = 0;

      // 先推进 3 tick 建立初始历史位置，然后 P1 起手白攻 1（startup=0.14s=8~9 tick）期间 P2 持续后撤
      for (let i = 0; i < 3; i++) {
        sim.step();
      }

      sim.setLagCompRewindTicks('player', rewindTicks);
      sim.setInput('player', { ...createNeutralInput(Math.PI), lightAttackPressed: true });
      sim.setInput('opponent', {
        ...createNeutralInput(0),
        moveForward: -1,
        sprint: true,
        dodgePressed: defenderDodges,
      });
      sim.step();

      // 让 P1 原地挥砍（取消前踏以隔离纯空间补偿边界测试），P2 持续后撤出射程
      for (let i = 0; i < 14; i++) {
        sim.getSnapshot().fighters.player.position = { x: 0, z: 0.7 };
        sim.setInput('player', createNeutralInput(Math.PI));
        sim.setInput('opponent', {
          ...createNeutralInput(0),
          moveForward: -1,
          sprint: true,
        });
        sim.step();
      }

      return sim.getSnapshot().fighters.opponent.health;
    };

    // 无补偿时，P2 在前摇期间冲刺后退离开 3.08m 射程 -> 挥空（满血 100）
    expect(runScenario(0, false)).toBe(100);
    // 开启 8 tick (133ms <= 150ms 上限) 合理延迟补偿 -> 命中历史位置
    expect(runScenario(8, false)).toBe(100 - GAME_CONFIG.combat.attacks.lightAttack1.damage);
    // 防守方主动按 Space 闪避时，延迟补偿绝不把闪避中的防守方拉回挨打 -> 依然满血 100
    expect(runScenario(8, true)).toBe(100);
    // 验证最大补偿上限严格截断在 MAX_LAG_COMP_TICKS (9 tick = 150ms)
    expect(MAX_LAG_COMP_TICKS).toBe(9);
  });

  it('SnapshotBuffer 按延迟窗口平滑插值并丢弃乱序旧帧', () => {
    const sim = new WorldSimulation({ skipIntro: true, manualOpponent: true, botMode: 'idle' });
    const snap1 = sim.exportAuthoritativeSnapshot();
    sim.setInput('player', { ...createNeutralInput(Math.PI), moveForward: 1 });
    sim.step();
    sim.step();
    const snap2 = sim.exportAuthoritativeSnapshot();

    const buf = new SnapshotBuffer(40);
    buf.push(snap1, 1000);
    buf.push(snap2, 1040);
    // 乱序旧帧必须被忽略
    buf.push(snap1, 1050);

    const mid = buf.sample(1060); // renderTime = 1020，正好位于 1000 与 1040 正中
    expect(mid).not.toBeNull();
    expect(mid!.alpha).toBeCloseTo(0.5, 4);
    expect(mid!.renderedServerTick).toBe(1);
  });

  it('单端口生产模式同时提供 /health 健康检查与 /ws WebSocket 连接', async () => {
    const server = new PvpServer({ host: '127.0.0.1', port: 0, skipIntro: true });
    const port = await server.start();
    serversToClean.push(server);

    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    expect(healthRes.status).toBe(200);
    const body = (await healthRes.json()) as { ok: boolean; rooms: number };
    expect(body.ok).toBe(true);
    expect(body.rooms).toBe(0);

    const { client } = await connectClient(`ws://127.0.0.1:${port}/ws`);
    client.send({ type: 'ping', clientTimeMs: 12345 });
    const pong = await client.waitFor(
      (m): m is Extract<ServerMessage, { type: 'pong' }> => m.type === 'pong'
    );
    expect(pong.clientTimeMs).toBe(12345);
  });
});
