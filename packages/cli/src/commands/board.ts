import {
  type BoardMessageKind,
  BoardMessageKindSchema,
  type BoardSnapshot,
  type BoardStallReport,
  type BoardStatus,
  BoardStatusSchema,
  type BoardTaskStatus,
  BoardTaskStatusSchema,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import { formatKeyValue, formatTable, printJsonOrText } from '../formatters/output.js';
import { connectDaemon, isJsonOutput, parsePositiveIntOption } from './context.js';

function parseCsvList(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? items : undefined;
}

function parseTaskStatus(raw: string | undefined): BoardTaskStatus | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = BoardTaskStatusSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `--status must be one of pending/in_progress/review/done/blocked/failed, received "${raw}"`,
    );
  }
  return parsed.data;
}

function parseMessageKind(raw: string | undefined): BoardMessageKind | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = BoardMessageKindSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError('INVALID_ARGUMENT', `Invalid message kind: "${raw}"`);
  }
  return parsed.data;
}

function parseBoardStatus(raw: string | undefined): BoardStatus | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = BoardStatusSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `--status must be active or archived, received "${raw}"`,
    );
  }
  return parsed.data;
}

function renderBoardSnapshot(snapshot: BoardSnapshot): string {
  const header = formatKeyValue([
    ['Board ID', snapshot.board.id],
    ['Project', snapshot.board.projectAlias],
    ['Workflow Key', snapshot.board.workflowKey ?? '-'],
    ['Scope Paths', snapshot.board.scopePaths.join(', ') || '-'],
    ['Title', snapshot.board.title],
    ['Goal', snapshot.board.goal || '-'],
    ['Status', snapshot.board.status],
    ['Latest #seq', String(snapshot.lastSeq)],
  ]);

  const taskBlock =
    snapshot.tasks.length === 0
      ? 'No board tasks'
      : formatTable(
          ['Task ID', 'Thread', 'Assignee', 'Status', 'Review Rounds', 'Exclusive Paths', 'Title'],
          snapshot.tasks.map((t) => [
            t.id,
            t.thread,
            t.assignee ?? '-',
            t.status,
            String(t.reviewRounds ?? 0),
            t.exclusivePaths.join(', ') || '-',
            t.title,
          ]),
        );

  const msgBlock =
    snapshot.messages.length === 0
      ? 'No coordination messages'
      : snapshot.messages
          .map(
            (m) =>
              `#${m.seq} [${m.channel}] ${m.from} (${m.kind})${m.mentions.length > 0 ? ` -> @${m.mentions.join(' @')}` : ''}: ${m.body}`,
          )
          .join('\n');

  return `${header}\n\n[Tasks & Path Locks]\n${taskBlock}\n\n[Messages]\n${msgBlock}`;
}

function renderStallReport(report: BoardStallReport): string {
  return formatKeyValue([
    ['Board ID', report.boardId],
    ['Stalled', report.stalled ? 'yes (triage recommended)' : 'no (healthy)'],
    ['Threshold (sec)', String(report.thresholdSec)],
    ['Idle Tasks', String(report.staleTasks.length)],
    ['Unanswered @mentions', String(report.unansweredMentions.length)],
    ['All Waiting', report.allWaiting ? 'yes' : 'no'],
  ]);
}

export function registerBoardCommand(program: Command): void {
  const board = program
    .command('board')
    .description('Manage multi-agent coordination boards and advisory path locks');

  board
    .command('list')
    .description('List coordination boards')
    .option('--project <alias>', 'Filter by project alias')
    .option('--status <status>', 'Filter by status (active/archived)')
    .option('--workflow-key <key>', 'Filter by workflow deduplication key')
    .action(
      async (
        options: { project?: string; status?: string; workflowKey?: string },
        command: Command,
      ) => {
        const asJson = isJsonOutput(command);
        const { client } = await connectDaemon();
        const boards = await client.listBoards({
          projectAlias: options.project?.trim() || undefined,
          status: parseBoardStatus(options.status),
          workflowKey: options.workflowKey?.trim() || undefined,
        });
        printJsonOrText(boards, asJson, () =>
          boards.length === 0
            ? 'No coordination boards found'
            : formatTable(
                ['Board ID', 'Project', 'Workflow Key', 'Status', 'Latest #seq', 'Title'],
                boards.map((b) => [
                  b.id,
                  b.projectAlias,
                  b.workflowKey ?? '-',
                  b.status,
                  String(b.nextSeq - 1),
                  b.title,
                ]),
              ),
        );
      },
    );

  board
    .command('create <projectAlias> <title>')
    .description('Create a new coordination board on a project')
    .option('--goal <text>', 'Overall coordination goal')
    .option('--workflow-key <key>', 'Workflow deduplication key')
    .option(
      '--scope-paths <list>',
      'Comma-separated relative directory scope paths, e.g. packages/shared,packages/daemon',
    )
    .option('--threads <list>', 'Comma-separated thread names, e.g. core,ui,review')
    .action(
      async (
        projectAlias: string,
        title: string,
        options: {
          goal?: string;
          workflowKey?: string;
          scopePaths?: string;
          threads?: string;
        },
        command: Command,
      ) => {
        const asJson = isJsonOutput(command);
        const { client } = await connectDaemon();
        const created = await client.createBoard({
          projectAlias,
          title,
          goal: options.goal,
          workflowKey: options.workflowKey?.trim() || undefined,
          scopePaths: parseCsvList(options.scopePaths),
          threads: parseCsvList(options.threads),
        });
        printJsonOrText(created, asJson, () =>
          formatKeyValue([
            ['Board ID', created.id],
            ['Project', created.projectAlias],
            ['Workflow Key', created.workflowKey ?? '-'],
            ['Scope Paths', created.scopePaths.join(', ') || '-'],
            ['Title', created.title],
            ['Status', created.status],
          ]),
        );
      },
    );

  board
    .command('show <boardId>')
    .description('Inspect board tasks, active path locks, and incremental messages')
    .option('--since <seq>', 'Only show messages with seq > since')
    .option('--channel <name>', 'Filter by channel')
    .option('--mentions <actor>', 'Filter by @mentioned actor')
    .option('--limit <n>', 'Maximum number of messages to return')
    .action(
      async (
        boardId: string,
        options: { since?: string; channel?: string; mentions?: string; limit?: string },
        command: Command,
      ) => {
        const asJson = isJsonOutput(command);
        const sinceSeq =
          options.since !== undefined
            ? parsePositiveIntOption(options.since, '--since', { min: 0 })
            : undefined;
        const limit =
          options.limit !== undefined
            ? parsePositiveIntOption(options.limit, '--limit', { min: 1, max: 200 })
            : undefined;
        const { client } = await connectDaemon();
        const snapshot = await client.getBoardSnapshot(boardId, {
          sinceSeq,
          channel: options.channel?.trim() || undefined,
          mentionsFor: options.mentions?.trim() || undefined,
          limit,
        });
        printJsonOrText(snapshot, asJson, () => renderBoardSnapshot(snapshot));
      },
    );

  board
    .command('status <boardId>')
    .description('Check a coordination board for stalled tasks or unanswered @mentions')
    .option('--threshold <sec>', 'Idle threshold in seconds (default 300)')
    .action(async (boardId: string, options: { threshold?: string }, command: Command) => {
      const asJson = isJsonOutput(command);
      const thresholdSec =
        options.threshold !== undefined
          ? parsePositiveIntOption(options.threshold, '--threshold', { min: 1, max: 86_400 })
          : undefined;
      const { client } = await connectDaemon();
      const report = await client.getBoardStallStatus(boardId, thresholdSec);
      printJsonOrText(report, asJson, () => renderStallReport(report));
    });

  board
    .command('archive <boardId>')
    .description('Archive a coordination board')
    .action(async (boardId: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const archived = await client.archiveBoard(boardId);
      printJsonOrText(archived, asJson, () => `Archived board ${archived.id}`);
    });

  board
    .command('post <boardId> <body>')
    .description('Post a coordination message to a board')
    .option('--from <actor>', 'Sender actor handle', 'coordinator')
    .option('--channel <name>', 'Channel name', 'main')
    .option('--kind <kind>', 'Message kind (brief/update/handoff/review/blocker/stall/done/system)')
    .option('--mentions <list>', 'Comma-separated @mentioned actor handles')
    .action(
      async (
        boardId: string,
        body: string,
        options: { from?: string; channel?: string; kind?: string; mentions?: string },
        command: Command,
      ) => {
        const asJson = isJsonOutput(command);
        const { client } = await connectDaemon();
        const message = await client.postBoardMessage(boardId, {
          from: options.from?.trim() || 'coordinator',
          channel: options.channel?.trim() || 'main',
          kind: parseMessageKind(options.kind),
          mentions: parseCsvList(options.mentions),
          body,
        });
        printJsonOrText(
          message,
          asJson,
          () => `#${message.seq} [${message.channel}] ${message.from}: ${message.body}`,
        );
      },
    );

  const task = board.command('task').description('Manage coordination board tasks and path locks');

  task
    .command('add <boardId> <title>')
    .description('Create or update a coordination board task')
    .option('--id <taskId>', 'Explicit task ID')
    .option('--thread <name>', 'Thread name')
    .option('--assignee <actor>', 'Assignee actor handle')
    .option('--status <status>', 'Task status')
    .option('--paths <list>', 'Comma-separated relative exclusive lock paths')
    .option('--summary <text>', 'Task summary')
    .option('--review-rounds <n>', 'Review rejection count (>= 2 trips circuit breaker to blocked)')
    .action(
      async (
        boardId: string,
        title: string,
        options: {
          id?: string;
          thread?: string;
          assignee?: string;
          status?: string;
          paths?: string;
          summary?: string;
          reviewRounds?: string;
        },
        command: Command,
      ) => {
        const asJson = isJsonOutput(command);
        const reviewRounds =
          options.reviewRounds !== undefined
            ? parsePositiveIntOption(options.reviewRounds, '--review-rounds', { min: 0 })
            : undefined;
        const { client } = await connectDaemon();
        const saved = await client.upsertBoardTask(boardId, {
          id: options.id,
          thread: options.thread,
          title,
          assignee: options.assignee,
          status: parseTaskStatus(options.status),
          exclusivePaths: parseCsvList(options.paths),
          summary: options.summary,
          reviewRounds,
        });
        printJsonOrText(
          saved,
          asJson,
          () => `Task ${saved.id} (${saved.status}) assignee=${saved.assignee ?? '-'}`,
        );
      },
    );

  task
    .command('claim <boardId> <taskId> <actor>')
    .description('Claim an unassigned board task')
    .action(
      async (boardId: string, taskId: string, actor: string, _opts: unknown, command: Command) => {
        const asJson = isJsonOutput(command);
        const { client } = await connectDaemon();
        const updated = await client.claimBoardTask(boardId, taskId, actor);
        printJsonOrText(
          updated,
          asJson,
          () => `${actor} claimed task ${updated.id} (${updated.status})`,
        );
      },
    );

  task
    .command('update <boardId> <taskId>')
    .description('Update board task status, assignee, or exclusive paths')
    .option('--status <status>', 'Task status')
    .option('--assignee <actor>', 'New assignee handle')
    .option('--paths <list>', 'Comma-separated relative exclusive lock paths')
    .option('--summary <text>', 'Progress or completion summary')
    .option('--review-rounds <n>', 'Review rejection count (>= 2 trips circuit breaker to blocked)')
    .action(
      async (
        boardId: string,
        taskId: string,
        options: {
          status?: string;
          assignee?: string;
          paths?: string;
          summary?: string;
          reviewRounds?: string;
        },
        command: Command,
      ) => {
        const asJson = isJsonOutput(command);
        const reviewRounds =
          options.reviewRounds !== undefined
            ? parsePositiveIntOption(options.reviewRounds, '--review-rounds', { min: 0 })
            : undefined;
        const { client } = await connectDaemon();
        const updated = await client.updateBoardTask(boardId, taskId, {
          status: parseTaskStatus(options.status),
          assignee: options.assignee,
          exclusivePaths: parseCsvList(options.paths),
          summary: options.summary,
          reviewRounds,
        });
        printJsonOrText(updated, asJson, () => `Updated task ${updated.id} -> ${updated.status}`);
      },
    );
}
