import { InstallSkillInputSchema, WmcError } from '@wmc/shared';
import { Hono } from 'hono';
import type { PluginHost } from '../../plugins/index.js';
import { getSkillStatus, installSkillToTargets } from '../../skill/index.js';
import { handleRouteError, parseOptionalJsonBody } from './helpers.js';

export interface SkillRouteDeps {
  readonly pluginHost?: PluginHost | undefined;
}

export function createSkillRouter(deps?: SkillRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  const readSubSkills = () => deps?.pluginHost?.getSubSkills() ?? [];

  app.get('/skill', async (c) => {
    const status = await getSkillStatus({ subSkills: readSubSkills() });
    return c.json(status, 200);
  });

  app.get('/skill/raw', async (c) => {
    const status = await getSkillStatus({ subSkills: readSubSkills() });
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return c.body(status.content, 200);
  });

  app.get('/skill/references/:name', async (c) => {
    const rawName = c.req.param('name').trim();
    const id = rawName.endsWith('.md') ? rawName.slice(0, -3) : rawName;
    const status = await getSkillStatus({ subSkills: readSubSkills() });
    const matched = status.subSkills.find((item) => item.id === id);
    if (matched === undefined) {
      throw new WmcError('FILE_NOT_FOUND', `未找到插件子 Skill: ${rawName}`);
    }
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return c.body(matched.content, 200);
  });

  app.post('/skill/install', async (c) => {
    const body = await parseOptionalJsonBody(c, InstallSkillInputSchema);
    const result = await installSkillToTargets(body.targets, {
      subSkills: readSubSkills(),
    });
    return c.json(result, 200);
  });

  return app;
}
