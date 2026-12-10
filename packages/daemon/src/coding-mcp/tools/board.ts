import {
  BoardActorRoleSchema,
  BoardActorSchema,
  type BoardMessage,
  BoardMessageKindSchema,
  BoardTaskStatusSchema,
  ProjectAliasSchema,
} from '@wmc/shared';
import { z } from 'zod';
import { assertWritableBoardActor, parseToolArgs, readOptionalStringArg } from '../helpers/args.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../types.js';

export const DEFAULT_BOARD_MESSAGE_LIMIT = 30;
export const DEFAULT_COMPACT_BODY_CHARS = 600;
export const DEFAULT_REMOTE_BOARD_BODY_CHARS = 3_000;

export interface CompactedBoardMessage extends BoardMessage {
  readonly bodyTruncated?: boolean;
  readonly originalBodyChars?: number;
}

function sliceSafeCodePoints(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const sliced = text.slice(0, maxChars);
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    return sliced.slice(0, -1);
  }
  return sliced;
}

/**
 * Truncates oversized board message bodies when `compact` mode is active (default `true`).
 * Pass `compact: false` to retrieve full message bodies.
 */
export function compactBoardMessages(
  messages: readonly BoardMessage[],
  options?: { readonly compact?: boolean | undefined; readonly maxBodyChars?: number | undefined },
): readonly CompactedBoardMessage[] {
  if (options?.compact === false) {
    return messages;
  }
  const maxBodyChars = options?.maxBodyChars ?? DEFAULT_COMPACT_BODY_CHARS;
  return messages.map((msg) => {
    if (msg.body.length <= maxBodyChars) {
      return msg;
    }
    const clipped = sliceSafeCodePoints(msg.body, maxBodyChars);
    return {
      ...msg,
      body: `${clipped}…[truncated, original ${msg.body.length} chars]`,
      bodyTruncated: true,
      originalBodyChars: msg.body.length,
    };
  });
}

const OPTIONAL_BOARD_ID_FIELD = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .optional()
  .describe('Optional target board ID (required when a project has multiple active boards)');

const BOARD_GET_ACTIVE_SHAPE = {
  project: ProjectAliasSchema.describe('Project alias'),
  boardId: OPTIONAL_BOARD_ID_FIELD,
  sinceSeq: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Only fetch incremental messages with seq > sinceSeq'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Maximum number of messages to return (default 30)'),
  compact: z
    .boolean()
    .optional()
    .describe('Whether to truncate oversized message bodies (default true)'),
  maxBodyChars: z
    .number()
    .int()
    .min(100)
    .max(16_000)
    .optional()
    .describe('Maximum characters per message body in compact mode (default 3000)'),
};

const BOARD_READ_MESSAGES_SHAPE = {
  project: ProjectAliasSchema.describe('Project alias'),
  boardId: OPTIONAL_BOARD_ID_FIELD,
  sinceSeq: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe('Only fetch messages with seq > sinceSeq'),
  channel: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Filter by channel name, e.g. main'),
  mentionsFor: BoardActorSchema.optional().describe('Filter messages mentioning this actor handle'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Maximum number of messages to return (default 30)'),
  compact: z
    .boolean()
    .optional()
    .describe('Whether to truncate oversized message bodies (default true)'),
  maxBodyChars: z
    .number()
    .int()
    .min(100)
    .max(16_000)
    .optional()
    .describe('Maximum characters per message body in compact mode (default 3000)'),
};

const BOARD_POST_MESSAGE_SHAPE = {
  project: ProjectAliasSchema.describe('Project alias'),
  boardId: OPTIONAL_BOARD_ID_FIELD,
  from: BoardActorSchema.describe('Sender actor handle, e.g. worker-alpha or reviewer-core'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role: member (default) or readonly (restricted to review/blocker notes)',
  ),
  channel: z.string().trim().min(1).max(64).optional().describe('Target channel, default main'),
  mentions: z
    .array(BoardActorSchema)
    .max(32)
    .optional()
    .describe('Explicit @mentioned actor handles'),
  kind: BoardMessageKindSchema.exclude(['system'])
    .optional()
    .describe('Message kind: brief / update / handoff / review / blocker / stall / done'),
  body: z.string().trim().min(1).max(16000).describe('Message body (supports @actor mentions)'),
};

const BOARD_CLAIM_TASK_SHAPE = {
  project: ProjectAliasSchema.describe('Project alias'),
  boardId: OPTIONAL_BOARD_ID_FIELD,
  taskId: z.string().trim().min(1).max(64).describe('Task ID to claim'),
  actor: BoardActorSchema.describe('Claiming actor handle'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role (readonly actors cannot claim tasks)',
  ),
};

const BOARD_UPDATE_TASK_SHAPE = {
  project: ProjectAliasSchema.describe('Project alias'),
  boardId: OPTIONAL_BOARD_ID_FIELD,
  taskId: z.string().trim().min(1).max(64).describe('Task ID to update'),
  actor: BoardActorSchema.describe('Actor handle (must match current task assignee)'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role (readonly actors cannot mutate tasks)',
  ),
  status: BoardTaskStatusSchema.describe(
    'Target task status: pending / in_progress / review / done / blocked / failed',
  ),
  summary: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe('Progress note, changed file list, or blocker summary'),
};

/**
 * Remote Coding MCP (port 17881) scoped coordination board tools:
 * Exposes project-scoped board reads, incremental `#seq` feeds, and task claim/status updates
 * without leaking host absolute paths or allowing lock tampering.
 */
export function createCodingBoardTools(): CodingMcpToolDescriptor[] {
  return [
    {
      name: 'board_get_active',
      description:
        'Read the active coordination board snapshot (goal, tasks, exclusive path locks, and incremental messages) for a project',
      inputSchema: BOARD_GET_ACTIVE_SHAPE,
      async execute(rawArgs, ctx) {
        const rawProject = readOptionalStringArg(rawArgs, 'project');
        return ctx.auditor.execute(
          {
            source: resolveToolSource(ctx),
            projectAlias: rawProject,
            toolName: 'board_get_active',
            targetSummary: rawProject ?? 'board',
            args: rawArgs,
          },
          async () => {
            if (ctx.boardService === undefined) {
              throw new Error('Coordination board service is not mounted');
            }
            const args = parseToolArgs(BOARD_GET_ACTIVE_SHAPE, rawArgs);
            const result = ctx.boardService.getActiveBoardForRemote(
              args.project,
              {
                sinceSeq: args.sinceSeq,
                limit: args.limit ?? DEFAULT_BOARD_MESSAGE_LIMIT,
              },
              args.boardId,
            );
            const compacted =
              result.snapshot !== null
                ? {
                    ...result,
                    snapshot: {
                      ...result.snapshot,
                      messages: compactBoardMessages(result.snapshot.messages, {
                        compact: args.compact,
                        maxBodyChars: args.maxBodyChars ?? DEFAULT_REMOTE_BOARD_BODY_CHARS,
                      }),
                    },
                  }
                : result;
            return {
              value: compacted,
              resultSummary: result.active
                ? `Read board ${result.snapshot?.board.id ?? ''} (${result.snapshot?.tasks.length ?? 0} tasks)`
                : `No active board for project ${args.project}`,
            };
          },
        );
      },
    },
    {
      name: 'board_read_messages',
      description:
        'Incrementally read monotonic #seq messages from the active project board (with optional channel and @mention filters)',
      inputSchema: BOARD_READ_MESSAGES_SHAPE,
      async execute(rawArgs, ctx) {
        const rawProject = readOptionalStringArg(rawArgs, 'project');
        return ctx.auditor.execute(
          {
            source: resolveToolSource(ctx),
            projectAlias: rawProject,
            toolName: 'board_read_messages',
            targetSummary: rawProject ?? 'board_messages',
            args: rawArgs,
          },
          async () => {
            if (ctx.boardService === undefined) {
              throw new Error('Coordination board service is not mounted');
            }
            const args = parseToolArgs(BOARD_READ_MESSAGES_SHAPE, rawArgs);
            const result = ctx.boardService.readMessagesForRemote(
              args.project,
              {
                sinceSeq: args.sinceSeq,
                channel: args.channel,
                mentionsFor: args.mentionsFor,
                limit: args.limit ?? DEFAULT_BOARD_MESSAGE_LIMIT,
              },
              args.boardId,
            );
            const compacted = {
              ...result,
              messages: compactBoardMessages(result.messages, {
                compact: args.compact,
                maxBodyChars: args.maxBodyChars ?? DEFAULT_REMOTE_BOARD_BODY_CHARS,
              }),
            };
            return {
              value: compacted,
              resultSummary: `Read ${result.messages.length} board messages (lastSeq=#${result.lastSeq})`,
            };
          },
        );
      },
    },
    {
      name: 'board_post_message',
      description:
        'Post a coordination message to the active project board (atomically assigns monotonic #seq and extracts @mentions)',
      inputSchema: BOARD_POST_MESSAGE_SHAPE,
      async execute(rawArgs, ctx) {
        const rawProject = readOptionalStringArg(rawArgs, 'project');
        return ctx.auditor.execute(
          {
            source: resolveToolSource(ctx),
            projectAlias: rawProject,
            toolName: 'board_post_message',
            targetSummary: readOptionalStringArg(rawArgs, 'from') ?? 'board_post',
            args: rawArgs,
          },
          async () => {
            if (ctx.boardService === undefined) {
              throw new Error('Coordination board service is not mounted');
            }
            const args = parseToolArgs(BOARD_POST_MESSAGE_SHAPE, rawArgs);
            const message = ctx.boardService.postMessageForRemote(
              args.project,
              {
                from: args.from,
                actorRole: args.actorRole,
                channel: args.channel,
                mentions: args.mentions,
                kind: args.kind,
                body: args.body,
              },
              args.boardId,
            );
            return {
              value: message,
              resultSummary: `Posted board message #${message.seq} (${message.kind})`,
            };
          },
        );
      },
    },
    {
      name: 'board_claim_task',
      description:
        'Claim an unassigned pending task on the active project board and activate its exclusive path locks',
      inputSchema: BOARD_CLAIM_TASK_SHAPE,
      async execute(rawArgs, ctx) {
        const rawProject = readOptionalStringArg(rawArgs, 'project');
        return ctx.auditor.execute(
          {
            source: resolveToolSource(ctx),
            projectAlias: rawProject,
            toolName: 'board_claim_task',
            targetSummary: readOptionalStringArg(rawArgs, 'taskId') ?? 'claim_task',
            args: rawArgs,
          },
          async () => {
            if (ctx.boardService === undefined) {
              throw new Error('Coordination board service is not mounted');
            }
            const args = parseToolArgs(BOARD_CLAIM_TASK_SHAPE, rawArgs);
            assertWritableBoardActor(args.actor, args.actorRole);
            const task = ctx.boardService.claimTaskForRemote(
              args.project,
              args.taskId,
              args.actor,
              args.boardId,
              args.actorRole,
            );
            return {
              value: task,
              resultSummary: `${args.actor} claimed task ${task.id} (${task.status})`,
            };
          },
        );
      },
    },
    {
      name: 'board_update_task',
      description:
        'Update execution status and summary of a board task assigned to the calling actor (without altering path locks)',
      inputSchema: BOARD_UPDATE_TASK_SHAPE,
      async execute(rawArgs, ctx) {
        const rawProject = readOptionalStringArg(rawArgs, 'project');
        return ctx.auditor.execute(
          {
            source: resolveToolSource(ctx),
            projectAlias: rawProject,
            toolName: 'board_update_task',
            targetSummary: readOptionalStringArg(rawArgs, 'taskId') ?? 'update_task',
            args: rawArgs,
          },
          async () => {
            if (ctx.boardService === undefined) {
              throw new Error('Coordination board service is not mounted');
            }
            const args = parseToolArgs(BOARD_UPDATE_TASK_SHAPE, rawArgs);
            assertWritableBoardActor(args.actor, args.actorRole);
            const task = ctx.boardService.updateTaskForRemote(
              args.project,
              args.taskId,
              args.actor,
              args.status,
              args.summary,
              args.boardId,
              args.actorRole,
            );
            return {
              value: task,
              resultSummary: `Updated task ${task.id} -> ${task.status}`,
            };
          },
        );
      },
    },
  ];
}
