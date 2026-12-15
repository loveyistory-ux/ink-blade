import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PvpServer } from './PvpServer';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, '../dist');
const port = Number(process.env.PORT || 8787);

const server = new PvpServer({
  host: '0.0.0.0',
  port,
  staticDir: existsSync(distDir) ? distDir : undefined,
});

server
  .start()
  .then((boundPort) => {
    const modeNote = existsSync(distDir)
      ? `（单端口托管前端 dist/ + WebSocket /ws）`
      : `（仅 WebSocket 模式，运行 npm run build 后即可托管网页）`;
    console.log(`[墨刃 PvP 服务端] 已启动：http://0.0.0.0:${boundPort} ${modeNote}`);
  })
  .catch((err) => {
    console.error('[墨刃 PvP 服务端] 启动失败：', err);
    process.exit(1);
  });

const shutdown = async () => {
  console.log('\n[墨刃 PvP 服务端] 正在关闭...');
  await server.stop();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
