import { TunnelModeSchema, TunnelProtocolSchema } from '@wmc/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import type { ConfigStore } from '../../storage/index.js';
import type { TunnelManager } from '../../tunnel/index.js';
import { handleRouteError, parseJsonBody, parseOptionalJsonBody } from './helpers.js';

export interface TunnelRouteDeps {
  readonly configStore: ConfigStore;
  readonly tunnelManager: TunnelManager;
}

const UpdateTunnelBodySchema = z.object({
  mode: TunnelModeSchema.optional(),
  protocol: TunnelProtocolSchema.optional(),
  namedToken: z.string().optional(),
  publicHostname: z.string().optional(),
  autoStart: z.boolean().optional(),
});

const StartTunnelBodySchema = z.object({
  mode: TunnelModeSchema.optional(),
});

function buildTunnelPayload(deps: TunnelRouteDeps) {
  return {
    config: deps.configStore.get().tunnel,
    status: deps.tunnelManager.getStatus(),
    endpoints: deps.tunnelManager.getAccessEndpoints(),
  };
}

export function createTunnelRouter(deps: TunnelRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/tunnel', (c) => c.json(buildTunnelPayload(deps), 200));

  app.patch('/tunnel', async (c) => {
    const patch = await parseJsonBody(c, UpdateTunnelBodySchema);
    await deps.configStore.update((draft) => {
      if (patch.mode !== undefined) {
        draft.tunnel.mode = patch.mode;
      }
      if (patch.protocol !== undefined) {
        draft.tunnel.protocol = patch.protocol;
      }
      if (patch.namedToken !== undefined) {
        draft.tunnel.namedToken = patch.namedToken;
      }
      if (patch.publicHostname !== undefined) {
        draft.tunnel.publicHostname = patch.publicHostname;
      }
      if (patch.autoStart !== undefined) {
        draft.tunnel.autoStart = patch.autoStart;
      }
    });

    return c.json(buildTunnelPayload(deps), 200);
  });

  app.post('/tunnel/start', async (c) => {
    const body = await parseOptionalJsonBody(c, StartTunnelBodySchema);
    await deps.tunnelManager.start(body.mode);
    return c.json(buildTunnelPayload(deps), 200);
  });

  app.post('/tunnel/stop', async (c) => {
    await deps.tunnelManager.stop();
    return c.json(buildTunnelPayload(deps), 200);
  });

  return app;
}
