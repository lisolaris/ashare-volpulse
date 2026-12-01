import type { ServerResponse } from 'node:http';

/** 浏览器会话视图（对齐 Electron 版 HUD/Detail 双窗口的 query 分流） */
export type SseView = 'hud' | 'detail';

interface SseConnection {
  id: number;
  res: ServerResponse;
  view: SseView;
}

export interface SseHubOptions {
  /** 心跳间隔（毫秒），默认 15s。盘后/回放暂停时无业务帧，靠心跳探测半开连接 */
  heartbeatMs?: number;
  /** detail 视图连接数 >0→0 时回调（对齐 Electron 版 onDetailHidden → 暂停交互回放） */
  onDetailViewsClosed?: () => void;
}

/**
 * SSE 推送集线器：
 * - broadcast：推送给全部已连接浏览器会话（对应 windowManager.broadcast）
 * - sendToView('detail', ...)：仅推送 detail 视图会话（对应 windowManager.sendToDetail）
 * 每个浏览器标签页维持 1 条 SSE 连接（渲染端 EventSource 单例），断开即清理。
 */
export class SseHub {
  private readonly connections = new Map<number, SseConnection>();
  private readonly heartbeatMs: number;
  private readonly onDetailViewsClosed?: () => void;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private nextId = 1;
  private detailConnectionCount = 0;

  constructor(options: SseHubOptions = {}) {
    this.heartbeatMs = options.heartbeatMs ?? 15_000;
    this.onDetailViewsClosed = options.onDetailViewsClosed;
  }

  /** 接管一个已通过 HTTP 校验的响应，写入 SSE 头与 retry 提示 */
  add(res: ServerResponse, view: SseView): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    const id = this.nextId++;
    const connection: SseConnection = { id, res, view };
    this.connections.set(id, connection);
    if (view === 'detail') {
      this.detailConnectionCount += 1;
    }

    res.on('close', () => {
      if (!this.connections.has(id)) return;
      this.connections.delete(id);
      if (view === 'detail') {
        this.detailConnectionCount -= 1;
        if (this.detailConnectionCount <= 0) {
          this.detailConnectionCount = 0;
          this.onDetailViewsClosed?.();
        }
      }
    });

    this.ensureHeartbeat();
  }

  broadcast(channel: string, payload: unknown): void {
    this.emit(this.connections.values(), channel, payload);
  }

  sendToView(view: SseView, channel: string, payload: unknown): void {
    this.emit(
      Array.from(this.connections.values()).filter((conn) => conn.view === view),
      channel,
      payload
    );
  }

  getConnectionCount(): number {
    return this.connections.size;
  }

  /** 停止心跳并关闭全部连接（服务停机时调用） */
  stop(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const conn of this.connections.values()) {
      try {
        conn.res.end();
      } catch {
        // 连接已断开时忽略
      }
    }
    this.connections.clear();
    this.detailConnectionCount = 0;
  }

  private emit(
    connections: Iterable<SseConnection>,
    channel: string,
    payload: unknown
  ): void {
    // JSON.stringify 输出保证单行（控制字符会被转义），符合 SSE data 行约束
    const frame = `event: ${channel}\ndata: ${JSON.stringify(payload ?? null)}\n\n`;
    for (const conn of connections) {
      if (conn.res.destroyed || conn.res.writableEnded) continue;
      try {
        conn.res.write(frame);
      } catch {
        // 写失败交由 close 事件清理
      }
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const conn of this.connections.values()) {
        if (conn.res.destroyed || conn.res.writableEnded) continue;
        try {
          conn.res.write(': ping\n\n');
        } catch {
          // 写失败交由 close 事件清理
        }
      }
    }, this.heartbeatMs);
    // 不阻塞进程退出
    this.heartbeatTimer.unref?.();
  }
}

/** 解析并校验 /api/events 的 view 参数（缺省视为 hud） */
export function resolveSseView(raw: string | null): SseView {
  return raw === 'detail' ? 'detail' : 'hud';
}
