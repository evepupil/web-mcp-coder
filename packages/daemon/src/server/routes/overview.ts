import { OverviewTimeRangeSchema, WmcError } from '@wmc/shared';
import { Hono } from 'hono';
import type { ActivityLogStore } from '../../storage/index.js';
import { handleRouteError, readTrimmedQuery } from './helpers.js';

export interface OverviewRouteDeps {
  readonly activityLogStore: ActivityLogStore;
}

export function createOverviewRouter(deps: OverviewRouteDeps): Hono {
  const app = new Hono();
  app.onError((error, c) => handleRouteError(c, error));

  app.get('/overview', (c) => {
    const rawRange = readTrimmedQuery(c, 'range') ?? '24h';
    const parsedRange = OverviewTimeRangeSchema.safeParse(rawRange);
    if (!parsedRange.success) {
      throw new WmcError('INVALID_ARGUMENT', `不支持的统计时间范围: ${rawRange}`);
    }

    const projectAlias = readTrimmedQuery(c, 'project', 'projectAlias');
    const stats =
      projectAlias !== undefined
        ? deps.activityLogStore.getOverviewStats(parsedRange.data, projectAlias)
        : deps.activityLogStore.getOverviewStats(parsedRange.data);

    return c.json(stats, 200);
  });

  return app;
}
