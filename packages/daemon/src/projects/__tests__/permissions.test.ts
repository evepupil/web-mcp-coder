import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DaemonWsEvent,
  type ErrorCode,
  type PermissionScope,
  type ProjectConfig,
  WmcError,
} from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore, DaemonEventBus } from '../../storage/index.js';
import { assertProjectPermission } from '../permissions.js';
import { ProjectService } from '../project-service.js';

const ALL_SCOPES: readonly PermissionScope[] = ['read', 'write', 'deleteMove', 'exec'];

function expectWmcErrorCode(action: () => unknown, expectedCode: ErrorCode): void {
  let thrown: unknown;
  try {
    action();
  } catch (error: unknown) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(WmcError);
  expect((thrown as WmcError).code).toBe(expectedCode);
}

function buildProject(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  const now = '2026-12-07T10:00:00.000Z';
  return {
    alias: 'demo-app',
    rootPath: '/tmp/demo-app',
    description: '示例项目',
    enabled: true,
    permissions: {
      read: true,
      write: true,
      deleteMove: false,
      exec: false,
    },
    commandTimeoutMs: 30_000,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('assertProjectPermission', () => {
  it('项目为 null 时抛出 PROJECT_NOT_FOUND', () => {
    expectWmcErrorCode(() => assertProjectPermission(null, 'read'), 'PROJECT_NOT_FOUND');
  });

  it('项目停用时即使权限位为 true 仍抛出 PROJECT_DISABLED', () => {
    const disabledProject = buildProject({
      enabled: false,
      permissions: { read: true, write: true, deleteMove: true, exec: true },
    });

    for (const scope of ALL_SCOPES) {
      expectWmcErrorCode(() => assertProjectPermission(disabledProject, scope), 'PROJECT_DISABLED');
    }
  });

  it('对四档权限（read / write / deleteMove / exec）逐项放行或拦截', () => {
    for (const targetScope of ALL_SCOPES) {
      const allowedProject = buildProject({
        permissions: {
          read: targetScope === 'read',
          write: targetScope === 'write',
          deleteMove: targetScope === 'deleteMove',
          exec: targetScope === 'exec',
        },
      });

      expect(assertProjectPermission(allowedProject, targetScope)).toBe(allowedProject);

      for (const otherScope of ALL_SCOPES) {
        if (otherScope === targetScope) {
          continue;
        }
        expectWmcErrorCode(
          () => assertProjectPermission(allowedProject, otherScope),
          'PERMISSION_DENIED',
        );
      }
    }
  });
});

describe('ProjectService', () => {
  let tempDir = '';
  let repoDir = '';
  let configStore: ConfigStore;
  let eventBus: DaemonEventBus;
  let service: ProjectService;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-project-svc-'));
    repoDir = join(tempDir, 'my-repo');
    await mkdir(repoDir, { recursive: true });
    configStore = new ConfigStore(join(tempDir, 'config.json'));
    await configStore.load();
    eventBus = new DaemonEventBus();
    service = new ProjectService(configStore, eventBus);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('支持项目注册、唯一别名校验、增量权限更新、访问断言与删除并广播事件', async () => {
    const events: DaemonWsEvent[] = [];
    eventBus.subscribe((event) => {
      events.push(event);
    });

    const created = await service.create({
      alias: 'web-mcp',
      rootPath: repoDir,
      description: '核心仓库',
    });

    expect(created.rootPath).toBe(await realpath(repoDir));
    expect(created.permissions).toEqual({
      read: true,
      write: true,
      deleteMove: false,
      exec: false,
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('projects_updated');

    await expect(service.create({ alias: 'web-mcp', rootPath: repoDir })).rejects.toMatchObject({
      name: 'WmcError',
      code: 'INVALID_ARGUMENT',
    });

    expectWmcErrorCode(() => service.assertAccess('web-mcp', 'exec'), 'PERMISSION_DENIED');

    const updated = await service.update('web-mcp', {
      permissions: { exec: true },
    });
    expect(updated.permissions).toEqual({
      read: true,
      write: true,
      deleteMove: false,
      exec: true,
    });
    expect(service.assertAccess('web-mcp', 'exec').alias).toBe('web-mcp');

    await service.update('web-mcp', { enabled: false });
    expect(service.list(false)).toHaveLength(1);
    expect(service.list(true)).toHaveLength(0);

    expect(await service.remove('web-mcp')).toBe(true);
    expect(await service.remove('web-mcp')).toBe(false);
    expect(service.get('web-mcp')).toBeNull();
    expect(events.filter((event) => event.type === 'projects_updated')).toHaveLength(4);
  });
});
