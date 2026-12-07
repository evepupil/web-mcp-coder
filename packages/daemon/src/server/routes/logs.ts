import {
  type ActivityLogFilter,
  ToolCallStatusSchema,
  ToolSourceSchema,
  WmcError,
} from '@wmc/shared';
import { Hono } from 'hono';
import type { ActivityLogStore } from '../../storage/index.js';
import { handleRouteError, parseOptionalIntQuery, readTrimmedQuery } from './helpers.js';

export interface LogsRouteDeps {
  readonly activityLogStore: ActivityLogStore;
}

export function createLogsRouter(deps: LogsRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/logs', (c) => {
    const filter: ActivityLogFilter = {};

    const projectAlias = readTrimmedQuery(c, 'projectAlias', 'project');
    if (projectAlias !== undefined) {
      filter.projectAlias = projectAlias;
    }

    const toolName = readTrimmedQuery(c, 'toolName');
    if (toolName !== undefined) {
      filter.toolName = toolName;
    }

    const rawSource = readTrimmedQuery(c, 'source');
    if (rawSource !== undefined) {
      const parsedSource = ToolSourceSchema.safeParse(rawSource);
      if (!parsedSource.success) {
        throw new WmcError('INVALID_ARGUMENT', `无效的调用来源筛选值: ${rawSource}`);
      }
      filter.source = parsedSource.data;
    }

    const rawStatus = readTrimmedQuery(c, 'status');
    if (rawStatus !== undefined) {
      const parsedStatus = ToolCallStatusSchema.safeParse(rawStatus);
      if (!parsedStatus.success) {
        throw new WmcError('INVALID_ARGUMENT', `无效的调用状态筛选值: ${rawStatus}`);
      }
      filter.status = parsedStatus.data;
    }

    const search = readTrimmedQuery(c, 'search');
    if (search !== undefined) {
      filter.search = search;
    }

    const since = readTrimmedQuery(c, 'since');
    if (since !== undefined) {
      filter.since = since;
    }

    const until = readTrimmedQuery(c, 'until');
    if (until !== undefined) {
      filter.until = until;
    }

    const limit = parseOptionalIntQuery(c.req.query('limit'), 'limit', { min: 1, max: 1_000 });
    if (limit !== undefined) {
      filter.limit = limit;
    }

    const offset = parseOptionalIntQuery(c.req.query('offset'), 'offset', { min: 0 });
    if (offset !== undefined) {
      filter.offset = offset;
    }

    const result = deps.activityLogStore.query(filter);
    return c.json(result, 200);
  });

  app.get('/logs/:id', (c) => {
    const id = c.req.param('id');
    const item = deps.activityLogStore.getById(id);
    if (item === null) {
      throw new WmcError('FILE_NOT_FOUND', `调用日志不存在: ${id}`, {
        statusCode: 404,
        details: { id },
      });
    }
    return c.json({ item }, 200);
  });

  app.delete('/logs', (c) => {
    const deleted = deps.activityLogStore.clear();
    return c.json({ deleted }, 200);
  });

  return app;
}
