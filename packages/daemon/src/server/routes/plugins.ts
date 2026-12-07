import { WmcError } from '@wmc/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import type { PluginHost } from '../../plugins/index.js';
import { handleRouteError, parseJsonBody, parseOptionalJsonBody } from './helpers.js';

export interface PluginsRouteDeps {
  readonly pluginHost: PluginHost;
}

const UpdatePluginBodySchema = z.object({
  enabled: z.boolean().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
});

const PluginActionPayloadSchema = z.record(z.string(), z.unknown());

export function createPluginsRouter(deps: PluginsRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/plugins', (c) => {
    const plugins = deps.pluginHost.listSummaries();
    const cliCommands = deps.pluginHost.getCliCommands();
    return c.json({ plugins, cliCommands }, 200);
  });

  app.patch('/plugins/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c, UpdatePluginBodySchema);
    if (body.enabled === undefined && body.settings === undefined) {
      throw new WmcError('INVALID_ARGUMENT', '至少需要提供 enabled 或 settings 字段');
    }

    if (body.enabled !== undefined) {
      await deps.pluginHost.setPluginEnabled(id, body.enabled);
    }
    if (body.settings !== undefined) {
      await deps.pluginHost.updatePluginSettings(id, body.settings);
    }

    const plugin = deps.pluginHost.listSummaries().find((item) => item.id === id) ?? null;
    const settings = deps.pluginHost.getPluginSettings(id);
    return c.json({ plugin, settings }, 200);
  });

  app.get('/plugins/:id/panel', async (c) => {
    const id = c.req.param('id');
    const panel = await deps.pluginHost.getPanelSnapshot(id);
    if (panel === null) {
      throw new WmcError('PLUGIN_ERROR', `插件不存在或未声明面板: ${id}`, {
        statusCode: 404,
        details: { pluginId: id },
      });
    }
    const settings = deps.pluginHost.getPluginSettings(id);
    return c.json({ panel, settings }, 200);
  });

  app.post('/plugins/:id/actions/:actionId', async (c) => {
    const id = c.req.param('id');
    const actionId = c.req.param('actionId');
    const payload = await parseOptionalJsonBody(c, PluginActionPayloadSchema);
    const result = await deps.pluginHost.invokeAction(id, actionId, payload);
    return c.json({ pluginId: id, actionId, result }, 200);
  });

  return app;
}
