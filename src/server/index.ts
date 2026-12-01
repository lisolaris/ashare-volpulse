import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppContext, type AppContext, type EventPorts } from '../main/appContext';
import { createRpcHandlers } from '../main/rpcHandlers';
import { parseReplayArgs } from '../main/replay';
import { IPC_CHANNELS } from '../shared/ipc';
import { createHttpServer } from './httpServer';
import { SseHub } from './sseHub';

/**
 * 兼容两种运行形态的模块目录解析：
 * - 生产 bundle（CJS）：__dirname 可用
 * - dev 直跑（vite ssrLoadModule，ESM 语义）：__dirname 未定义，走 import.meta.url
 */
const moduleDir: string =
  typeof __dirname === 'string'
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

/** 默认监听端口（可经 --port 或 ASHARE_VOLUMPULSE_PORT 覆盖） */
const DEFAULT_PORT = 8642;

interface ServerCliOptions {
  port: number;
  replay: { rawArgs: string[] };
}

function parseServerArgs(argv: readonly string[]): ServerCliOptions {
  let port = DEFAULT_PORT;
  const envPort = Number(process.env.ASHARE_VOLUMPULSE_PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) {
    port = envPort;
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port') {
      const next = Number(argv[i + 1]);
      if (Number.isInteger(next) && next > 0 && next < 65536) {
        port = next;
        i += 1;
      } else {
        throw new Error(`无效的 --port 参数：${String(argv[i + 1])}`);
      }
    } else if (arg.startsWith('--port=')) {
      const next = Number(arg.slice('--port='.length));
      if (Number.isInteger(next) && next > 0 && next < 65536) {
        port = next;
      } else {
        throw new Error(`无效的 --port 参数：${arg.slice('--port='.length)}`);
      }
    }
  }
  return { port, replay: { rawArgs: [...argv] } };
}

/**
 * 解析数据目录：
 * - 优先 ASHARE_VOLUMPULSE_DATA_DIR
 * - 默认：Linux/WSL2 ${XDG_DATA_HOME:-~/.local/share}/ashare-volpulse、
 *   win32 %APPDATA%/ashare-volpulse、darwin ~/Library/Application Support/ashare-volpulse
 */
function resolveDataDir(): string {
  const fromEnv = process.env.ASHARE_VOLUMPULSE_DATA_DIR?.trim();
  if (fromEnv) return fromEnv;

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA?.trim();
    if (appData) return path.join(appData, 'ashare-volpulse');
  }
  if (process.platform === 'darwin') {
    return path.join(process.env.HOME ?? '', 'Library', 'Application Support', 'ashare-volpulse');
  }
  const xdgData = process.env.XDG_DATA_HOME?.trim();
  const base = xdgData || path.join(process.env.HOME ?? '', '.local', 'share');
  return path.join(base, 'ashare-volpulse');
}

/** 读取 package.json 版本号（bundle 与 dev 两种布局下均向上两级探测），失败回退 0.0.0 */
function resolveAppVersion(): string {
  try {
    const pkgPath = path.resolve(moduleDir, '..', '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: unknown };
    if (typeof pkg.version === 'string' && pkg.version) return pkg.version;
  } catch {
    // 打包产物单独拷贝运行时允许缺失
  }
  return '0.0.0';
}

async function main(): Promise<void> {
  let cli: ServerCliOptions;
  try {
    cli = parseServerArgs(process.argv.slice(2));
  } catch (err: unknown) {
    console.error('[server]', err instanceof Error ? err.message : String(err));
    process.exit(1);
    return;
  }

  // --replay 参数解析（始终生效，回放是 Web 服务端的显式用法而非开发态彩蛋）；
  // 参数非法时快速失败退出，严禁静默降级为实盘实时轮询
  let replayCliOptions: ReturnType<typeof parseReplayArgs>;
  try {
    replayCliOptions = parseReplayArgs(cli.replay.rawArgs);
  } catch (err: unknown) {
    console.error('[server] Invalid --replay argument:', err instanceof Error ? err.message : String(err));
    process.exit(1);
    return;
  }

  const dataDir = resolveDataDir();
  fs.mkdirSync(dataDir, { recursive: true });

  const sseHub = new SseHub();
  let appCtx: AppContext | null = null;

  const ports: EventPorts = {
    broadcastMarketState: (state) => {
      sseHub.broadcast(IPC_CHANNELS.MARKET_STATE_UPDATED, state);
    },
    broadcastAlert: (payload) => {
      sseHub.broadcast(IPC_CHANNELS.ALERT_TRIGGERED, payload);
    },
    broadcastShellState: (state) => {
      sseHub.broadcast(IPC_CHANNELS.SHELL_STATE_UPDATED, state);
    },
    broadcastMonitorConfig: (config) => {
      sseHub.broadcast(IPC_CHANNELS.MONITOR_CONFIG_UPDATED, config);
    },
    // 交互式回放帧仅推 detail 视图（对齐 Electron 版 windowManager.sendToDetail）
    sendReplayState: (state) => {
      sseHub.sendToView('detail', IPC_CHANNELS.REPLAY_STATE_UPDATED, state);
    },
  };

  const allowSimulation = process.env.NODE_ENV !== 'production';

  try {
    appCtx = await createAppContext({
      dataDir,
      replayCliOptions,
      ports,
      allowSimulation,
      appVersion: resolveAppVersion(),
    });
  } catch (err: unknown) {
    console.error(
      '[server] Startup failed:',
      err instanceof Error ? err.message : String(err)
    );
    process.exit(1);
    return;
  }

  // 对齐 Electron 版 onDetailHidden 语义：detail 视图全部关闭时暂停交互式回放
  const boundCtx = appCtx;
  ports.onDetailViewsClosed = () => {
    boundCtx.interactiveReplayController.pause();
  };

  const rpcHandlers = createRpcHandlers(boundCtx);
  const staticRoot = path.resolve(moduleDir, '..', '..', 'out', 'renderer');

  const server = createHttpServer({
    host: '127.0.0.1',
    port: cli.port,
    rpcHandlers,
    sseHub,
    staticRoot: fs.existsSync(staticRoot) ? staticRoot : null,
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `[server] 端口 ${cli.port} 已被占用：可能已有 ashare-volpulse 服务在运行（多实例会加倍行情轮询请求）。` +
          ` 如需换端口请用 --port <N> 或环境变量 ASHARE_VOLUMPULSE_PORT。`
      );
    } else {
      console.error('[server] HTTP server error:', err.message);
    }
    process.exit(1);
  });

  await new Promise<void>((resolve) => {
    server.once('listening', resolve);
    server.listen(cli.port, '127.0.0.1');
  });

  // 启动轮询调度器或全天回放引擎（对齐 Electron 版 whenReady 后的启动顺序）
  try {
    await boundCtx.start();
  } catch (err: unknown) {
    console.error(
      '[server] Scheduler/replay start failed:',
      err instanceof Error ? err.message : String(err)
    );
  }

  console.log(
    `[server] A股能量看板 Web 服务已启动：http://127.0.0.1:${cli.port}/?view=hud` +
      `（详情页 /?view=detail；数据目录 ${dataDir}）`
  );
  if (replayCliOptions) {
    console.log(
      `[server] 回放模式：${replayCliOptions.tradeDate ?? '（自动选择最近已录制交易日）'}，` +
        `步进 ${replayCliOptions.stepIntervalMs}ms`
    );
  }

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down...`);
    try {
      sseHub.stop();
      server.close();
      appCtx?.stop();
    } catch (err: unknown) {
      console.error('[server] Shutdown error:', err instanceof Error ? err.message : String(err));
    }
    process.exit(0);
  }
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  console.error(
    '[server] Fatal:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
