import type { PluginSessionFilter } from '@wmc/plugin-sdk';
import { SubagentPrioritySchema, SubagentSessionStatusSchema, WmcError } from '@wmc/shared';
import { Hono } from 'hono';
import type { DaemonEventBus, SessionStore } from '../../storage/index.js';
import { handleRouteError, readTrimmedQuery } from './helpers.js';

export interface SessionsRouteDeps {
  readonly sessionStore: SessionStore;
  readonly eventBus?: DaemonEventBus | undefined;
}

export function createSessionsRouter(deps: SessionsRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/sessions', async (c) => {
    const filter: PluginSessionFilter = {};

    const provider = readTrimmedQuery(c, 'provider');
    if (provider !== undefined) {
      filter.provider = provider;
    }

    const projectAlias = readTrimmedQuery(c, 'projectAlias', 'project');
    if (projectAlias !== undefined) {
      filter.projectAlias = projectAlias;
    }

    const rawStatus = readTrimmedQuery(c, 'status');
    if (rawStatus !== undefined) {
      const parsedStatus = SubagentSessionStatusSchema.safeParse(rawStatus);
      if (!parsedStatus.success) {
        throw new WmcError('INVALID_ARGUMENT', `无效的会话状态筛选值: ${rawStatus}`);
      }
      filter.status = parsedStatus.data;
    }

    const rawPriority = readTrimmedQuery(c, 'priority');
    if (rawPriority !== undefined) {
      const parsedPriority = SubagentPrioritySchema.safeParse(rawPriority);
      if (!parsedPriority.success) {
        throw new WmcError('INVALID_ARGUMENT', `无效的会话优先级筛选值: ${rawPriority}`);
      }
      filter.priority = parsedPriority.data;
    }

    const sessions = await deps.sessionStore.list(filter);
    return c.json({ sessions }, 200);
  });

  app.delete('/sessions/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId');
    const deleted = await deps.sessionStore.delete(sessionId);
    if (!deleted) {
      throw new WmcError('FILE_NOT_FOUND', `子代理会话不存在: ${sessionId}`, {
        statusCode: 404,
        details: { sessionId },
      });
    }

    if (deps.eventBus !== undefined) {
      const sessions = await deps.sessionStore.list();
      deps.eventBus.emit({
        type: 'sessions_updated',
        timestamp: new Date().toISOString(),
        data: { sessions },
      });
    }

    return c.json({ deleted: true, sessionId }, 200);
  });

  return app;
}
