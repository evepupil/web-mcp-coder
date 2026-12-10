import { z } from 'zod';
import { ActivityLogEntrySchema } from './log.js';
import { ProjectConfigSchema } from './project.js';
import { SubagentSessionSchema } from './subagent.js';
import { TunnelRuntimeStatusSchema } from './tunnel.js';

export const DaemonRuntimeInfoSchema = z.object({
  pid: z.number().int().positive(),
  internalPort: z.number().int().min(1).max(65535),
  publicPort: z.number().int().min(1).max(65535),
  startedAt: z.string().min(1),
  version: z.string().min(1),
});

export const DaemonWsEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('activity_log'),
    timestamp: z.string().min(1),
    data: ActivityLogEntrySchema,
  }),
  z.object({
    type: z.literal('tunnel_status'),
    timestamp: z.string().min(1),
    data: TunnelRuntimeStatusSchema,
  }),
  z.object({
    type: z.literal('projects_updated'),
    timestamp: z.string().min(1),
    data: z.object({
      projects: z.array(ProjectConfigSchema),
    }),
  }),
  z.object({
    type: z.literal('sessions_updated'),
    timestamp: z.string().min(1),
    data: z.object({
      sessions: z.array(SubagentSessionSchema),
    }),
  }),
  z.object({
    type: z.literal('plugin_updated'),
    timestamp: z.string().min(1),
    data: z.object({
      pluginId: z.string().min(1),
    }),
  }),
  z.object({
    type: z.literal('board_updated'),
    timestamp: z.string().min(1),
    data: z.object({
      boardId: z.string().min(1),
      projectAlias: z.string().min(1),
      reason: z.enum(['board', 'task', 'message', 'stall']),
      lastSeq: z.number().int().nonnegative(),
    }),
  }),
  z.object({
    type: z.literal('heartbeat'),
    timestamp: z.string().min(1),
  }),
]);
