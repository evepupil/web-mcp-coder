import { z } from 'zod';
import {
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  DEFAULT_SUBAGENT_TASK_TIMEOUT_MS,
} from '../constants/index.js';
import { ToolCallStatusSchema } from './log.js';
import { ProjectAliasSchema } from './project.js';

export const SubagentWindowModeSchema = z.enum(['headless', 'headed']);

export const SubagentSessionStatusSchema = z.enum(['idle', 'running', 'closed', 'error']);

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
  conversationUrl: z.string().nullable(),
  title: z.string(),
  status: SubagentSessionStatusSchema,
  turnCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  lastActiveAt: z.string().min(1),
  lastError: z.string().nullable(),
});

export const SubagentConfigSchema = z.object({
  defaultProvider: z.string().min(1).default('gemini-web'),
  windowMode: SubagentWindowModeSchema.default('headless'),
  autoConfirmToolDialog: z.boolean().default(true),
  idleTimeoutMs: z.number().int().min(30_000).default(DEFAULT_SESSION_IDLE_TIMEOUT_MS),
  taskTimeoutMs: z.number().int().min(10_000).default(DEFAULT_SUBAGENT_TASK_TIMEOUT_MS),
  browserExecutablePath: z.string().default(''),
});

export const DEFAULT_SUBAGENT_CONFIG: Readonly<z.infer<typeof SubagentConfigSchema>> = {
  defaultProvider: 'gemini-web',
  windowMode: 'headless',
  autoConfirmToolDialog: true,
  idleTimeoutMs: DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  taskTimeoutMs: DEFAULT_SUBAGENT_TASK_TIMEOUT_MS,
  browserExecutablePath: '',
};

export const SubagentRunInputSchema = z.object({
  project: ProjectAliasSchema,
  prompt: z.string().min(1),
  provider: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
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
  reply: z.string(),
  conversationUrl: z.string().nullable(),
  durationMs: z.number().nonnegative(),
  toolChanges: z.array(SubagentToolChangeSchema),
});
