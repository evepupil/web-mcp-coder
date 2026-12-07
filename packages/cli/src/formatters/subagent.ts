import {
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
    ['会话 ID', 'Provider', '项目', '状态', '轮次', '最近活跃', '标题'],
    sessions.map((session) => [
      session.sessionId,
      session.provider,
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
    ['项目', result.project],
    ['耗时', formatDurationMs(result.durationMs)],
  ];
  if (result.conversationUrl !== null) {
    headerEntries.push(['对话地址', result.conversationUrl]);
  }

  const sections: string[] = [formatKeyValue(headerEntries), '', result.reply];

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
