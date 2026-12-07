import { lstat, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { WmcError } from '@wmc/shared';

const MAX_SYMLINK_HOPS = 40;

export interface ResolvedSandboxPath {
  readonly resolvedPath: string;
  readonly relativePath: string;
  readonly projectRealRoot: string;
}

function getNodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

function normalizeForCompare(targetPath: string): string {
  const normalized = resolve(targetPath);
  // Windows 文件系统默认大小写不敏感，比对前缀时统一小写以避免误判
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  const root = normalizeForCompare(rootPath);
  const candidate = normalizeForCompare(candidatePath);
  if (candidate === root) {
    return true;
  }
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(rootWithSep);
}

async function resolveProjectRealRoot(projectRoot: string): Promise<string> {
  if (projectRoot.includes('\0')) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', '项目根目录包含非法空字节，拒绝访问');
  }
  if (projectRoot.trim().length === 0) {
    throw new WmcError('PROJECT_NOT_FOUND', '项目根目录为空');
  }

  let projectRealRoot: string;
  try {
    projectRealRoot = await realpath(projectRoot);
  } catch (error: unknown) {
    const code = getNodeErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new WmcError('PROJECT_NOT_FOUND', `项目根目录不存在: ${projectRoot}`, {
        cause: error,
        details: { projectRoot },
      });
    }
    throw new WmcError('INTERNAL_ERROR', `无法解析项目根目录: ${projectRoot}`, {
      cause: error,
      details: { projectRoot },
    });
  }

  const rootStat = await stat(projectRealRoot);
  if (!rootStat.isDirectory()) {
    throw new WmcError('PROJECT_NOT_FOUND', `项目根目录须为有效文件夹: ${projectRoot}`, {
      details: { projectRoot },
    });
  }

  return projectRealRoot;
}

async function resolveDeepestRealAncestor(
  projectRealRoot: string,
  candidate: string,
  rawInput: string,
): Promise<{ readonly realAncestor: string; readonly tailSegments: string[] }> {
  const tailSegments: string[] = [];
  let probe = candidate;
  let symlinkHops = 0;

  while (true) {
    try {
      const resolvedAncestor = await realpath(probe);
      if (!isPathInsideRoot(projectRealRoot, resolvedAncestor)) {
        throw new WmcError(
          'SYMLINK_ESCAPE',
          `检测到符号链接指向项目根目录之外，已拦截: ${rawInput}`,
          { details: { relativePath: rawInput } },
        );
      }
      return { realAncestor: resolvedAncestor, tailSegments };
    } catch (error: unknown) {
      if (error instanceof WmcError) {
        throw error;
      }

      const code = getNodeErrorCode(error);
      if (code === 'ELOOP') {
        throw new WmcError('SYMLINK_ESCAPE', `检测到循环符号链接，已拦截: ${rawInput}`, {
          cause: error,
          details: { relativePath: rawInput },
        });
      }

      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw new WmcError('INTERNAL_ERROR', `校验目标路径失败: ${rawInput}`, {
          cause: error,
          details: { relativePath: rawInput },
        });
      }

      // 针对悬空符号链接（目标尚不存在但链接本身存在），展开链接目标继续校验，防止写入逃逸
      let isDanglingSymlink = false;
      try {
        const entryStat = await lstat(probe);
        if (entryStat.isSymbolicLink()) {
          isDanglingSymlink = true;
        }
      } catch (lstatError: unknown) {
        const lstatCode = getNodeErrorCode(lstatError);
        if (lstatCode !== 'ENOENT' && lstatCode !== 'ENOTDIR') {
          throw new WmcError('INTERNAL_ERROR', `读取路径元信息失败: ${rawInput}`, {
            cause: lstatError,
            details: { relativePath: rawInput },
          });
        }
      }

      if (isDanglingSymlink) {
        symlinkHops += 1;
        if (symlinkHops > MAX_SYMLINK_HOPS) {
          throw new WmcError('SYMLINK_ESCAPE', `符号链接嵌套层级过深，已拦截: ${rawInput}`, {
            details: { relativePath: rawInput },
          });
        }
        const linkTarget = await readlink(probe);
        const nextProbe = resolve(dirname(probe), linkTarget);
        if (!isPathInsideRoot(projectRealRoot, nextProbe)) {
          throw new WmcError(
            'SYMLINK_ESCAPE',
            `检测到悬空符号链接指向项目根目录之外，已拦截: ${rawInput}`,
            { details: { relativePath: rawInput } },
          );
        }
        probe = nextProbe;
        continue;
      }

      const parent = dirname(probe);
      if (parent === probe) {
        throw new WmcError('PATH_OUT_OF_BOUNDS', `无法在项目目录内定位有效祖先路径: ${rawInput}`, {
          details: { relativePath: rawInput },
        });
      }

      tailSegments.unshift(basename(probe));
      probe = parent;
    }
  }
}

/**
 * 将相对（或项目内绝对）路径解析并锁定到指定项目真实根目录沙箱内。
 * 先做词法前缀 containment 检查，再沿祖先目录执行 realpath 校验，彻底拦截目录穿越与软链接逃逸。
 */
export async function resolveProjectPath(
  projectRoot: string,
  relativePath?: string,
): Promise<ResolvedSandboxPath> {
  const rawInput = relativePath === undefined || relativePath === '' ? '.' : relativePath;
  if (rawInput.includes('\0')) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', '目标路径包含非法空字节，拒绝访问');
  }

  const projectRealRoot = await resolveProjectRealRoot(projectRoot);
  const candidate = resolve(projectRealRoot, rawInput);

  if (!isPathInsideRoot(projectRealRoot, candidate)) {
    throw new WmcError(
      'PATH_OUT_OF_BOUNDS',
      `路径越界，拒绝访问项目根目录之外的位置: ${rawInput}`,
      { details: { relativePath: rawInput } },
    );
  }

  const { realAncestor, tailSegments } = await resolveDeepestRealAncestor(
    projectRealRoot,
    candidate,
    rawInput,
  );
  const resolvedPath = tailSegments.length > 0 ? join(realAncestor, ...tailSegments) : realAncestor;

  if (!isPathInsideRoot(projectRealRoot, resolvedPath)) {
    throw new WmcError('SYMLINK_ESCAPE', `目标最终路径超出项目根目录边界，已拦截: ${rawInput}`, {
      details: { relativePath: rawInput },
    });
  }

  const relativeToRoot = relative(projectRealRoot, resolvedPath);
  const normalizedRelativePath = relativeToRoot === '' ? '.' : relativeToRoot.split(sep).join('/');

  return {
    resolvedPath,
    relativePath: normalizedRelativePath,
    projectRealRoot,
  };
}
