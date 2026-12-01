import type { RpcHandler } from '../main/rpcHandlers';

export interface RpcHttpResponse {
  status: number;
  /** JSON 可序列化响应体（传输层统一 JSON.stringify） */
  body: unknown;
}

export interface RpcDispatchInput {
  method: string;
  /** /api/rpc/<channel> 中的 channel 段（如 market:get-state） */
  channel: string;
  contentType: string | undefined;
  rawBody: Buffer;
}

/** 请求体上限（1MB）：全部 invoke 均为小型 JSON 载荷，防御异常请求 */
const MAX_BODY_BYTES = 1024 * 1024;

/**
 * RPC 分发器：
 * - 仅接受 POST，且必须携带 `Content-Type: application/json`（跨源 simple-POST 无法
 *   携带该 Content-Type，配合无 CORS 响应头即形成跨源写/读双重防线）
 * - body 为参数数组 JSON（与 ipcMain.handle(channel, ...args) 一一对应）
 * - handler 返回值 → 200；抛错 → 500 { error }；未知通道 → 404
 */
export function createRpcDispatcher(
  handlers: Record<string, RpcHandler>
): (input: RpcDispatchInput) => Promise<RpcHttpResponse> {
  return async function dispatchRpc(input: RpcDispatchInput): Promise<RpcHttpResponse> {
    if (input.method !== 'POST') {
      return { status: 405, body: { error: 'Method Not Allowed (POST only)' } };
    }
    const contentType = (input.contentType ?? '').toLowerCase();
    if (!contentType.startsWith('application/json')) {
      return {
        status: 415,
        body: { error: 'Unsupported Media Type (application/json required)' },
      };
    }
    if (input.rawBody.length > MAX_BODY_BYTES) {
      return { status: 413, body: { error: 'Payload Too Large' } };
    }

    const handler = handlers[input.channel];
    if (!handler) {
      return { status: 404, body: { error: `Unknown channel: ${input.channel}` } };
    }

    let args: unknown[];
    const text = input.rawBody.toString('utf8').trim();
    if (text.length === 0) {
      args = [];
    } else {
      try {
        const parsed: unknown = JSON.parse(text);
        if (!Array.isArray(parsed)) {
          return { status: 400, body: { error: 'Request body must be a JSON array of args' } };
        }
        args = parsed;
      } catch {
        return { status: 400, body: { error: 'Invalid JSON body' } };
      }
    }

    let pending: unknown;
    try {
      // HTTP 边界集中 cast：参数形状契约由 shared/ipc.ts 的 PreloadApi 编译期保证
      pending = (handler as (...fnArgs: unknown[]) => unknown)(...args);
    } catch (err: unknown) {
      return toErrorResponse(err);
    }
    try {
      // 同步 handler 返回值 await 透传；异步 handler rejection 统一捕获
      const value: unknown = await pending;
      return { status: 200, body: value ?? null };
    } catch (err: unknown) {
      return toErrorResponse(err);
    }
  };
}

function toErrorResponse(err: unknown): RpcHttpResponse {
  const message = err instanceof Error ? err.message : String(err);
  console.error('[server] RPC handler failed:', message);
  return { status: 500, body: { error: message } };
}
