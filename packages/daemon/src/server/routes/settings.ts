import { type DaemonRuntimeInfo, WmcError } from '@wmc/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import type { ActivityLogStore, ConfigStore, WmcPaths } from '../../storage/index.js';
import { handleRouteError, parseJsonBody } from './helpers.js';

export interface SettingsRouteDeps {
  readonly configStore: ConfigStore;
  readonly paths: WmcPaths;
  readonly runtimeInfo: DaemonRuntimeInfo;
  readonly activityLogStore: ActivityLogStore;
  readonly onShutdown: () => Promise<void> | void;
}

const UpdateSettingsBodySchema = z.object({
  internalPort: z.number().int().min(1).max(65535).optional(),
  publicPort: z.number().int().min(1).max(65535).optional(),
  logging: z
    .object({
      retentionDays: z.number().int().min(1).max(3650).optional(),
      maxRows: z.number().int().min(100).max(5_000_000).optional(),
    })
    .optional(),
});

function buildSettingsPayload(deps: SettingsRouteDeps) {
  const config = deps.configStore.get();
  return {
    internalPort: config.internalPort,
    publicPort: config.publicPort,
    activeInternalPort: deps.runtimeInfo.internalPort,
    activePublicPort: deps.runtimeInfo.publicPort,
    restartRequired:
      config.internalPort !== deps.runtimeInfo.internalPort ||
      config.publicPort !== deps.runtimeInfo.publicPort,
    logging: config.logging,
    paths: {
      homeDir: deps.paths.homeDir,
      configFile: deps.paths.configFile,
      sqliteFile: deps.paths.sqliteFile,
    },
  };
}

export function createSettingsRouter(deps: SettingsRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/settings', (c) => c.json(buildSettingsPayload(deps), 200));

  app.patch('/settings', async (c) => {
    const patch = await parseJsonBody(c, UpdateSettingsBodySchema);
    const updated = await deps.configStore.update((draft) => {
      const nextInternalPort = patch.internalPort ?? draft.internalPort;
      const nextPublicPort = patch.publicPort ?? draft.publicPort;
      // 双端口物理隔离不变量：内部控制端口与公网编程端口禁止复用同一端口
      if (nextInternalPort === nextPublicPort) {
        throw new WmcError('INVALID_ARGUMENT', '内部控制端口与公网编程端口不能相同');
      }

      draft.internalPort = nextInternalPort;
      draft.publicPort = nextPublicPort;

      if (patch.logging?.retentionDays !== undefined) {
        draft.logging.retentionDays = patch.logging.retentionDays;
      }
      if (patch.logging?.maxRows !== undefined) {
        draft.logging.maxRows = patch.logging.maxRows;
      }
    });

    if (patch.logging !== undefined) {
      deps.activityLogStore.prune(updated.logging.retentionDays, updated.logging.maxRows);
    }

    return c.json(buildSettingsPayload(deps), 200);
  });

  app.post('/daemon/shutdown', (c) => {
    // 延后一个极短时间片执行停机，保证本次 HTTP 响应先完整写回客户端
    setTimeout(() => {
      void Promise.resolve(deps.onShutdown());
    }, 50);

    return c.json({ ok: true, shuttingDown: true }, 200);
  });

  return app;
}
