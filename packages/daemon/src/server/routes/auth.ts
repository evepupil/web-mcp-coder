import { Hono } from 'hono';
import { z } from 'zod';
import { rotatePublicSecrets } from '../../auth/index.js';
import type { ConfigStore, OAuthStore } from '../../storage/index.js';
import type { TunnelManager } from '../../tunnel/index.js';
import { handleRouteError, parseJsonBody } from './helpers.js';

export interface AuthRouteDeps {
  readonly configStore: ConfigStore;
  readonly oauthStore: OAuthStore;
  readonly tunnelManager: TunnelManager;
}

const UpdatePublicAuthBodySchema = z.object({
  urlSecret: z.string().optional(),
  bearerToken: z.string().optional(),
  oauthEnabled: z.boolean().optional(),
  oauthPasscode: z.string().optional(),
  requireAuth: z.boolean().optional(),
});

function buildAuthPayload(deps: AuthRouteDeps) {
  return {
    publicAuth: deps.configStore.get().publicAuth,
    endpoints: deps.tunnelManager.getAccessEndpoints(),
  };
}

export function createAuthRouter(deps: AuthRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/auth', (c) => c.json(buildAuthPayload(deps), 200));

  app.patch('/auth', async (c) => {
    const patch = await parseJsonBody(c, UpdatePublicAuthBodySchema);
    await deps.configStore.update((draft) => {
      if (patch.urlSecret !== undefined) {
        draft.publicAuth.urlSecret = patch.urlSecret;
      }
      if (patch.bearerToken !== undefined) {
        draft.publicAuth.bearerToken = patch.bearerToken;
      }
      if (patch.oauthEnabled !== undefined) {
        draft.publicAuth.oauthEnabled = patch.oauthEnabled;
      }
      if (patch.oauthPasscode !== undefined) {
        draft.publicAuth.oauthPasscode = patch.oauthPasscode;
      }
      if (patch.requireAuth !== undefined) {
        draft.publicAuth.requireAuth = patch.requireAuth;
      }
    });

    return c.json(buildAuthPayload(deps), 200);
  });

  app.post('/auth/rotate', async (c) => {
    await rotatePublicSecrets(deps.configStore, deps.oauthStore);
    return c.json(buildAuthPayload(deps), 200);
  });

  return app;
}
