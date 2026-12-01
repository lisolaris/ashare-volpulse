import fs from 'node:fs';
import path from 'node:path';

export interface StaticHttpResponse {
  status: number;
  contentType: string;
  content: Buffer;
  cacheControl: string;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export interface StaticFileHandlerOptions {
  /** 静态资源根目录（生产为 out/renderer；开发态传 null 表示不托管静态文件） */
  rootDir: string | null;
}

/**
 * 静态文件托管（生产态浏览器入口）：
 * - 仅 GET/HEAD；decodeURIComponent 后 path.resolve + 前缀校验防路径穿越
 *   （覆盖 %2e%2e、绝对路径、\0 等绕过手法）
 * - Content-Type 白名单；带内容哈希的 /assets/ 走 immutable 长缓存，index.html no-cache
 * - 非 API、非资源的路径统一 SPA fallback 到 index.html（?view=hud|detail 分流不受影响）
 */
export function createStaticFileHandler(options: StaticFileHandlerOptions) {
  const rootDir = options.rootDir
    ? path.resolve(options.rootDir)
    : null;

  return function serveStatic(method: string, pathname: string): StaticHttpResponse | null {
    if (!rootDir) return null;
    if (method !== 'GET' && method !== 'HEAD') return null;

    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return plainText(400, 'Bad Request');
    }
    if (decoded.includes('\0')) {
      return plainText(400, 'Bad Request');
    }

    const resolved = path.resolve(rootDir, `.${decoded}`);
    if (resolved !== rootDir && !resolved.startsWith(rootDir + path.sep)) {
      return plainText(403, 'Forbidden');
    }

    let filePath = resolved;
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        stat = fs.statSync(filePath);
      }
    } catch {
      stat = null;
    }

    if (!stat) {
      // SPA fallback：无扩展名的路径回退 index.html；带扩展名的缺失资源按 404 处理
      if (path.extname(decoded) === '') {
        filePath = path.join(rootDir, 'index.html');
        try {
          stat = fs.statSync(filePath);
        } catch {
          return plainText(404, 'Not Found');
        }
      } else {
        return plainText(404, 'Not Found');
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = CONTENT_TYPES[ext];
    if (!contentType) {
      return plainText(404, 'Not Found');
    }

    let content: Buffer;
    try {
      content = fs.readFileSync(filePath);
    } catch {
      return plainText(404, 'Not Found');
    }

    const isHashedAsset = decoded.startsWith('/assets/');
    return {
      status: 200,
      contentType,
      content,
      cacheControl: isHashedAsset
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    };
  };
}

function plainText(status: number, text: string): StaticHttpResponse {
  return {
    status,
    contentType: 'text/plain; charset=utf-8',
    content: Buffer.from(text, 'utf8'),
    cacheControl: 'no-store',
  };
}
