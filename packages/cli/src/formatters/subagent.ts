import {
  type SubagentPollResult,
  SubagentPollResultSchema,
  type SubagentProviderStatus,
  SubagentProviderStatusSchema,
  type SubagentRunResult,
  SubagentRunResultSchema,
  type SubagentSession,
  SubagentSessionSchema,
} from '@wmc/shared';
import { formatDurationMs, formatKeyValue, formatTable, truncateText } from './output.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractProviders(data: unknown): SubagentProviderStatus[] | null {
  const candidates = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data.providers)
      ? data.providers
      : null;

  if (candidates === null) {
    return null;
  }

  const parsed: SubagentProviderStatus[] = [];
  for (const item of candidates) {
    const validated = SubagentProviderStatusSchema.safeParse(item);
    if (!validated.success) {
      return null;
    }
    parsed.push(validated.data);
  }
  return parsed;
}

function extractSessions(data: unknown): SubagentSession[] | null {
  const candidates = Array.isArray(data)
    ? data
    : isRecord(data) && Array.isArray(data.sessions)
      ? data.sessions
      : null;

  if (candidates === null) {
    return null;
  }

  const parsed: SubagentSession[] = [];
  for (const item of candidates) {
    const validated = SubagentSessionSchema.safeParse(item);
    if (!validated.success) {
      return null;
    }
    parsed.push(validated.data);
  }
  return parsed;
}

export function renderGenericActionResult(data: unknown): string {
  if (!isRecord(data)) {
    return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  }
  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === null || value === undefined) {
      entries.push([key, '-']);
    } else if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      entries.push([key, String(value)]);
    } else {
      entries.push([key, JSON.stringify(value)]);
    }
  }
  return formatKeyValue(entries);
}

export function renderSubagentStatus(data: unknown): string {
  const providers = extractProviders(data);
  if (providers === null) {
    return renderGenericActionResult(data);
  }
  if (providers.length === 0) {
    return '暂无已注册的子代理 Provider';
  }
  return formatTable(
    ['Provider', '名称', '登录态', '浏览器', '数据目录'],
    providers.map((provider) => [
      provider.id,
      provider.displayName,
      provider.loggedIn ? '已登录' : '未登录',
      provider.browserExecutable ?? '-',
      provider.profileDir,
    ]),
  );
}

export function renderSubagentSessions(data: unknown): string {
  const sessions = extractSessions(data);
  if (sessions === null) {
    return renderGenericActionResult(data);
  }
  if (sessions.length === 0) {
    return '暂无子代理会话';
  }
  return formatTable(
    ['会话 ID', 'Provider', '模式', '项目', '状态', '轮次', '最近活跃', '标题'],
    sessions.map((session) => [
      session.sessionId,
      session.provider,
      session.mode === 'task' ? '任务' : '对话',
      session.projectAlias,
      session.status,
      String(session.turnCount),
      session.lastActiveAt,
      truncateText(session.title || '-', 40),
    ]),
  );
}

function renderRunResultBody(result: SubagentRunResult): string {
  const headerEntries: [string, string][] = [
    ['会话 ID', result.sessionId],
    ['Provider', result.provider],
    ['模式', result.mode === 'task' ? 'task（云端沙箱）' : 'chat（对话）'],
    ['状态', result.async ? `${result.status}（异步已派发）` : result.status],
    ['项目', result.project],
    ['耗时', formatDurationMs(result.durationMs)],
  ];
  if (result.conversationUrl !== null) {
    headerEntries.push(['对话地址', result.conversationUrl]);
  }
  if (
    result.progressText !== null &&
    result.progressText !== undefined &&
    result.progressText.length > 0
  ) {
    headerEntries.push(['当前进度', result.progressText]);
  }

  const sections: string[] = [formatKeyValue(headerEntries)];
  if (result.async && result.status === 'running') {
    sections.push(
      '',
      `已异步提交，可执行 wmc subagent poll ${result.sessionId} --wait 查看进度并获取结果。`,
    );
  } else if (result.reply.length > 0) {
    sections.push('', result.reply);
  }

  if (result.toolChanges.length > 0) {
    sections.push(
      '',
      '本轮 MCP 工具变更摘要:',
      formatTable(
        ['工具', '状态', '耗时', '目标'],
        result.toolChanges.map((change) => [
          change.toolName,
          change.status,
          formatDurationMs(change.durationMs),
          truncateText(change.targetSummary, 72),
        ]),
      ),
    );
  }

  return sections.join('\n');
}

export function renderSubagentRunResult(data: unknown): string {
  const parsed = SubagentRunResultSchema.safeParse(data);
  if (parsed.success) {
    return renderRunResultBody(parsed.data);
  }
  return renderGenericActionResult(data);
}

function renderPollResultBody(result: SubagentPollResult): string {
  const headerEntries: [string, string][] = [
    ['会话 ID', result.sessionId],
    ['Provider', result.provider],
    ['模式', result.mode === 'task' ? 'task（云端沙箱）' : 'chat（对话）'],
    ['项目', result.project],
    ['状态', result.status],
    ['轮次', String(result.turnCount)],
  ];
  if (result.durationMs !== null) {
    headerEntries.push(['耗时', formatDurationMs(result.durationMs)]);
  }
  if (result.conversationUrl !== null) {
    headerEntries.push(['对话地址', result.conversationUrl]);
  }
  if (result.progressText !== null && result.progressText.length > 0) {
    headerEntries.push(['实时进度', result.progressText]);
  }
  if (result.lastError !== null && result.lastError.length > 0) {
    headerEntries.push(['错误信息', result.lastError]);
  }

  const sections: string[] = [formatKeyValue(headerEntries)];
  if (result.reply !== null && result.reply.length > 0) {
    sections.push('', result.reply);
  }
  if (result.toolChanges.length > 0) {
    sections.push(
      '',
      '本轮 MCP 工具变更摘要:',
      formatTable(
        ['工具', '状态', '耗时', '目标'],
        result.toolChanges.map((change) => [
          change.toolName,
          change.status,
          formatDurationMs(change.durationMs),
          truncateText(change.targetSummary, 72),
        ]),
      ),
    );
  }
  return sections.join('\n');
}

export function renderSubagentPollResult(data: unknown): string {
  const parsed = SubagentPollResultSchema.safeParse(data);
  if (parsed.success) {
    return renderPollResultBody(parsed.data);
  }
  return renderGenericActionResult(data);
}
