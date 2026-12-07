import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';

const VERSION_CHECK_TIMEOUT_MS = 5_000;

const POSIX_COMMON_PATHS: readonly string[] = [
  '/opt/homebrew/bin/cloudflared',
  '/usr/local/bin/cloudflared',
  '/usr/bin/cloudflared',
];

const WINDOWS_COMMON_PATHS: readonly string[] = [
  'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
  'C:\\Program Files\\cloudflared\\cloudflared.exe',
];

export interface CloudflaredBinaryInfo {
  readonly path: string;
  readonly version: string | null;
}

/**
 * 从 `cloudflared --version` 输出文本中提取版本号。
 */
export function parseCloudflaredVersion(output: string): string | null {
  const trimmed = output.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const explicitMatch = /cloudflared\s+version\s+([^\s(]+)/i.exec(trimmed);
  if (explicitMatch?.[1]) {
    return explicitMatch[1];
  }

  const releaseMatch = /\b(\d{4}\.\d+\.\d+(?:-[^\s)]+)?)\b/.exec(trimmed);
  if (releaseMatch?.[1]) {
    return releaseMatch[1];
  }

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim();
  return firstLine && firstLine.length > 0 ? firstLine : null;
}

function getBinaryFileNames(): readonly string[] {
  return process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
}

function normalizePathEntry(rawEntry: string): string {
  const trimmed = rawEntry.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function collectCandidatePaths(binDir: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const binaryNames = getBinaryFileNames();

  const pushUnique = (rawPath: string): void => {
    const trimmed = rawPath.trim();
    if (trimmed.length === 0) {
      return;
    }
    const normalized = resolve(trimmed);
    const dedupeKey = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(dedupeKey)) {
      return;
    }
    seen.add(dedupeKey);
    candidates.push(normalized);
  };

  // 1. 优先使用本机数据目录 bin/ 下的受管二进制
  if (binDir.trim().length > 0) {
    for (const fileName of binaryNames) {
      pushUnique(join(binDir, fileName));
    }
  }

  // 2. 扫描系统 PATH 环境变量目录
  const envPath = process.env.PATH ?? '';
  if (envPath.length > 0) {
    for (const rawDir of envPath.split(delimiter)) {
      const dir = normalizePathEntry(rawDir);
      if (dir.length === 0) {
        continue;
      }
      for (const fileName of binaryNames) {
        pushUnique(join(dir, fileName));
      }
    }
  }

  // 3. 兜底检查各操作系统常见安装路径
  const commonPaths = process.platform === 'win32' ? WINDOWS_COMMON_PATHS : POSIX_COMMON_PATHS;
  for (const commonPath of commonPaths) {
    pushUnique(commonPath);
  }

  return candidates;
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) {
      return false;
    }
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readCloudflaredVersion(binaryPath: string): Promise<string | null> {
  return new Promise((resolvePromise) => {
    execFile(
      binaryPath,
      ['--version'],
      { timeout: VERSION_CHECK_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) {
          resolvePromise(null);
          return;
        }
        resolvePromise(parseCloudflaredVersion(`${stdout}\n${stderr}`));
      },
    );
  });
}

/**
 * 按「~/.web-mcp-coder/bin -> 系统 PATH -> 常见安装目录」顺序探测 cloudflared 可执行文件。
 */
export async function locateCloudflared(binDir: string): Promise<CloudflaredBinaryInfo | null> {
  const candidates = collectCandidatePaths(binDir);
  for (const candidate of candidates) {
    if (await isExecutableFile(candidate)) {
      const version = await readCloudflaredVersion(candidate);
      return {
        path: candidate,
        version,
      };
    }
  }
  return null;
}
