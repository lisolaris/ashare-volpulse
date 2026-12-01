import fs from 'node:fs';
import path from 'node:path';
import { HITHINK_API_KEY_ENV } from '../../shared/constants';

/**
 * Web 服务端同花顺 API Key 凭据文件读写（用户级 credentials.env）。
 *
 * 与 SecretStore 的读取解析对齐：保留文件中其他行与注释，仅替换/追加/删除
 * `HITHINK_FINANCE_API_KEY` 行；写入采用 tmp + rename 原子替换，权限 0600。
 * 严禁在错误信息或日志中包含明文 Key。
 */

const KEY_LINE_PATTERN = /^(?:export\s+)?HITHINK_FINANCE_API_KEY\s*=/;

function upsertKeyLine(content: string, plainKey: string): string {
  const lines = content.split(/\r?\n/);
  let replaced = false;
  const next: string[] = [];
  for (const line of lines) {
    if (!replaced && KEY_LINE_PATTERN.test(line.trim())) {
      next.push(`${HITHINK_API_KEY_ENV}=${plainKey}`);
      replaced = true;
      continue;
    }
    next.push(line);
  }
  if (!replaced) {
    // 追加前保证与前文之间有空行分隔，保持文件整洁
    while (next.length > 0 && next[next.length - 1].trim() === '') {
      next.pop();
    }
    if (next.length > 0) {
      next.push('');
    }
    next.push(`${HITHINK_API_KEY_ENV}=${plainKey}`);
  }
  return `${next.join('\n').replace(/\n+$/, '\n')}`;
}

function removeKeyLine(content: string): string {
  const lines = content.split(/\r?\n/);
  const next = lines.filter((line) => !KEY_LINE_PATTERN.test(line.trim()));
  return `${next.join('\n').replace(/\n+$/, '\n')}`;
}

function atomicWrite(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content, { mode: 0o600 });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err: unknown) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // 清理失败不影响原始错误抛出
    }
    throw err;
  }
}

/** 将 API Key 写入（或更新）用户级 credentials.env，保留文件中其他内容。 */
export function writeCredentialsEnvKey(filePath: string, plainKey: string): void {
  const trimmed = plainKey.trim();
  if (!trimmed) {
    throw new Error('API Key cannot be empty.');
  }
  const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  atomicWrite(filePath, upsertKeyLine(current, trimmed));
}

/** 从用户级 credentials.env 中删除 API Key 行（不存在时静默返回）。 */
export function removeCredentialsEnvKey(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const current = fs.readFileSync(filePath, 'utf8');
  atomicWrite(filePath, removeKeyLine(current));
}
