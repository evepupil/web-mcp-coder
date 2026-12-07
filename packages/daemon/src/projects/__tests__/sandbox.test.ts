import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WmcError } from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveProjectPath } from '../sandbox.js';

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

describe('resolveProjectPath', () => {
  let baseTempDir = '';
  let projectDir = '';
  let projectRealRoot = '';
  let outsideDir = '';

  beforeEach(async () => {
    baseTempDir = await mkdtemp(join(tmpdir(), 'wmc-sandbox-'));
    projectDir = join(baseTempDir, 'project');
    outsideDir = join(baseTempDir, 'outside');
    await mkdir(join(projectDir, 'src', 'core'), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeFile(join(projectDir, 'src', 'core', 'app.ts'), 'export const ok = true;\n', 'utf8');
    await writeFile(join(outsideDir, 'secret.txt'), 'top-secret', 'utf8');
    projectRealRoot = await realpath(projectDir);
  });

  afterEach(async () => {
    await rm(baseTempDir, { recursive: true, force: true });
  });

  it('允许解析项目根目录以及已存在的嵌套路径并规范化为 POSIX 相对路径', async () => {
    const rootResult = await resolveProjectPath(projectDir);
    expect(rootResult.projectRealRoot).toBe(projectRealRoot);
    expect(rootResult.resolvedPath).toBe(projectRealRoot);
    expect(rootResult.relativePath).toBe('.');

    const nestedResult = await resolveProjectPath(projectDir, 'src/core/app.ts');
    expect(nestedResult.projectRealRoot).toBe(projectRealRoot);
    expect(nestedResult.resolvedPath).toBe(join(projectRealRoot, 'src', 'core', 'app.ts'));
    expect(nestedResult.relativePath).toBe('src/core/app.ts');
  });

  it('允许解析项目内尚未创建的多层嵌套目标路径', async () => {
    const result = await resolveProjectPath(projectDir, 'src/features/auth/new-file.ts');
    expect(result.projectRealRoot).toBe(projectRealRoot);
    expect(result.resolvedPath).toBe(
      join(projectRealRoot, 'src', 'features', 'auth', 'new-file.ts'),
    );
    expect(result.relativePath).toBe('src/features/auth/new-file.ts');
  });

  it('拦截 ../ 目录穿越与同前缀兄弟目录越界', async () => {
    await expect(resolveProjectPath(projectDir, '../outside/secret.txt')).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PATH_OUT_OF_BOUNDS',
    });

    await expect(
      resolveProjectPath(projectDir, 'src/../../project-sibling/leak.txt'),
    ).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PATH_OUT_OF_BOUNDS',
    });
  });

  it('拦截指向项目根目录之外的绝对路径以及含空字节的非法路径', async () => {
    const outsideFile = join(outsideDir, 'secret.txt');
    await expect(resolveProjectPath(projectDir, outsideFile)).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PATH_OUT_OF_BOUNDS',
    });

    await expect(resolveProjectPath(projectDir, 'src/app.ts\0.txt')).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PATH_OUT_OF_BOUNDS',
    });
  });

  it('项目根目录不存在时抛出 PROJECT_NOT_FOUND', async () => {
    const missingRoot = join(baseTempDir, 'missing-project');
    await expect(resolveProjectPath(missingRoot, 'README.md')).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PROJECT_NOT_FOUND',
    });
  });

  it('拦截指向项目根目录之外的符号链接（含链接下尚不存在的子路径）', async () => {
    const linkPath = join(projectDir, 'escape-link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';

    let symlinkCreated = false;
    try {
      await symlink(outsideDir, linkPath, linkType);
      symlinkCreated = true;
    } catch (error: unknown) {
      const code = getErrorCode(error);
      if (code === 'EPERM' || code === 'EACCES') {
        // 无创建符号链接权限的受限环境下跳过该断言
        return;
      }
      throw error;
    }

    expect(symlinkCreated).toBe(true);

    let existingError: unknown;
    try {
      await resolveProjectPath(projectDir, 'escape-link/secret.txt');
    } catch (error: unknown) {
      existingError = error;
    }
    expect(existingError).toBeInstanceOf(WmcError);
    expect((existingError as WmcError).code).toBe('SYMLINK_ESCAPE');

    await expect(
      resolveProjectPath(projectDir, 'escape-link/new-dir/output.txt'),
    ).rejects.toMatchObject({
      name: 'WmcError',
      code: 'SYMLINK_ESCAPE',
    });
  });

  it('允许指向项目内部目录的符号链接并返回规范化后的真实路径', async () => {
    const internalLink = join(projectDir, 'core-alias');
    const targetDir = join(projectDir, 'src', 'core');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';

    try {
      await symlink(targetDir, internalLink, linkType);
    } catch (error: unknown) {
      const code = getErrorCode(error);
      if (code === 'EPERM' || code === 'EACCES') {
        return;
      }
      throw error;
    }

    const result = await resolveProjectPath(projectDir, 'core-alias/app.ts');
    expect(result.resolvedPath).toBe(join(projectRealRoot, 'src', 'core', 'app.ts'));
    expect(result.relativePath).toBe('src/core/app.ts');
  });
});
