import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { IGNORED_DIRECTORY_NAMES, WmcError, isWmcError } from '@wmc/shared';

const BINARY_SAMPLE_BYTES = 8192;

export const IGNORED_DIR_SET: ReadonlySet<string> = new Set<string>(IGNORED_DIRECTORY_NAMES);

/**
 * 检查缓冲区前 8KB 是否包含 NUL 字节，用于快速过滤二进制文件。
 */
export function isBinaryBuffer(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, BINARY_SAMPLE_BYTES);
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

export function formatRelativePath(relativePath: string): string {
  const normalized = relativePath.replaceAll('\\', '/');
  return normalized.length === 0 ? '.' : normalized;
}

/**
 * 同目录写临时文件再 rename 原子替换，防止中途异常导致目标文件截断损坏。
 */
export async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  const parentDir = dirname(filePath);
  await mkdir(parentDir, { recursive: true });
  const tempPath = join(parentDir, `.wmc-tmp-${process.pid}-${randomUUID()}`);

  try {
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, filePath);
  } catch (err: unknown) {
    try {
      await rm(tempPath, { force: true });
    } catch {
      // 忽略清理临时文件时的次生错误，保留原始异常
    }
    throw err;
  }
}

export function isNodeErrno(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === code
  );
}

export function mapFsError(err: unknown, displayPath: string): never {
  if (isWmcError(err)) {
    throw err;
  }
  if (isNodeErrno(err, 'ENOENT')) {
    throw new WmcError('FILE_NOT_FOUND', `路径不存在: ${displayPath}`, { cause: err });
  }
  if (isNodeErrno(err, 'EACCES') || isNodeErrno(err, 'EPERM')) {
    throw new WmcError('PERMISSION_DENIED', `文件系统拒绝访问: ${displayPath}`, { cause: err });
  }
  throw new WmcError('INTERNAL_ERROR', err instanceof Error ? err.message : String(err), {
    cause: err,
  });
}

function expandSimpleBraces(pattern: string): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (match === null || match[1] === undefined) {
    return [pattern];
  }

  const prefix = pattern.slice(0, match.index);
  const suffix = pattern.slice(match.index + match[0].length);
  const variants = match[1].split(',');
  const results: string[] = [];

  for (const variant of variants) {
    for (const expanded of expandSimpleBraces(`${prefix}${variant}${suffix}`)) {
      results.push(expanded);
    }
  }
  return results;
}

function globToRegExp(glob: string): RegExp {
  let regexStr = '^';
  let i = 0;

  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
          continue;
        }
        regexStr += '.*';
        i += 2;
        continue;
      }
      regexStr += '[^/]*';
      i += 1;
      continue;
    }

    if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
      continue;
    }

    if (ch !== undefined && /[.+^$()|[\]\\]/.test(ch)) {
      regexStr += `\\${ch}`;
    } else if (ch !== undefined) {
      regexStr += ch;
    }
    i += 1;
  }

  regexStr += '$';
  return new RegExp(regexStr);
}

/**
 * 将通配模式编译为路径匹配函数，支持 *、**、? 及单层花括号展开。
 */
export function compileGlobMatcher(pattern: string): (relativePath: string) => boolean {
  const normalized = pattern.trim().replaceAll('\\', '/');
  if (normalized.length === 0) {
    return () => true;
  }

  const hasSlash = normalized.includes('/');
  const regexes = expandSimpleBraces(normalized).map((item) => globToRegExp(item));

  return (relativePath: string): boolean => {
    const posixPath = relativePath.replaceAll('\\', '/');
    const candidate = hasSlash ? posixPath : (posixPath.split('/').at(-1) ?? posixPath);
    return regexes.some((re) => re.test(candidate));
  };
}
