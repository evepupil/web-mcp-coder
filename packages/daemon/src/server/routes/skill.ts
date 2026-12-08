import { InstallSkillInputSchema, WEB_MCP_CODER_SKILL_MD } from '@wmc/shared';
import { Hono } from 'hono';
import { getSkillStatus, installSkillToTargets } from '../../skill/index.js';
import { handleRouteError, parseOptionalJsonBody } from './helpers.js';

export function createSkillRouter(): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/skill', async (c) => {
    const status = await getSkillStatus();
    return c.json(status, 200);
  });

  app.get('/skill/raw', (c) => {
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return c.body(WEB_MCP_CODER_SKILL_MD, 200);
  });

  app.post('/skill/install', async (c) => {
    const body = await parseOptionalJsonBody(c, InstallSkillInputSchema);
    const result = await installSkillToTargets(body.targets);
    return c.json(result, 200);
  });

  return app;
}
