import {
  type ActivityLogEntry,
  type ActivityLogFilter,
  DaemonWsEventSchema,
  type ToolCallStatus,
  ToolCallStatusSchema,
  type ToolSource,
  ToolSourceSchema,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import WebSocket, { type RawData } from 'ws';
import { formatLogLine, printJsonOrText } from '../formatters/output.js';
import { connectDaemon, isJsonOutput, parsePositiveIntOption } from './context.js';

const DEFAULT_LOG_LIMIT = 50;
const MAX_SEEN_IDS = 2_000;

interface LogsCommandOptions {
  readonly follow?: boolean | undefined;
  readonly project?: string | undefined;
  readonly tool?: string | undefined;
  readonly status?: string | undefined;
  readonly source?: string | undefined;
  readonly search?: string | undefined;
  readonly limit?: string | undefined;
  readonly clear?: boolean | undefined;
}

function parseLogStatus(raw: string): ToolCallStatus {
  const parsed = ToolCallStatusSchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `无效的状态筛选值: ${raw}（可选：success | denied | out_of_bounds | error）`,
    );
  }
  return parsed.data;
}

function parseLogSource(raw: string): ToolSource {
  const parsed = ToolSourceSchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `无效的来源筛选值: ${raw}（可选：remote-coding-mcp | local-control-mcp | cli | subagent）`,
    );
  }
  return parsed.data;
}

function buildLogFilter(options: LogsCommandOptions): ActivityLogFilter {
  const filter: ActivityLogFilter = {};

  if (options.project !== undefined && options.project.trim().length > 0) {
    filter.projectAlias = options.project.trim();
  }
  if (options.tool !== undefined && options.tool.trim().length > 0) {
    filter.toolName = options.tool.trim();
  }
  if (options.status !== undefined) {
    filter.status = parseLogStatus(options.status);
  }
  if (options.source !== undefined) {
    filter.source = parseLogSource(options.source);
  }
  if (options.search !== undefined && options.search.trim().length > 0) {
    filter.search = options.search.trim();
  }
  if (options.limit !== undefined) {
    filter.limit = parsePositiveIntOption(options.limit, '--limit', { min: 1, max: 1_000 });
  } else {
    filter.limit = DEFAULT_LOG_LIMIT;
  }

  return filter;
}

function matchesLogFilter(entry: ActivityLogEntry, filter: ActivityLogFilter): boolean {
  if (filter.projectAlias !== undefined && entry.projectAlias !== filter.projectAlias) {
    return false;
  }
  if (filter.toolName !== undefined && entry.toolName !== filter.toolName) {
    return false;
  }
  if (filter.status !== undefined && entry.status !== filter.status) {
    return false;
  }
  if (filter.source !== undefined && entry.source !== filter.source) {
    return false;
  }
  if (filter.search !== undefined) {
    const keyword = filter.search.toLowerCase();
    const haystack = [
      entry.toolName,
      entry.targetSummary,
      entry.resultSummary,
      entry.projectAlias ?? '',
      entry.argsJson,
    ]
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(keyword)) {
      return false;
    }
  }
  return true;
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  return Buffer.from(data).toString('utf8');
}

function writeEntryLine(entry: ActivityLogEntry, asJson: boolean): void {
  const line = asJson ? JSON.stringify(entry) : formatLogLine(entry);
  process.stdout.write(`${line}\n`);
}

async function streamLiveLogs(params: {
  readonly wsUrl: string;
  readonly token: string;
  readonly filter: ActivityLogFilter;
  readonly asJson: boolean;
  readonly initialEntries: readonly ActivityLogEntry[];
}): Promise<void> {
  const seenIds = new Set<string>();
  for (const entry of params.initialEntries) {
    seenIds.add(entry.id);
    writeEntryLine(entry, params.asJson);
  }

  const targetUrl = `${params.wsUrl}?token=${encodeURIComponent(params.token)}`;
  const ws = new WebSocket(targetUrl, {
    headers: { 'X-Wmc-Token': params.token },
  });

  await new Promise<void>((resolveStream, rejectStream) => {
    let opened = false;
    let settled = false;

    const finish = (err?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      if (err !== undefined) {
        rejectStream(err);
      } else {
        resolveStream();
      }
    };

    const onSignal = (): void => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, 'cli_interrupted');
      }
      finish();
    };

    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    ws.on('open', () => {
      opened = true;
    });

    ws.on('message', (raw: RawData) => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawDataToString(raw));
      } catch {
        return;
      }

      const event = DaemonWsEventSchema.safeParse(parsedJson);
      if (!event.success || event.data.type !== 'activity_log') {
        return;
      }

      const entry = event.data.data;
      if (seenIds.has(entry.id) || !matchesLogFilter(entry, params.filter)) {
        return;
      }

      if (seenIds.size >= MAX_SEEN_IDS) {
        seenIds.clear();
      }
      seenIds.add(entry.id);
      writeEntryLine(entry, params.asJson);
    });

    ws.on('close', () => {
      finish();
    });

    ws.on('error', (error: Error) => {
      if (!opened) {
        finish(
          new WmcError('INTERNAL_ERROR', `实时日志流连接失败: ${error.message}`, { cause: error }),
        );
        return;
      }
      finish();
    });
  });
}

export function registerLogsCommand(program: Command): void {
  program
    .command('logs')
    .description('查询历史调用耗时日志或实时跟踪日志流')
    .option('-f, --follow', '通过 WebSocket 实时滚动输出新增调用日志')
    .option('--project <alias>', '按项目别名筛选')
    .option('--tool <name>', '按工具名筛选')
    .option('--status <status>', '按执行状态筛选（success | denied | out_of_bounds | error）')
    .option('--source <source>', '按调用来源筛选')
    .option('--search <keyword>', '按关键词模糊搜索')
    .option('--limit <n>', '返回条数上限（默认 50，最大 1000）')
    .option('--clear', '清空全部历史调用日志')
    .action(async (options: LogsCommandOptions, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client, connection } = await connectDaemon();

      if (options.clear === true) {
        const result = await client.clearLogs();
        printJsonOrText(result, asJson, () => `已清空 ${result.deleted} 条调用日志`);
        return;
      }

      const filter = buildLogFilter(options);
      const queryResult = await client.queryLogs(filter);
      // 仓储按时间倒序返回，终端输出翻转为正序，便于顺读与衔接实时追加
      const chronological = [...queryResult.items].reverse();

      if (options.follow === true) {
        await streamLiveLogs({
          wsUrl: connection.wsUrl,
          token: connection.token,
          filter,
          asJson,
          initialEntries: chronological,
        });
        return;
      }

      printJsonOrText(queryResult, asJson, () => {
        if (chronological.length === 0) {
          return '暂无匹配调用日志';
        }
        return chronological.map((entry) => formatLogLine(entry)).join('\n');
      });
    });
}
