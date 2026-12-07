import { CreateProjectInputSchema, UpdateProjectInputSchema, WmcError } from '@wmc/shared';
import { Hono } from 'hono';
import type { ProjectService } from '../../projects/index.js';
import { handleRouteError, parseJsonBody } from './helpers.js';

export interface ProjectsRouteDeps {
  readonly projectService: ProjectService;
}

export function createProjectsRouter(deps: ProjectsRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/projects', (c) => {
    const onlyEnabled = c.req.query('enabled') === 'true';
    const projects = deps.projectService.list(onlyEnabled);
    return c.json({ projects }, 200);
  });

  app.post('/projects', async (c) => {
    const input = await parseJsonBody(c, CreateProjectInputSchema);
    const project = await deps.projectService.create(input);
    return c.json({ project }, 201);
  });

  app.patch('/projects/:alias', async (c) => {
    const alias = c.req.param('alias');
    const patch = await parseJsonBody(c, UpdateProjectInputSchema);
    const project = await deps.projectService.update(alias, patch);
    return c.json({ project }, 200);
  });

  app.delete('/projects/:alias', async (c) => {
    const alias = c.req.param('alias');
    const removed = await deps.projectService.remove(alias);
    if (!removed) {
      throw new WmcError('PROJECT_NOT_FOUND', `项目不存在: ${alias}`, {
        details: { alias },
      });
    }
    return c.json({ deleted: true, alias }, 200);
  });

  return app;
}
