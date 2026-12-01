import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

/**
 * 开发态 Web 服务端启动器：以 vite ssrLoadModule 直跑 TypeScript 服务端源码，
 * 无需预构建（模式与 scripts/verify-replay.mjs 一致）。
 *
 * 用法：
 *   npm run dev:server                 # 实盘轮询模式
 *   npm run dev:server -- --replay     # 全天回放模式（参数透传给 src/server/index.ts）
 *
 * 命令行参数直接读取 process.argv（node dev-server.mjs --replay ... → slice(2) 即业务参数）。
 */

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const viteServer = await createServer({
  root: projectRoot,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
});

try {
  // 模块加载即启动服务（src/server/index.ts 的 main() 自执行），argv 由其自行解析
  await viteServer.ssrLoadModule('/src/server/index.ts');
} catch (err) {
  console.error('[dev-server] Failed to start server:', err);
  process.exit(1);
}

// 服务进程在前台常驻（HTTP server 与调度器的活跃句柄维持事件循环）；
// 优雅停机逻辑在 src/server/index.ts 内（SIGINT/SIGTERM）
