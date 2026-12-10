import { readFile } from 'node:fs/promises';
import {
  type SubagentExecutionMode,
  SubagentExecutionModeSchema,
  type SubagentModelPreference,
  SubagentModelPreferenceSchema,
  type SubagentPollResult,
  SubagentPollResultSchema,
  type SubagentWindowMode,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import { printJsonOrText } from '../formatters/output.js';
import {
  renderGenericActionResult,
  renderSubagentAttachResult,
  renderSubagentInspectResult,
  renderSubagentPollResult,
  renderSubagentRunResult,
  renderSubagentSessions,
  renderSubagentStatus,
} from '../formatters/subagent.js';
import {
  connectDaemon,
  isJsonOutput,
  parsePositiveIntOption,
  readExplicitBooleanOption,
} from './context.js';

const SUBAGENT_PLUGIN_ID = 'webmcp-subagent';
const DEFAULT_PROVIDER = 'gemini-web';
const DEFAULT_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_WAIT_TIMEOUT_SECONDS = 600;
export const DEFAULT_WAIT_INTERVAL_MS = 2_000;
export const DEFAULT_WAIT_COMPACT_MAX_CHARS = 1_200;
const CLI_ROLLOVER_TURN_THRESHOLD = 30;
const CLI_ROLLOVER_CHARS_THRESHOLD = 300_000;

export interface SubagentWaitSummaryItem {
  readonly sessionId: string;
  readonly provider: string;
  readonly project: string;
  readonly mode: SubagentExecutionMode;
  readonly model: SubagentModelPreference;
  readonly status: SubagentPollResult['status'];
  readonly turnCount: number;
  readonly durationMs: number | null;
  readonly conversationUrl: string | null;
  readonly progressText: string | null;
  readonly reply: string | null;
  readonly replyTruncated: boolean;
  readonly replyChars: number;
  readonly toolChangeCount: number;
  readonly lastError: string | null;
  readonly rolloverRecommended: boolean;
}

export interface SubagentWaitSummaryResult {
  readonly allCompleted: boolean;
  readonly timedOut: boolean;
  readonly elapsedMs: number;
  readonly total: number;
  readonly completedCount: number;
  readonly runningCount: number;
  readonly errorCount: number;
  readonly sessions: readonly SubagentWaitSummaryItem[];
}

interface SubagentWaitCommandOptions {
  readonly timeout?: string | undefined;
  readonly intervalMs?: string | undefined;
  readonly compact?: boolean | string | undefined;
}

interface SubagentStatusOptions {
  readonly verify?: boolean | undefined;
}

interface SubagentLoginOptions {
  readonly provider?: string | undefined;
}

interface SubagentRunOptions {
  readonly project: string;
  readonly prompt?: string | undefined;
  readonly promptFile?: string | undefined;
  readonly provider?: string | undefined;
  readonly session?: string | undefined;
  readonly mode?: string | undefined;
  readonly model?: string | undefined;
  readonly pure?: boolean | undefined;
  readonly async?: boolean | undefined;
  readonly sync?: boolean | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentPollOptions {
  readonly wait?: boolean | undefined;
  readonly live?: boolean | undefined;
  readonly interval?: string | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentAttachOptions {
  readonly project: string;
  readonly provider?: string | undefined;
  readonly mode?: string | undefined;
  readonly model?: string | undefined;
  readonly pure?: boolean | undefined;
  readonly title?: string | undefined;
  readonly sync?: boolean | undefined;
  readonly maxMessages?: string | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentInspectOptions {
  readonly provider?: string | undefined;
  readonly maxMessages?: string | undefined;
  readonly autoConfirm?: boolean | undefined;
  readonly headed?: boolean | undefined;
  readonly headless?: boolean | undefined;
}

interface SubagentSessionsOptions {
  readonly project?: string | undefined;
  readonly provider?: string | undefined;
  readonly status?: string | undefined;
}

function parseExecutionMode(raw: string | undefined): SubagentExecutionMode | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = SubagentExecutionModeSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError('INVALID_ARGUMENT', `--mode 仅支持 chat 或 task，收到 "${raw}"`);
  }
  return parsed.data;
}

function parseModelPreference(raw: string | undefined): SubagentModelPreference | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = SubagentModelPreferenceSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `--model 仅支持 default / auto / hydrogen / neon / carbon，收到 "${raw}"`,
    );
  }
  return parsed.data;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseCompactOption(raw: boolean | string | undefined): boolean {
  if (raw === undefined || raw === true) {
    return true;
  }
  if (raw === false) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'no') {
    return false;
  }
  return true;
}

export function truncateCliWaitReply(
  reply: string | null,
  compact: boolean,
  maxChars = DEFAULT_WAIT_COMPACT_MAX_CHARS,
): {
  readonly reply: string | null;
  readonly replyTruncated: boolean;
  readonly replyChars: number;
} {
  if (reply === null) {
    return { reply: null, replyTruncated: false, replyChars: 0 };
  }
  const replyChars = reply.length;
  if (!compact || maxChars <= 0 || replyChars <= maxChars) {
    return { reply, replyTruncated: false, replyChars };
  }
  return {
    reply: `${reply.slice(0, Math.max(1, maxChars - 1))}…`,
    replyTruncated: true,
    replyChars,
  };
}

export interface WaitForSubagentSessionsParams {
  readonly sessionIds: readonly string[];
  readonly timeoutSeconds?: number | undefined;
  readonly intervalMs?: number | undefined;
  readonly compact?: boolean | undefined;
  readonly maxReplyChars?: number | undefined;
  readonly pollSession: (sessionId: string) => Promise<SubagentPollResult>;
  readonly sleepFn?: ((ms: number) => Promise<void>) | undefined;
}

export async function waitForSubagentSessions(
  params: WaitForSubagentSessionsParams,
): Promise<SubagentWaitSummaryResult> {
  const uniqueIds = Array.from(
    new Set(params.sessionIds.map((id) => id.trim()).filter((id) => id.length > 0)),
  );
  if (uniqueIds.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', '必须提供至少一个非空 sessionId');
  }

  const timeoutMs = Math.max(
    1_000,
    Math.min(params.timeoutSeconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS, 3_600) * 1_000,
  );
  const intervalMs = Math.max(10, params.intervalMs ?? DEFAULT_WAIT_INTERVAL_MS);
  const compact = params.compact ?? true;
  const maxReplyChars = params.maxReplyChars ?? DEFAULT_WAIT_COMPACT_MAX_CHARS;
  const sleepFn = params.sleepFn ?? sleep;

  const startPerf = performance.now();
  const deadlinePerf = startPerf + timeoutMs;
  const snapshots = new Map<string, SubagentPollResult>();

  while (true) {
    const pendingIds = uniqueIds.filter((id) => {
      const existing = snapshots.get(id);
      return existing === undefined || existing.status === 'running';
    });
    if (pendingIds.length === 0) {
      break;
    }

    const fetched = await Promise.all(
      pendingIds.map(async (id) => ({ id, result: await params.pollSession(id) })),
    );
    for (const item of fetched) {
      snapshots.set(item.id, item.result);
    }

    const hasRunning = uniqueIds.some((id) => snapshots.get(id)?.status === 'running');
    if (!hasRunning) {
      break;
    }

    const remainingMs = deadlinePerf - performance.now();
    if (remainingMs <= 0) {
      break;
    }
    await sleepFn(Math.min(intervalMs, Math.ceil(remainingMs)));
  }

  const items: SubagentWaitSummaryItem[] = uniqueIds.map((id) => {
    const snap = snapshots.get(id);
    if (snap === undefined) {
      throw new WmcError('INTERNAL_ERROR', `未能获取会话 "${id}" 的轮询状态`);
    }
    const truncated = truncateCliWaitReply(snap.reply, compact, maxReplyChars);
    return {
      sessionId: snap.sessionId,
      provider: snap.provider,
      project: snap.project,
      mode: snap.mode,
      model: snap.model,
      status: snap.status,
      turnCount: snap.turnCount,
      durationMs: snap.durationMs,
      conversationUrl: snap.conversationUrl,
      progressText: snap.progressText,
      reply: truncated.reply,
      replyTruncated: truncated.replyTruncated,
      replyChars: truncated.replyChars,
      toolChangeCount: snap.toolChanges.length,
      lastError: snap.lastError,
      rolloverRecommended:
        snap.turnCount >= CLI_ROLLOVER_TURN_THRESHOLD ||
        truncated.replyChars >= CLI_ROLLOVER_CHARS_THRESHOLD,
    };
  });

  let completedCount = 0;
  let runningCount = 0;
  let errorCount = 0;
  for (const item of items) {
    if (item.status === 'running') {
      runningCount += 1;
    } else {
      completedCount += 1;
    }
    if (item.status === 'error') {
      errorCount += 1;
    }
  }

  const allCompleted = runningCount === 0;
  return {
    allCompleted,
    timedOut: !allCompleted,
    elapsedMs: Math.max(0, Math.round(performance.now() - startPerf)),
    total: items.length,
    completedCount,
    runningCount,
    errorCount,
    sessions: items,
  };
}

export function registerSubagentCommand(program: Command): void {
  const subagent = program.command('subagent').description('控制 webmcp-subagent 网页版 AI 子代理');

  subagent
    .command('status')
    .description('查看子代理 Provider 登录态与运行配置')
    .option('--verify', '拉起受控浏览器实时验证网页登录状态')
    .action(async (options: SubagentStatusOptions, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const payload = options.verify === true ? { verify: true } : {};
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'provider_status',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentStatus(result));
    });

  subagent
    .command('login')
    .description('拉起原生有头浏览器完成网页端账号登录初始化')
    .option('-p, --provider <id>', '目标网页 Provider（默认 gemini-web）', DEFAULT_PROVIDER)
    .action(async (options: SubagentLoginOptions, command: Command) => {
      const provider = options.provider?.trim() || DEFAULT_PROVIDER;
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'login', {
        provider,
      });

      printJsonOrText(result, asJson, () => renderGenericActionResult(result));
    });

  subagent
    .command('run')
    .description('向网页子代理派发编程任务或复用既有会话继续追问')
    .requiredOption('--project <alias>', '目标受管项目别名')
    .option('--prompt <text>', '任务指令内容')
    .option('--prompt-file <path>', '从 UTF-8 文件读取多行任务指令（避免命令行换行截断）')
    .option('-p, --provider <id>', '目标网页 Provider（默认 gemini-web）', DEFAULT_PROVIDER)
    .option('-s, --session <id>', '复用已有子代理会话 ID')
    .option('-m, --mode <mode>', '执行模式（chat 对话 / task 云端沙箱任务）')
    .option('--model <model>', '网页模型档位（default / auto / hydrogen / neon / carbon）')
    .option('--pure', '纯净模式：原样发送任务正文，不注入远程编程 MCP 与项目约束指令头')
    .option('--no-pure', '关闭纯净模式，恢复注入远程编程 MCP 约束指令头')
    .option('--async', '提交后立即返回 sessionId，配合 wmc subagent poll 查询结果')
    .option('--sync', '强制同步等待任务执行完成后返回')
    .option('--headed', '本次任务以有头浏览器窗口运行')
    .option('--headless', '本次任务以无头静默模式运行')
    .action(async (options: SubagentRunOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }
      if (options.async === true && options.sync === true) {
        throw new WmcError('INVALID_ARGUMENT', '--async 与 --sync 不能同时指定');
      }
      if (options.prompt !== undefined && options.promptFile !== undefined) {
        throw new WmcError('INVALID_ARGUMENT', '--prompt 与 --prompt-file 不能同时指定');
      }

      let resolvedPrompt = options.prompt ?? '';
      if (options.promptFile !== undefined) {
        try {
          resolvedPrompt = await readFile(options.promptFile, 'utf8');
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new WmcError(
            'FILE_NOT_FOUND',
            `无法读取 --prompt-file "${options.promptFile}": ${msg}`,
          );
        }
      }
      if (resolvedPrompt.trim().length === 0) {
        throw new WmcError('INVALID_ARGUMENT', '必须提供非空 --prompt 或 --prompt-file');
      }

      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const mode = parseExecutionMode(options.mode);
      const model = parseModelPreference(options.model);

      const payload: Record<string, unknown> = {
        project: options.project.trim(),
        prompt: resolvedPrompt,
        provider: options.provider?.trim() || DEFAULT_PROVIDER,
      };
      if (options.session !== undefined && options.session.trim().length > 0) {
        payload.sessionId = options.session.trim();
      }
      if (mode !== undefined) {
        payload.mode = mode;
      }
      if (model !== undefined) {
        payload.model = model;
      }
      const explicitPure = readExplicitBooleanOption(command, 'pure');
      if (explicitPure !== undefined) {
        payload.pure = explicitPure;
      }
      if (options.async === true) {
        payload.async = true;
      } else if (options.sync === true) {
        payload.async = false;
      }
      if (windowMode !== undefined) {
        payload.windowMode = windowMode;
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'run', payload);

      printJsonOrText(result, asJson, () => renderSubagentRunResult(result));
    });

  subagent
    .command('attach <conversation>')
    .description('接管网页端已有对话（编号或链接）并登记进本地会话列表')
    .requiredOption('--project <alias>', '绑定到的目标受管项目别名')
    .option('-p, --provider <id>', '目标网页 Provider（默认 gemini-web）', DEFAULT_PROVIDER)
    .option('-m, --mode <mode>', '执行模式（chat 对话 / task 云端沙箱任务）')
    .option('--model <model>', '网页模型档位（default / auto / hydrogen / neon / carbon）')
    .option('--pure', '纯净模式：标记后续续聊也不注入远程编程 MCP 与项目包装指令头')
    .option('--title <title>', '自定义会话标题（留空时自动从网页提取）')
    .option('--no-sync', '仅登记到本地列表，不立即打开网页同步历史')
    .option('--max-messages <n>', '同步返回的历史问答条数上限（1-100，默认 20）')
    .option('--headed', '本次同步以有头浏览器窗口运行')
    .option('--headless', '本次同步以无头静默模式运行')
    .action(async (conversation: string, options: SubagentAttachOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const mode = parseExecutionMode(options.mode);
      const model = parseModelPreference(options.model);
      const maxMessages =
        options.maxMessages !== undefined
          ? parsePositiveIntOption(options.maxMessages, '--max-messages', { min: 1, max: 100 })
          : undefined;
      const explicitSync = readExplicitBooleanOption(command, 'sync');

      const payload: Record<string, unknown> = {
        project: options.project.trim(),
        conversation: conversation.trim(),
        provider: options.provider?.trim() || DEFAULT_PROVIDER,
      };
      if (mode !== undefined) {
        payload.mode = mode;
      }
      if (model !== undefined) {
        payload.model = model;
      }
      if (options.pure === true) {
        payload.pure = true;
      }
      if (options.title !== undefined && options.title.trim().length > 0) {
        payload.title = options.title.trim();
      }
      if (explicitSync !== undefined) {
        payload.sync = explicitSync;
      }
      if (maxMessages !== undefined) {
        payload.maxMessages = maxMessages;
      }
      if (windowMode !== undefined) {
        payload.windowMode = windowMode;
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'attach_session',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentAttachResult(result));
    });

  subagent
    .command('inspect <target>')
    .description(
      '只读打开网页抓取会话实时状态、进度与历史问答（支持本地会话 ID 或网页对话编号/链接）',
    )
    .option(
      '-p, --provider <id>',
      '按网页对话编号查看时的 Provider（默认 gemini-web）',
      DEFAULT_PROVIDER,
    )
    .option('--max-messages <n>', '返回最近的历史问答条数上限（1-100，默认 20）')
    .option('--auto-confirm', '顺手放行页面上挂起的权限或执行计划确认按钮（默认严格只读）')
    .option('--headed', '本次查看以有头浏览器窗口运行')
    .option('--headless', '本次查看以无头静默模式运行')
    .action(async (target: string, options: SubagentInspectOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const trimmedTarget = target.trim();
      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const maxMessages =
        options.maxMessages !== undefined
          ? parsePositiveIntOption(options.maxMessages, '--max-messages', { min: 1, max: 100 })
          : undefined;

      const payload: Record<string, unknown> = trimmedTarget.startsWith('sess_')
        ? { sessionId: trimmedTarget }
        : {
            conversation: trimmedTarget,
            provider: options.provider?.trim() || DEFAULT_PROVIDER,
          };

      if (maxMessages !== undefined) {
        payload.maxMessages = maxMessages;
      }
      if (options.autoConfirm === true) {
        payload.autoConfirm = true;
      }
      if (windowMode !== undefined) {
        payload.windowMode = windowMode;
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'inspect_session',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentInspectResult(result));
    });

  subagent
    .command('poll <sessionId>')
    .description('查询指定子代理会话的执行进度与最终回复结果')
    .option('-w, --wait', '持续轮询直到该会话离开 running 状态')
    .option('--live', '主动只读打开网页拉取最新进度与结果（适合追踪接管进来的运行中会话）')
    .option('--interval <ms>', '配合 --wait 使用的轮询间隔毫秒数（默认 3000）')
    .option('--headed', '配合 --live 以有头浏览器窗口同步')
    .option('--headless', '配合 --live 以无头静默模式同步')
    .action(async (sessionId: string, options: SubagentPollOptions, command: Command) => {
      if (options.headed === true && options.headless === true) {
        throw new WmcError('INVALID_ARGUMENT', '--headed 与 --headless 不能同时指定');
      }

      const asJson = isJsonOutput(command);
      const intervalMs =
        options.interval !== undefined
          ? parsePositiveIntOption(options.interval, '--interval', { min: 500 })
          : DEFAULT_POLL_INTERVAL_MS;
      const windowMode: SubagentWindowMode | undefined =
        options.headed === true ? 'headed' : options.headless === true ? 'headless' : undefined;
      const pollPayload: Record<string, unknown> = { sessionId };
      if (options.live === true) {
        pollPayload.live = true;
      }
      if (windowMode !== undefined) {
        pollPayload.windowMode = windowMode;
      }

      const { client } = await connectDaemon();
      let latestRaw = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'poll_session',
        pollPayload,
      );

      if (options.wait === true) {
        let lastPrintedProgress: string | null = null;
        while (true) {
          const parsed = SubagentPollResultSchema.safeParse(latestRaw);
          if (!parsed.success || parsed.data.status !== 'running') {
            break;
          }
          const progress: SubagentPollResult['progressText'] = parsed.data.progressText;
          if (!asJson && progress !== null && progress !== lastPrintedProgress) {
            lastPrintedProgress = progress;
            process.stderr.write(`[${sessionId}] ${progress}\n`);
          }
          await sleep(intervalMs);
          latestRaw = await client.invokePluginAction<unknown>(
            SUBAGENT_PLUGIN_ID,
            'poll_session',
            pollPayload,
          );
        }
      }

      printJsonOrText(latestRaw, asJson, () => renderSubagentPollResult(latestRaw));
    });

  subagent
    .command('wait <sessionIds...>')
    .description('本地静默阻塞轮询多个子代理会话直至全部脱离 running，一次性输出紧凑摘要')
    .option('--timeout <seconds>', '最大等待秒数（默认 600）', String(DEFAULT_WAIT_TIMEOUT_SECONDS))
    .option('--interval-ms <ms>', '轮询间隔毫秒数（默认 2000）', String(DEFAULT_WAIT_INTERVAL_MS))
    .option('--compact', '紧凑输出：单会话回复截断至 1200 字以内（默认开启）', true)
    .option('--no-compact', '关闭紧凑截断，输出完整回复正文')
    .action(async (sessionIds: string[], options: SubagentWaitCommandOptions, command: Command) => {
      const timeoutSeconds =
        options.timeout !== undefined
          ? parsePositiveIntOption(options.timeout, '--timeout', { min: 1, max: 3_600 })
          : DEFAULT_WAIT_TIMEOUT_SECONDS;
      const intervalMs =
        options.intervalMs !== undefined
          ? parsePositiveIntOption(options.intervalMs, '--interval-ms', { min: 200, max: 60_000 })
          : DEFAULT_WAIT_INTERVAL_MS;
      const compact = parseCompactOption(options.compact);
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();

      const summary = await waitForSubagentSessions({
        sessionIds,
        timeoutSeconds,
        intervalMs,
        compact,
        pollSession: async (id) => {
          const raw = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'poll_session', {
            sessionId: id,
          });
          return SubagentPollResultSchema.parse(raw);
        },
      });

      printJsonOrText(summary, asJson, () =>
        summary.sessions
          .map(
            (item) =>
              `[${item.sessionId}] status=${item.status} mode=${item.mode} model=${item.model} changes=${item.toolChangeCount}\n${item.reply ?? item.lastError ?? '(无回复)'}`,
          )
          .join('\n---\n'),
      );
    });

  subagent
    .command('sessions')
    .description('列出当前活跃与历史子代理会话')
    .option('--project <alias>', '按项目别名筛选')
    .option('-p, --provider <id>', '按 Provider 筛选')
    .option('--status <status>', '按会话状态筛选（idle | running | closed | error）')
    .action(async (options: SubagentSessionsOptions, command: Command) => {
      const payload: Record<string, unknown> = {};
      if (options.project !== undefined && options.project.trim().length > 0) {
        payload.projectAlias = options.project.trim();
      }
      if (options.provider !== undefined && options.provider.trim().length > 0) {
        payload.provider = options.provider.trim();
      }
      if (options.status !== undefined && options.status.trim().length > 0) {
        payload.status = options.status.trim();
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(
        SUBAGENT_PLUGIN_ID,
        'list_sessions',
        payload,
      );

      printJsonOrText(result, asJson, () => renderSubagentSessions(result));
    });

  subagent
    .command('close <sessionId>')
    .description('关闭并清理指定子代理会话')
    .action(async (sessionId: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.invokePluginAction<unknown>(SUBAGENT_PLUGIN_ID, 'close_session', {
        sessionId,
      });

      printJsonOrText(result, asJson, () => `已关闭子代理会话: ${sessionId}`);
    });
}
