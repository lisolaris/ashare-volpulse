import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { RpcHandler } from '../main/rpcHandlers';
import { createRpcDispatcher } from './rpcRegistry';
import { resolveSseView, type SseHub } from './sseHub';
import { createStaticFileHandler } from './staticFiles';

/** /api/rpc 请求路径前缀长度（'/api/rpc/'.length） */
const RPC_PREFIX = '/api/rpc/';
const EVENTS_PATH = '/api/events';

export interface HttpServerOptions {
  host: string;
  port: number;
  rpcHandlers: Record<string, RpcHandler>;
  sseHub: SseHub;
  /** 静态资源根目录；null 时不托管（dev 态静态由 vite dev server 承担） */
  staticRoot: string | null;
}

/**
 * 本地 HTTP 服务路由：
 * - GET  /api/events?view=hud|detail → SSE 推送流（每 tab 一条）
 * - POST /api/rpc/<channel>          → 业务 RPC（参数数组 JSON）
 * - 其余 /api/*                      → 404 JSON
 * - 其余路径                          → 静态资源（生产态托管 out/renderer，SPA fallback）
 */
export function createHttpServer(options: HttpServerOptions): Server {
  const dispatchRpc = createRpcDispatcher(options.rpcHandlers);
  const serveStatic = createStaticFileHandler({ rootDir: options.staticRoot });

  return http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      console.error('[server] Request handling failed:', err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      }
      if (!res.writableEnded) {
        res.end(JSON.stringify({ error: 'Internal Server Error' }));
      }
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const pathname = url.pathname;

    if (pathname === EVENTS_PATH) {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'Method Not Allowed (GET only)' });
        return;
      }
      // SSE 长连接接管响应；close 由 hub 内部监听清理
      options.sseHub.add(res, resolveSseView(url.searchParams.get('view')));
      return;
    }

    if (pathname.startsWith(RPC_PREFIX)) {
      const channel = pathname.slice(RPC_PREFIX.length);
      if (!channel) {
        sendJson(res, 404, { error: 'Not Found' });
        return;
      }
      let rawBody: Buffer = Buffer.alloc(0);
      if (req.method === 'POST') {
        rawBody = await collectBody(req);
      }
      const result = await dispatchRpc({
        method: req.method ?? '',
        channel,
        contentType: req.headers['content-type'],
        rawBody,
      });
      sendJson(res, result.status, result.body);
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }

    const staticResult = serveStatic(req.method ?? 'GET', pathname);
    if (!staticResult) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }
    res.writeHead(staticResult.status, {
      'Content-Type': staticResult.contentType,
      'Content-Length': staticResult.content.length,
      'Cache-Control': staticResult.cacheControl,
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(staticResult.content);
    }
  }
}

function collectBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new Error('Payload Too Large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body ?? null);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}
