import { z } from 'zod';
import { ProjectAliasSchema } from './project.js';

export const MAX_ACTIVE_BOARDS_PER_PROJECT = 4;

export const MAX_REVIEW_REJECTION_ROUNDS = 2;

export const REVIEWER_ACTOR_PREFIX_REGEX = /^(?:reviewer|readonly)[-_.][a-zA-Z0-9._-]{1,55}$/;

export const BoardActorRoleSchema = z.enum(['member', 'readonly']);

export type BoardActorRole = z.infer<typeof BoardActorRoleSchema>;

export const BoardWorkflowKeySchema = z.string().trim().min(1).max(128);

export type BoardWorkflowKey = z.infer<typeof BoardWorkflowKeySchema>;

export function isReadOnlyBoardActor(
  actor: string | null | undefined,
  actorRole?: BoardActorRole | undefined,
): boolean {
  if (actorRole === 'readonly') {
    return true;
  }
  return typeof actor === 'string' && REVIEWER_ACTOR_PREFIX_REGEX.test(actor.trim());
}

export const BoardStatusSchema = z.enum(['active', 'archived']);

export const BoardTaskStatusSchema = z.enum([
  'pending',
  'in_progress',
  'review',
  'done',
  'blocked',
  'failed',
]);

export const BoardMessageKindSchema = z.enum([
  'brief',
  'update',
  'handoff',
  'review',
  'blocker',
  'stall',
  'done',
  'system',
]);

export const BoardActorSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/,
    'Actor handle must start with an alphanumeric character and be 1-64 characters long',
  );

export const BoardSummarySchema = z.object({
  id: z.string().min(1),
  projectAlias: ProjectAliasSchema,
  title: z.string().min(1),
  goal: z.string().default(''),
  workflowKey: z.string().min(1).optional(),
  scopePaths: z.array(z.string()).default([]),
  threads: z.array(z.string().min(1)).default([]),
  status: BoardStatusSchema,
  nextSeq: z.number().int().min(1),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const BoardTaskSchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  thread: z.string().default('main'),
  title: z.string().min(1),
  assignee: z.string().nullable(),
  status: BoardTaskStatusSchema,
  exclusivePaths: z.array(z.string()).default([]),
  summary: z.string().default(''),
  reviewRounds: z.number().int().nonnegative().default(0),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const BoardMessageSchema = z.object({
  seq: z.number().int().positive(),
  boardId: z.string().min(1),
  channel: z.string().min(1),
  from: z.string().min(1),
  mentions: z.array(z.string()).default([]),
  kind: BoardMessageKindSchema,
  body: z.string().min(1),
  createdAt: z.string().min(1),
});

export const BoardPathLockSchema = z.object({
  path: z.string().min(1),
  taskId: z.string().min(1),
  taskTitle: z.string().min(1),
  assignee: z.string().nullable(),
  status: BoardTaskStatusSchema,
});

export const BoardStallReportSchema = z.object({
  boardId: z.string().min(1),
  stalled: z.boolean(),
  thresholdSec: z.number().int().positive(),
  staleTasks: z.array(
    z.object({
      taskId: z.string().min(1),
      title: z.string().min(1),
      assignee: z.string().nullable(),
      status: BoardTaskStatusSchema,
      idleSeconds: z.number().nonnegative(),
    }),
  ),
  unansweredMentions: z.array(
    z.object({
      seq: z.number().int().positive(),
      from: z.string().min(1),
      target: z.string().min(1),
      channel: z.string().min(1),
      idleSeconds: z.number().nonnegative(),
    }),
  ),
  allWaiting: z.boolean(),
  checkedAt: z.string().min(1),
});

export const BoardSnapshotSchema = z.object({
  board: BoardSummarySchema,
  tasks: z.array(BoardTaskSchema),
  messages: z.array(BoardMessageSchema),
  locks: z.array(BoardPathLockSchema),
  lastSeq: z.number().int().nonnegative(),
});

export const CreateBoardInputSchema = z.object({
  projectAlias: ProjectAliasSchema,
  title: z.string().trim().min(1).max(160),
  goal: z.string().trim().max(2000).optional(),
  workflowKey: BoardWorkflowKeySchema.optional(),
  scopePaths: z.array(z.string().trim().min(1).max(260)).max(64).optional(),
  threads: z.array(z.string().trim().min(1).max(64)).max(16).optional(),
});

export const UpsertBoardTaskInputSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  thread: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1).max(200),
  assignee: BoardActorSchema.nullable().optional(),
  status: BoardTaskStatusSchema.optional(),
  exclusivePaths: z.array(z.string().trim().min(1).max(260)).max(64).optional(),
  summary: z.string().trim().max(4000).optional(),
  reviewRounds: z.number().int().nonnegative().optional(),
});

export const ClaimBoardTaskInputSchema = z.object({
  actor: BoardActorSchema,
  actorRole: BoardActorRoleSchema.optional(),
});

export const UpdateBoardTaskInputSchema = z.object({
  actor: BoardActorSchema.optional(),
  actorRole: BoardActorRoleSchema.optional(),
  status: BoardTaskStatusSchema.optional(),
  summary: z.string().trim().max(4000).optional(),
  assignee: BoardActorSchema.nullable().optional(),
  exclusivePaths: z.array(z.string().trim().min(1).max(260)).max(64).optional(),
  thread: z.string().trim().min(1).max(64).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  reviewRounds: z.number().int().nonnegative().optional(),
});

export const RecordReviewRejectionInputSchema = z.object({
  reviewer: BoardActorSchema.optional(),
  reason: z.string().trim().max(4000).optional(),
});

export const PostBoardMessageInputSchema = z.object({
  channel: z.string().trim().min(1).max(64).optional(),
  from: BoardActorSchema,
  actorRole: BoardActorRoleSchema.optional(),
  mentions: z.array(BoardActorSchema).max(32).optional(),
  kind: BoardMessageKindSchema.optional(),
  body: z.string().trim().min(1).max(16000),
});

export const ReadBoardMessagesQuerySchema = z.object({
  sinceSeq: z.number().int().nonnegative().optional(),
  channel: z.string().trim().min(1).max(64).optional(),
  mentionsFor: BoardActorSchema.optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
