import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_INTERNAL_PORT, DEFAULT_PUBLIC_PORT, WmcError } from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigStore } from '../config-store.js';

describe('ConfigStore', () => {
  let tempDir = '';
  let configFile = '';

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-config-store-'));
    configFile = join(tempDir, 'config.json');
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it('首次加载不存在配置文件时生成带强随机密钥的默认配置并落盘', async () => {
    const store = new ConfigStore(configFile);
    const loaded = await store.load();

    expect(loaded.internalPort).toBe(DEFAULT_INTERNAL_PORT);
    expect(loaded.publicPort).toBe(DEFAULT_PUBLIC_PORT);
    expect(loaded.projects).toEqual([]);
    expect(loaded.publicAuth.urlSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.publicAuth.bearerToken).toMatch(/^[0-9a-f]{64}$/);
    expect(loaded.publicAuth.urlSecret).not.toBe(loaded.publicAuth.bearerToken);
    expect(loaded.publicAuth.oauthPasscode).toHaveLength(16);

    const diskRaw = await readFile(configFile, 'utf8');
    const diskJson = JSON.parse(diskRaw) as { publicAuth: { urlSecret: string } };
    expect(diskJson.publicAuth.urlSecret).toBe(loaded.publicAuth.urlSecret);

    // get() 应返回深拷贝，外部修改不应污染内存态
    const snapshot = store.get();
    snapshot.internalPort = 9999;
    expect(store.get().internalPort).toBe(DEFAULT_INTERNAL_PORT);
  });

  it('原子更新在并发写入下串行执行并在重新加载后保持持久化', async () => {
    const store = new ConfigStore(configFile);
    await store.load();

    const now = '2026-12-07T10:00:00.000Z';
    const [first, second] = await Promise.all([
      store.update((draft) => {
        draft.projects.push({
          alias: 'alpha',
          rootPath: '/tmp/alpha',
          description: '项目 A',
          enabled: true,
          permissions: { read: true, write: true, deleteMove: false, exec: false },
          commandTimeoutMs: 30_000,
          createdAt: now,
          updatedAt: now,
        });
      }),
      store.update((draft) => {
        draft.tunnel.mode = 'named';
        draft.tunnel.publicHostname = 'mcp.example.com';
      }),
    ]);

    expect(first.projects).toHaveLength(1);
    expect(second.projects).toHaveLength(1);
    expect(second.tunnel.mode).toBe('named');
    expect(second.tunnel.publicHostname).toBe('mcp.example.com');

    const reloadedStore = new ConfigStore(configFile);
    const reloaded = await reloadedStore.load();
    expect(reloaded.projects.map((project) => project.alias)).toEqual(['alpha']);
    expect(reloaded.tunnel.mode).toBe('named');
    expect(reloaded.tunnel.publicHostname).toBe('mcp.example.com');
  });

  it('非法配置变更会被 Schema 拒绝且不破坏原有配置与后续写入', async () => {
    const store = new ConfigStore(configFile);
    const initial = await store.load();

    await expect(
      store.update((draft) => {
        draft.internalPort = 70_000;
      }),
    ).rejects.toMatchObject({
      name: 'WmcError',
      code: 'INVALID_ARGUMENT',
    });

    expect(store.get().internalPort).toBe(initial.internalPort);

    // 失败后写入队列仍应可继续正常工作
    const updated = await store.update((draft) => {
      draft.logging.retentionDays = 14;
    });
    expect(updated.logging.retentionDays).toBe(14);
  });

  it('配置更新通知订阅者，支持取消订阅并隔离单个监听器异常', async () => {
    const store = new ConfigStore(configFile);
    await store.load();

    const receivedPorts: number[] = [];
    const failingListener = vi.fn(() => {
      throw new Error('listener boom');
    });
    const unsubscribeFailing = store.onChange(failingListener);
    const unsubscribeHealthy = store.onChange((cfg) => {
      receivedPorts.push(cfg.publicPort);
    });

    await store.update((draft) => {
      draft.publicPort = 18881;
    });
    expect(failingListener).toHaveBeenCalledTimes(1);
    expect(receivedPorts).toEqual([18881]);

    unsubscribeFailing();
    unsubscribeHealthy();

    await store.update((draft) => {
      draft.publicPort = 18882;
    });
    expect(receivedPorts).toEqual([18881]);
  });

  it('配置文件 JSON 损坏或结构非法时备份 .corrupt 文件并抛出 WmcError', async () => {
    await writeFile(configFile, '{broken-json', 'utf8');
    const store = new ConfigStore(configFile);

    let thrown: unknown;
    try {
      await store.load();
    } catch (error: unknown) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(WmcError);
    expect((thrown as WmcError).code).toBe('INTERNAL_ERROR');

    const filesAfterJsonCorrupt = await readdir(tempDir);
    const corruptBackups = filesAfterJsonCorrupt.filter((name) =>
      name.startsWith('config.json.corrupt.'),
    );
    expect(corruptBackups.length).toBeGreaterThanOrEqual(1);

    // 结构非法时同样应备份并抛错
    await writeFile(configFile, JSON.stringify({ internalPort: -5 }), 'utf8');
    await expect(store.load()).rejects.toMatchObject({
      name: 'WmcError',
      code: 'INTERNAL_ERROR',
    });
  });
});
