import { z } from 'zod';
import {
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  DEFAULT_SUBAGENT_TASK_TIMEOUT_MS,
  DEFAULT_SUBAGENT_WORK_TIMEOUT_MS,
} from '../constants/index.js';
import { ToolCallStatusSchema } from './log.js';
import { ProjectAliasSchema } from './project.js';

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

export const DEFAULT_SUBAGENT_WAIT_MANY_TIMEOUT_MS = 300_000;
export const MAX_SUBAGENT_WAIT_TIMEOUT_MS = 600_000;
export const DEFAULT_SUBAGENT_WAIT_POLL_INTERVAL_MS = 2_000;
export const DEFAULT_SUBAGENT_WAIT_MAX_REPLY_CHARS = 1_500;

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
};

export const SubagentRunInputSchema = z.object({
  project: ProjectAliasSchema,
  prompt: z.string().min(1),
  provider: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  mode: SubagentExecutionModeSchema.optional(),
  model: SubagentModelPreferenceSchema.optional(),
  pure: z.boolean().optional(),
  async: z.boolean().optional(),
  wait: z.boolean().optional(),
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
  replyTruncated: z.boolean().optional(),
  replyChars: z.number().int().nonnegative().optional(),
  cumulativeReplyChars: z.number().int().nonnegative().optional(),
  rolloverRecommended: z.boolean().optional(),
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

export const SubagentWaitManyInputSchema = z.object({
  sessionIds: z.array(z.string().trim().min(1)).min(1),
  timeoutMs: z.number().int().min(1).max(MAX_SUBAGENT_WAIT_TIMEOUT_MS).optional(),
  pollIntervalMs: z.number().int().min(1).max(60_000).optional(),
  maxReplyChars: z.number().int().min(0).max(200_000).optional(),
});

export const SubagentWaitManyItemSchema = z.object({
  sessionId: z.string().min(1),
  provider: z.string().min(1),
  project: z.string().min(1),
  mode: SubagentExecutionModeSchema,
  model: SubagentModelPreferenceSchema,
  pure: z.boolean().optional(),
  status: SubagentSessionStatusSchema,
  turnCount: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative().nullable(),
  conversationUrl: z.string().nullable(),
  progressText: z.string().nullable(),
  reply: z.string().nullable(),
  replyTruncated: z.boolean(),
  replyChars: z.number().int().nonnegative(),
  toolChangeCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  rolloverRecommended: z.boolean(),
});

export const SubagentWaitSessionItemSchema = SubagentWaitManyItemSchema;

export const SubagentWaitManyResultSchema = z.object({
  allCompleted: z.boolean(),
  timedOut: z.boolean(),
  elapsedMs: z.number().nonnegative(),
  total: z.number().int().nonnegative(),
  completedCount: z.number().int().nonnegative(),
  runningCount: z.number().int().nonnegative(),
  errorCount: z.number().int().nonnegative(),
  sessions: z.array(SubagentWaitManyItemSchema),
});
