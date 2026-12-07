import type { DaemonRuntimeInfo } from '@wmc/shared';
import { Hono } from 'hono';

export interface HealthRouteDeps {
  readonly runtimeInfo: DaemonRuntimeInfo;
}

/**
 * 免鉴权存活探活路由，供 CLI 与 Tauri 外壳在拉起守护进程前后检测端口状态。
 */
export function createHealthRouter(deps: HealthRouteDeps): Hono {
  const app = new Hono();

  app.get('/health', (c) =>
    c.json({
      ok: true,
      pid: deps.runtimeInfo.pid,
      internalPort: deps.runtimeInfo.internalPort,
      publicPort: deps.runtimeInfo.publicPort,
      startedAt: deps.runtimeInfo.startedAt,
      version: deps.runtimeInfo.version,
    }),
  );

  return app;
}
