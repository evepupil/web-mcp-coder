import type {
  ActivityLogEntry,
  OverviewHourlyBucket,
  OverviewProjectBreakdown,
  OverviewStats,
  OverviewTimeRange,
  OverviewToolRanking,
} from '@wmc/shared';

const READ_TOOL_NAMES = new Set<string>([
  'list_projects',
  'list_directory',
  'read_file',
  'search_files',
  'git_status_diff',
]);

const WRITE_TOOL_NAMES = new Set<string>(['write_file', 'edit_file', 'move_path', 'delete_path']);

const EXEC_TOOL_NAMES = new Set<string>(['run_command']);

const HOUR_COUNT = 24;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

interface BucketAccumulator {
  hour: string;
  successCount: number;
  execCount: number;
  errorOrDeniedCount: number;
  totalCount: number;
  durationSum: number;
}

interface ProjectAccumulator {
  projectAlias: string;
  calls: number;
  durationSum: number;
  errorOrDeniedCount: number;
}

interface ToolAccumulator {
  toolName: string;
  calls: number;
  durationSum: number;
  maxDurationMs: number;
  failedCount: number;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isSubagentTurnEntry(entry: ActivityLogEntry): boolean {
  return entry.source === 'subagent' || entry.toolName === 'subagent_run';
}

export function resolveOverviewRangeStart(range: OverviewTimeRange, now: Date): string | null {
  switch (range) {
    case 'today': {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      return startOfDay.toISOString();
    }
    case '24h':
      return new Date(now.getTime() - MS_PER_DAY).toISOString();
    case '7d':
      return new Date(now.getTime() - 7 * MS_PER_DAY).toISOString();
    case '30d':
      return new Date(now.getTime() - 30 * MS_PER_DAY).toISOString();
    case 'all':
      return null;
  }
}

export function computeOverviewStats(entries: readonly ActivityLogEntry[]): OverviewStats {
  let readCalls = 0;
  let writeCalls = 0;
  let execCalls = 0;
  let successCalls = 0;
  let deniedCount = 0;
  let errorCount = 0;
  let subagentTurns = 0;
  let totalDurationMs = 0;

  const durations: number[] = [];
  const activeProjectSet = new Set<string>();
  const projectMap = new Map<string, ProjectAccumulator>();
  const toolMap = new Map<string, ToolAccumulator>();

  const bucketAccumulators: BucketAccumulator[] = Array.from({ length: HOUR_COUNT }, (_, hour) => ({
    hour: `${String(hour).padStart(2, '0')}:00`,
    successCount: 0,
    execCount: 0,
    errorOrDeniedCount: 0,
    totalCount: 0,
    durationSum: 0,
  }));

  for (const entry of entries) {
    if (READ_TOOL_NAMES.has(entry.toolName)) {
      readCalls += 1;
    } else if (WRITE_TOOL_NAMES.has(entry.toolName)) {
      writeCalls += 1;
    } else if (EXEC_TOOL_NAMES.has(entry.toolName)) {
      execCalls += 1;
    }

    const isSuccess = entry.status === 'success';
    if (isSuccess) {
      successCalls += 1;
    } else if (entry.status === 'denied' || entry.status === 'out_of_bounds') {
      deniedCount += 1;
    } else {
      errorCount += 1;
    }

    if (isSubagentTurnEntry(entry)) {
      subagentTurns += 1;
    }

    totalDurationMs += entry.durationMs;
    durations.push(entry.durationMs);

    const parsedDate = new Date(entry.timestamp);
    if (!Number.isNaN(parsedDate.getTime())) {
      const hourIndex = parsedDate.getUTCHours();
      const bucket = bucketAccumulators[hourIndex];
      if (bucket !== undefined) {
        bucket.totalCount += 1;
        bucket.durationSum += entry.durationMs;
        if (!isSuccess) {
          bucket.errorOrDeniedCount += 1;
        } else if (EXEC_TOOL_NAMES.has(entry.toolName)) {
          bucket.execCount += 1;
        } else {
          bucket.successCount += 1;
        }
      }
    }

    if (entry.projectAlias !== null && entry.projectAlias.length > 0) {
      activeProjectSet.add(entry.projectAlias);
      let projectAcc = projectMap.get(entry.projectAlias);
      if (projectAcc === undefined) {
        projectAcc = {
          projectAlias: entry.projectAlias,
          calls: 0,
          durationSum: 0,
          errorOrDeniedCount: 0,
        };
        projectMap.set(entry.projectAlias, projectAcc);
      }
      projectAcc.calls += 1;
      projectAcc.durationSum += entry.durationMs;
      if (!isSuccess) {
        projectAcc.errorOrDeniedCount += 1;
      }
    }

    let toolAcc = toolMap.get(entry.toolName);
    if (toolAcc === undefined) {
      toolAcc = {
        toolName: entry.toolName,
        calls: 0,
        durationSum: 0,
        maxDurationMs: 0,
        failedCount: 0,
      };
      toolMap.set(entry.toolName, toolAcc);
    }
    toolAcc.calls += 1;
    toolAcc.durationSum += entry.durationMs;
    if (entry.durationMs > toolAcc.maxDurationMs) {
      toolAcc.maxDurationMs = entry.durationMs;
    }
    if (!isSuccess) {
      toolAcc.failedCount += 1;
    }
  }

  const totalCalls = entries.length;
  const avgDurationMs = totalCalls === 0 ? 0 : round2(totalDurationMs / totalCalls);

  durations.sort((a, b) => a - b);
  let p95DurationMs = 0;
  if (durations.length > 0) {
    const p95Index = Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1);
    p95DurationMs = round2(durations[p95Index] ?? 0);
  }

  const successRate = totalCalls === 0 ? 0 : round2((successCalls / totalCalls) * 100);

  const hourlyBuckets: OverviewHourlyBucket[] = bucketAccumulators.map((bucket) => ({
    hour: bucket.hour,
    successCount: bucket.successCount,
    execCount: bucket.execCount,
    errorOrDeniedCount: bucket.errorOrDeniedCount,
    avgDurationMs: bucket.totalCount === 0 ? 0 : round2(bucket.durationSum / bucket.totalCount),
  }));

  const projectBreakdown: OverviewProjectBreakdown[] = [...projectMap.values()]
    .map((item) => ({
      projectAlias: item.projectAlias,
      calls: item.calls,
      avgDurationMs: round2(item.durationSum / item.calls),
      errorOrDeniedCount: item.errorOrDeniedCount,
    }))
    .sort((a, b) => b.calls - a.calls || a.projectAlias.localeCompare(b.projectAlias));

  const toolRanking: OverviewToolRanking[] = [...toolMap.values()]
    .map((item) => ({
      toolName: item.toolName,
      calls: item.calls,
      avgDurationMs: round2(item.durationSum / item.calls),
      maxDurationMs: round2(item.maxDurationMs),
      failedCount: item.failedCount,
    }))
    .sort(
      (a, b) =>
        b.calls - a.calls ||
        b.avgDurationMs - a.avgDurationMs ||
        a.toolName.localeCompare(b.toolName),
    );

  return {
    totalCalls,
    readCalls,
    writeCalls,
    execCalls,
    avgDurationMs,
    p95DurationMs,
    successRate,
    deniedCount,
    errorCount,
    activeProjects: activeProjectSet.size,
    subagentTurns,
    hourlyBuckets,
    projectBreakdown,
    toolRanking,
  };
}
