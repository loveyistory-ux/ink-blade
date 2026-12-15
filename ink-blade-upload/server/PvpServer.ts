/**
 * PvpServer — Node.js + WebSocket 1V1 联机对战服务端
 *
 * 负责玩家连接与身份分配、1V1 房间创建/加入/快速匹配、输入转发、RTT 心跳与断线清理。
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  sanitizeFighterInput,
  sanitizePlayerName,
  type ClientMessage,
  type ServerMessage,
} from '../src/net/protocol';
import { PvpRoom } from './PvpRoom';

export interface PvpServerOptions {
  host?: string;
  port?: number;
  disconnectGraceSec?: number;
  skipIntro?: boolean;
  /** 生产构建静态资源目录（如 dist/）；存在时将在同一端口提供网页与 /ws 联机服务 */
  staticDir?: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

interface ClientSession {
  playerId: string;
  name: string;
  socket: WebSocket;
  roomCode: string | null;
}

const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class PvpServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly disconnectGraceSec: number;
  private readonly skipIntro: boolean;
  private readonly staticDir: string | null;

  private httpServer: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private readonly sessions = new Map<WebSocket, ClientSession>();
  private readonly rooms = new Map<string, PvpRoom>();

  constructor(options: PvpServerOptions = {}) {
    this.host = options.host ?? '0.0.0.0';
    this.requestedPort = options.port ?? 8787;
    this.disconnectGraceSec = options.disconnectGraceSec ?? 10;
    this.skipIntro = options.skipIntro ?? false;
    this.staticDir = options.staticDir ? resolve(options.staticDir) : null;
  }

  async start(): Promise<number> {
    if (this.httpServer && this.wss) {
      return this.getPort();
    }

    return new Promise<number>((resolvePort, reject) => {
      const httpServer = createServer((req, res) => this.handleHttpRequest(req, res));
      const wss = new WebSocketServer({ server: httpServer });

      httpServer.once('error', (err) => {
        reject(err);
      });

      httpServer.listen(this.requestedPort, this.host, () => {
        this.httpServer = httpServer;
        this.wss = wss;
        wss.on('connection', (socket) => this.handleConnection(socket));
        resolvePort(this.getPort());
      });
    });
  }

  async stop(): Promise<void> {
    for (const room of this.rooms.values()) {
      room.dispose();
    }
    this.rooms.clear();

    for (const sock of this.sessions.keys()) {
      sock.terminate();
    }
    this.sessions.clear();

    if (this.wss) {
      const wss = this.wss;
      this.wss = null;
      await new Promise<void>((resolveClose) => wss.close(() => resolveClose()));
    }

    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
    }
  }

  getPort(): number {
    if (!this.httpServer) return this.requestedPort;
    const addr = this.httpServer.address() as AddressInfo | null;
    return addr ? addr.port : this.requestedPort;
  }

  private handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
    const rawUrl = req.url ?? '/';
    const urlPath = rawUrl.split('?')[0];

    if (urlPath === '/health') {
      const payload = JSON.stringify({
        ok: true,
        rooms: this.rooms.size,
        players: this.sessions.size,
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(payload);
      return;
    }

    if (!this.staticDir || !existsSync(this.staticDir)) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('墨刃 PvP WebSocket 服务端运行中（请先执行 npm run build 生成静态前端）');
      return;
    }

    const relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const safeRel = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
    let filePath = join(this.staticDir, safeRel);

    if (!filePath.startsWith(this.staticDir)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(this.staticDir, 'index.html');
    }

    if (!existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const ext = extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
    const cacheControl = urlPath.startsWith('/assets/')
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cacheControl,
    });
    res.end(readFileSync(filePath));
  }

  getRoomCount(): number {
    return this.rooms.size;
  }

  getRoom(roomCode: string): PvpRoom | undefined {
    return this.rooms.get(roomCode.toUpperCase());
  }

  private generatePlayerId(): string {
    return `p_${randomBytes(5).toString('hex')}`;
  }

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      let code = '';
      const bytes = randomBytes(4);
      for (let i = 0; i < 4; i++) {
        code += ROOM_CODE_CHARS[bytes[i] % ROOM_CODE_CHARS.length];
      }
      if (!this.rooms.has(code)) return code;
    }
    return randomBytes(3).toString('hex').toUpperCase();
  }

  private handleConnection(socket: WebSocket): void {
    const playerId = this.generatePlayerId();
    const session: ClientSession = {
      playerId,
      name: `侠客_${playerId.slice(-4).toUpperCase()}`,
      socket,
      roomCode: null,
    };
    this.sessions.set(socket, session);

    this.send(socket, {
      type: 'welcome',
      playerId,
      serverTimeMs: Date.now(),
    });

    socket.on('message', (raw) => {
      this.handleRawMessage(session, raw.toString());
    });

    socket.on('close', () => {
      this.sessions.delete(socket);
      if (session.roomCode) {
        const room = this.rooms.get(session.roomCode);
        room?.handleDisconnect(session.playerId, '连接断开');
      }
    });

    socket.on('error', () => {
      // 由 close 事件统一清理断线状态
    });
  }

  private handleRawMessage(session: ClientSession, rawText: string): void {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(rawText) as ClientMessage;
    } catch {
      this.sendError(session.socket, 'INVALID_JSON', '消息格式无效');
      return;
    }

    switch (msg.type) {
      case 'hello': {
        session.name = sanitizePlayerName(msg.playerName, session.name);
        this.send(session.socket, {
          type: 'welcome',
          playerId: session.playerId,
          serverTimeMs: Date.now(),
        });
        break;
      }

      case 'ping': {
        const now = Date.now();
        this.send(session.socket, {
          type: 'pong',
          clientTimeMs: msg.clientTimeMs,
          serverTimeMs: now,
        });
        break;
      }

      case 'createRoom': {
        this.leaveCurrentRoomIfAny(session);
        session.name = sanitizePlayerName(msg.playerName, session.name);
        const roomCode = this.generateRoomCode();
        const room = new PvpRoom({
          roomCode,
          disconnectGraceSec: this.disconnectGraceSec,
          skipIntro: this.skipIntro,
          onEmpty: (code) => this.rooms.delete(code),
        });
        this.rooms.set(roomCode, room);
        session.roomCode = roomCode;
        room.addPlayer(session.playerId, session.name, session.socket);
        break;
      }

      case 'joinRoom': {
        this.leaveCurrentRoomIfAny(session);
        session.name = sanitizePlayerName(msg.playerName, session.name);
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = this.rooms.get(code);
        if (!room) {
          this.sendError(session.socket, 'ROOM_NOT_FOUND', `未找到房间 ${code}`);
          return;
        }
        if (!room.hasOpenSeat()) {
          this.sendError(session.socket, 'ROOM_FULL', `房间 ${code} 已满员`);
          return;
        }
        session.roomCode = code;
        room.addPlayer(session.playerId, session.name, session.socket);
        break;
      }

      case 'quickMatch': {
        this.leaveCurrentRoomIfAny(session);
        session.name = sanitizePlayerName(msg.playerName, session.name);
        // 寻找第一个正在等待对手的 1V1 房间
        let targetRoom: PvpRoom | null = null;
        for (const room of this.rooms.values()) {
          if (room.getStatus() === 'waiting' && room.hasOpenSeat()) {
            targetRoom = room;
            break;
          }
        }

        if (targetRoom) {
          session.roomCode = targetRoom.roomCode;
          targetRoom.addPlayer(session.playerId, session.name, session.socket);
        } else {
          const roomCode = this.generateRoomCode();
          const room = new PvpRoom({
            roomCode,
            disconnectGraceSec: this.disconnectGraceSec,
            skipIntro: this.skipIntro,
            onEmpty: (code) => this.rooms.delete(code),
          });
          this.rooms.set(roomCode, room);
          session.roomCode = roomCode;
          room.addPlayer(session.playerId, session.name, session.socket);
        }
        break;
      }

      case 'reconnect': {
        const code = String(msg.roomCode || '').trim().toUpperCase();
        const room = this.rooms.get(code);
        if (!room) {
          this.sendError(session.socket, 'ROOM_NOT_FOUND', `房间 ${code} 已关闭，无法重连`);
          return;
        }
        const reconnectedSeat = room.reconnectPlayer(msg.playerId, session.socket);
        if (!reconnectedSeat) {
          this.sendError(session.socket, 'RECONNECT_DENIED', '该房间内未找到您的断线席位');
          return;
        }
        // 继承原有 playerId 以便后续输入路由正确
        session.playerId = msg.playerId;
        session.roomCode = code;
        break;
      }

      case 'leaveRoom': {
        this.leaveCurrentRoomIfAny(session);
        break;
      }

      case 'input': {
        if (!session.roomCode) return;
        const room = this.rooms.get(session.roomCode);
        if (!room) return;
        const cleanInput = sanitizeFighterInput(msg.input);
        room.handleInput(session.playerId, cleanInput, msg.renderedServerTick);
        break;
      }

      case 'rematch': {
        if (!session.roomCode) return;
        const room = this.rooms.get(session.roomCode);
        room?.handleRematch(session.playerId);
        break;
      }

      default:
        this.sendError(session.socket, 'UNKNOWN_MESSAGE', '未知协议指令');
    }
  }

  private leaveCurrentRoomIfAny(session: ClientSession): void {
    if (!session.roomCode) return;
    const room = this.rooms.get(session.roomCode);
    session.roomCode = null;
    room?.handleLeave(session.playerId);
  }

  private send(socket: WebSocket, msg: ServerMessage): void {
    if (socket.readyState === 1) {
      socket.send(JSON.stringify(msg));
    }
  }

  private sendError(socket: WebSocket, code: string, message: string): void {
    this.send(socket, { type: 'error', code, message });
  }
}
