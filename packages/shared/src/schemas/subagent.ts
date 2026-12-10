import { z } from 'zod';
import {
  DEFAULT_CHAT_WEIGHT,
  DEFAULT_MAX_CONCURRENT_TABS,
  DEFAULT_MAX_TOTAL_WEIGHT,
  DEFAULT_RESERVED_POOL_MAX_WEIGHT,
  DEFAULT_RESERVED_PRIORITY_TABS,
  DEFAULT_RUNNING_LEASE_TIMEOUT_MS,
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  DEFAULT_STANDARD_POOL_MAX_WEIGHT,
  DEFAULT_SUBAGENT_TASK_TIMEOUT_MS,
  DEFAULT_SUBAGENT_WORK_TIMEOUT_MS,
  DEFAULT_TASK_WEIGHT,
  MAX_CONCURRENT_TABS_HARD_CAP,
  MIN_RESERVED_PRIORITY_TABS,
} from '../constants/index.js';
import { ToolCallStatusSchema } from './log.js';
import { ProjectAliasSchema } from './project.js';

export {
  DEFAULT_CHAT_WEIGHT,
  DEFAULT_MAX_CONCURRENT_TABS,
  DEFAULT_MAX_TOTAL_WEIGHT,
  DEFAULT_RESERVED_POOL_MAX_WEIGHT,
  DEFAULT_RESERVED_PRIORITY_TABS,
  DEFAULT_RUNNING_LEASE_TIMEOUT_MS,
  DEFAULT_STANDARD_POOL_MAX_WEIGHT,
  DEFAULT_TASK_WEIGHT,
  MAX_CONCURRENT_TABS_HARD_CAP,
  MIN_RESERVED_PRIORITY_TABS,
};

export const SubagentWindowModeSchema = z.enum(['headless', 'headed']);

// 网页子代理执行模式：chat 为轻快问答/代码修改，task 为自带云端沙箱虚拟机的长链路自主任务模式
export const SubagentExecutionModeSchema = z.enum(['chat', 'task']);

// 可选网页端模型档位：default 表示沿用页面当前所选模型不额外切换
export const SubagentModelPreferenceSchema = z.enum([
  'default',
  'auto',
  'hydrogen',
  'neon',
  'carbon',
]);

export const SubagentSessionStatusSchema = z.enum(['idle', 'running', 'closed', 'error']);

export const SubagentPrioritySchema = z.enum(['standard', 'reserved']);

export const SubagentProviderStatusSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  loggedIn: z.boolean(),
  profileDir: z.string(),
  lastCheckedAt: z.string().nullable(),
  browserExecutable: z.string().nullable(),
});

export const SubagentSessionSchema = z.object({
  sessionId: z.string().min(1),
  provider: z.string().min(1),
  projectAlias: z.string().min(1),
  mode: SubagentExecutionModeSchema.default('chat'),
  model: SubagentModelPreferenceSchema.default('default'),
  pure: z.boolean().default(false),
  conversationUrl: z.string().nullable(),
  title: z.string(),
  status: SubagentSessionStatusSchema,
  turnCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  lastActiveAt: z.string().min(1),
  lastError: z.string().nullable(),
  progressText: z.string().nullable().default(null),
  lastReply: z.string().nullable().default(null),
  priority: SubagentPrioritySchema.optional(),
  ephemeral: z.boolean().optional(),
  weight: z.number().int().min(1).max(500).optional(),
});

export const SubagentConfigSchema = z.object({
  defaultProvider: z.string().min(1).default('gemini-web'),
  defaultMode: SubagentExecutionModeSchema.default('chat'),
  defaultModel: SubagentModelPreferenceSchema.default('default'),
  windowMode: SubagentWindowModeSchema.default('headless'),
  autoConfirmToolDialog: z.boolean().default(true),
  idleTimeoutMs: z.number().int().min(30_000).default(DEFAULT_SESSION_IDLE_TIMEOUT_MS),
  taskTimeoutMs: z.number().int().min(10_000).default(DEFAULT_SUBAGENT_TASK_TIMEOUT_MS),
  workTaskTimeoutMs: z.number().int().min(30_000).default(DEFAULT_SUBAGENT_WORK_TIMEOUT_MS),
  browserExecutablePath: z.string().default(''),
  maxTotalWeight: z.number().int().min(4).max(500).default(DEFAULT_MAX_TOTAL_WEIGHT),
  standardPoolMaxWeight: z.number().int().min(1).max(500).default(DEFAULT_STANDARD_POOL_MAX_WEIGHT),
  reservedPoolMaxWeight: z.number().int().min(1).max(500).default(DEFAULT_RESERVED_POOL_MAX_WEIGHT),
  chatWeight: z.number().int().min(1).max(50).default(DEFAULT_CHAT_WEIGHT),
  taskWeight: z.number().int().min(1).max(50).default(DEFAULT_TASK_WEIGHT),
  maxConcurrentTabs: z
    .number()
    .int()
    .min(MIN_RESERVED_PRIORITY_TABS + 1)
    .max(MAX_CONCURRENT_TABS_HARD_CAP)
    .default(DEFAULT_MAX_CONCURRENT_TABS),
  reservedPriorityTabs: z
    .number()
    .int()
    .min(MIN_RESERVED_PRIORITY_TABS)
    .max(MAX_CONCURRENT_TABS_HARD_CAP - 1)
    .default(DEFAULT_RESERVED_PRIORITY_TABS),
  runningLeaseTimeoutMs: z.number().int().min(60_000).default(DEFAULT_RUNNING_LEASE_TIMEOUT_MS),
});

export const DEFAULT_SUBAGENT_CONFIG: Readonly<z.infer<typeof SubagentConfigSchema>> = {
  defaultProvider: 'gemini-web',
  defaultMode: 'chat',
  defaultModel: 'default',
  windowMode: 'headless',
  autoConfirmToolDialog: true,
  idleTimeoutMs: DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  taskTimeoutMs: DEFAULT_SUBAGENT_TASK_TIMEOUT_MS,
  workTaskTimeoutMs: DEFAULT_SUBAGENT_WORK_TIMEOUT_MS,
  browserExecutablePath: '',
  maxTotalWeight: DEFAULT_MAX_TOTAL_WEIGHT,
  standardPoolMaxWeight: DEFAULT_STANDARD_POOL_MAX_WEIGHT,
  reservedPoolMaxWeight: DEFAULT_RESERVED_POOL_MAX_WEIGHT,
  chatWeight: DEFAULT_CHAT_WEIGHT,
  taskWeight: DEFAULT_TASK_WEIGHT,
  maxConcurrentTabs: DEFAULT_MAX_CONCURRENT_TABS,
  reservedPriorityTabs: DEFAULT_RESERVED_PRIORITY_TABS,
  runningLeaseTimeoutMs: DEFAULT_RUNNING_LEASE_TIMEOUT_MS,
};

export const SubagentRunInputSchema = z.object({
  project: ProjectAliasSchema,
  prompt: z.string().min(1),
  provider: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  mode: SubagentExecutionModeSchema.optional(),
  model: SubagentModelPreferenceSchema.optional(),
  pure: z.boolean().optional(),
  priority: SubagentPrioritySchema.optional(),
  ephemeral: z.boolean().optional(),
  weight: z.number().int().min(1).max(500).optional(),
  async: z.boolean().optional(),
  windowMode: SubagentWindowModeSchema.optional(),
});

export const SubagentToolChangeSchema = z.object({
  toolName: z.string().min(1),
  targetSummary: z.string(),
  status: ToolCallStatusSchema,
  durationMs: z.number().nonnegative(),
});

export const SubagentRunResultSchema = z.object({
  sessionId: z.string().min(1),
  provider: z.string().min(1),
  project: z.string().min(1),
  mode: SubagentExecutionModeSchema,
  model: SubagentModelPreferenceSchema,
  pure: z.boolean().optional(),
  status: SubagentSessionStatusSchema,
  async: z.boolean(),
  reply: z.string(),
  progressText: z.string().nullable().optional(),
  conversationUrl: z.string().nullable(),
  durationMs: z.number().nonnegative(),
  toolChanges: z.array(SubagentToolChangeSchema),
  priority: SubagentPrioritySchema.optional(),
  ephemeral: z.boolean().optional(),
  weight: z.number().int().positive().optional(),
});

export const SubagentPollResultSchema = z.object({
  sessionId: z.string().min(1),
  provider: z.string().min(1),
  project: z.string().min(1),
  mode: SubagentExecutionModeSchema,
  model: SubagentModelPreferenceSchema,
  pure: z.boolean().optional(),
  status: SubagentSessionStatusSchema,
  turnCount: z.number().int().nonnegative(),
  title: z.string(),
  conversationUrl: z.string().nullable(),
  progressText: z.string().nullable(),
  reply: z.string().nullable(),
  lastError: z.string().nullable(),
  durationMs: z.number().nonnegative().nullable(),
  toolChanges: z.array(SubagentToolChangeSchema),
  lastActiveAt: z.string().min(1),
  priority: SubagentPrioritySchema.optional(),
  ephemeral: z.boolean().optional(),
  weight: z.number().int().positive().optional(),
});

export const SubagentMessageRoleSchema = z.enum(['user', 'assistant']);

export const SubagentConversationMessageSchema = z.object({
  index: z.number().int().nonnegative(),
  role: SubagentMessageRoleSchema,
  text: z.string(),
});

export const SubagentAttachInputSchema = z.object({
  project: ProjectAliasSchema,
  conversation: z.string().trim().min(1),
  provider: z.string().trim().min(1).optional(),
  mode: SubagentExecutionModeSchema.optional(),
  model: SubagentModelPreferenceSchema.optional(),
  pure: z.boolean().optional(),
  title: z.string().trim().optional(),
  sync: z.boolean().optional(),
  maxMessages: z.number().int().min(1).max(100).optional(),
  windowMode: SubagentWindowModeSchema.optional(),
});

export const SubagentInspectInputSchema = z
  .object({
    sessionId: z.string().trim().min(1).optional(),
    conversation: z.string().trim().min(1).optional(),
    provider: z.string().trim().min(1).optional(),
    maxMessages: z.number().int().min(1).max(100).optional(),
    autoConfirm: z.boolean().optional(),
    windowMode: SubagentWindowModeSchema.optional(),
  })
  .refine(
    (value) => value.sessionId !== undefined || value.conversation !== undefined,
    '必须提供 sessionId 或 conversation 其中之一',
  );

export const SubagentInspectResultSchema = z.object({
  sessionId: z.string().min(1).nullable(),
  provider: z.string().min(1),
  project: z.string().min(1).nullable(),
  mode: SubagentExecutionModeSchema.nullable(),
  model: SubagentModelPreferenceSchema.nullable(),
  pure: z.boolean().nullable().optional(),
  status: SubagentSessionStatusSchema,
  title: z.string(),
  conversationUrl: z.string().min(1),
  turnCount: z.number().int().nonnegative(),
  isGenerating: z.boolean(),
  hasPendingConfirm: z.boolean(),
  autoConfirmedCount: z.number().int().nonnegative(),
  progressText: z.string().nullable(),
  latestReply: z.string().nullable(),
  messages: z.array(SubagentConversationMessageSchema),
  totalMessages: z.number().int().nonnegative(),
  truncated: z.boolean(),
  liveSynced: z.boolean(),
  syncedAt: z.string().min(1),
  note: z.string().nullable().optional(),
});

export const SubagentAttachResultSchema = z.object({
  session: SubagentSessionSchema,
  alreadyExisted: z.boolean(),
  inspection: SubagentInspectResultSchema.nullable(),
});

export const SubagentWeightPoolUsageSchema = z.object({
  maxWeight: z.number().int().nonnegative(),
  usedWeight: z.number().int().nonnegative(),
  availableWeight: z.number().int().nonnegative(),
});

export const SubagentTabCapacityUsageSchema = z.object({
  maxConcurrentTabs: z.number().int().nonnegative(),
  reservedPriorityTabs: z.number().int().nonnegative(),
  activeTabs: z.number().int().nonnegative(),
  standardActiveTabs: z.number().int().nonnegative(),
  reservedActiveTabs: z.number().int().nonnegative(),
  availableStandardTabs: z.number().int().nonnegative(),
  availableReservedTabs: z.number().int().nonnegative(),
});

export const SubagentProjectCapacityItemSchema = z.object({
  projectAlias: z.string(),
  priority: SubagentPrioritySchema,
  sessions: z.number().int().nonnegative(),
  usedWeight: z.number().int().nonnegative(),
});

export const SubagentCapacitySnapshotSchema = z.object({
  maxTotalWeight: z.number().int().nonnegative(),
  standardPool: SubagentWeightPoolUsageSchema,
  reservedPool: SubagentWeightPoolUsageSchema,
  tabs: SubagentTabCapacityUsageSchema,
  byProject: z.array(SubagentProjectCapacityItemSchema),
  activeRunningSessions: z.number().int().nonnegative(),
});
