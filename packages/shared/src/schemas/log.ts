import { z } from 'zod';

export const ToolSourceSchema = z.enum([
  'remote-coding-mcp',
  'local-control-mcp',
  'cli',
  'subagent',
]);

export const ToolCallStatusSchema = z.enum(['success', 'denied', 'out_of_bounds', 'error']);

export const ActivityLogEntrySchema = z.object({
  id: z.string().min(1),
  timestamp: z.string().min(1),
  source: ToolSourceSchema,
  projectAlias: z.string().nullable(),
  toolName: z.string().min(1),
  targetSummary: z.string(),
  argsJson: z.string(),
  resultSummary: z.string(),
  diffText: z.string().nullable(),
  commandOutput: z.string().nullable(),
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  status: ToolCallStatusSchema,
  errorCode: z.string().nullable(),
  sessionId: z.string().nullable(),
});

export const CreateActivityLogInputSchema = z.object({
  id: z.string().min(1).optional(),
  timestamp: z.string().min(1).optional(),
  source: ToolSourceSchema,
  projectAlias: z.string().nullable().optional(),
  toolName: z.string().min(1),
  targetSummary: z.string(),
  argsJson: z.string(),
  resultSummary: z.string(),
  diffText: z.string().nullable().optional(),
  commandOutput: z.string().nullable().optional(),
  exitCode: z.number().int().nullable().optional(),
  durationMs: z.number().nonnegative(),
  status: ToolCallStatusSchema,
  errorCode: z.string().nullable().optional(),
  sessionId: z.string().nullable().optional(),
});

export const ActivityLogFilterSchema = z.object({
  projectAlias: z.string().min(1).optional(),
  toolName: z.string().min(1).optional(),
  source: ToolSourceSchema.optional(),
  status: ToolCallStatusSchema.optional(),
  search: z.string().optional(),
  since: z.string().optional(),
  until: z.string().optional(),
  limit: z.number().int().min(1).max(1_000).optional(),
  offset: z.number().int().min(0).optional(),
});

export const OverviewTimeRangeSchema = z.enum(['today', '24h', '7d', '30d', 'all']);

export const OverviewHourlyBucketSchema = z.object({
  hour: z.string(),
  successCount: z.number().int().nonnegative(),
  execCount: z.number().int().nonnegative(),
  errorOrDeniedCount: z.number().int().nonnegative(),
  avgDurationMs: z.number().nonnegative(),
});

export const OverviewProjectBreakdownSchema = z.object({
  projectAlias: z.string(),
  calls: z.number().int().nonnegative(),
  avgDurationMs: z.number().nonnegative(),
  errorOrDeniedCount: z.number().int().nonnegative(),
});

export const OverviewToolRankingSchema = z.object({
  toolName: z.string(),
  calls: z.number().int().nonnegative(),
  avgDurationMs: z.number().nonnegative(),
  maxDurationMs: z.number().nonnegative(),
  failedCount: z.number().int().nonnegative(),
});

export const OverviewStatsSchema = z.object({
  totalCalls: z.number().int().nonnegative(),
  readCalls: z.number().int().nonnegative(),
  writeCalls: z.number().int().nonnegative(),
  execCalls: z.number().int().nonnegative(),
  avgDurationMs: z.number().nonnegative(),
  p95DurationMs: z.number().nonnegative(),
  successRate: z.number().min(0).max(100),
  deniedCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  activeProjects: z.number().int().nonnegative(),
  subagentTurns: z.number().int().nonnegative(),
  hourlyBuckets: z.array(OverviewHourlyBucketSchema),
  projectBreakdown: z.array(OverviewProjectBreakdownSchema),
  toolRanking: z.array(OverviewToolRankingSchema),
});
