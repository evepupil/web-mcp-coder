import {
  type SubagentAttachResult,
  SubagentAttachResultSchema,
  type SubagentCapacitySnapshot,
  SubagentCapacitySnapshotSchema,
  type SubagentInspectResult,
  SubagentInspectResultSchema,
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

function renderCapacityBody(snapshot: SubagentCapacitySnapshot): string {
  const totalUsed = snapshot.standardPool.usedWeight + snapshot.reservedPool.usedWeight;
  const entries: [string, string][] = [
    ['总并发权重', `${totalUsed} / ${snapshot.maxTotalWeight}`],
    [
      '标准池 (standard)',
      `已用 ${snapshot.standardPool.usedWeight} / ${snapshot.standardPool.maxWeight}（可用 ${snapshot.standardPool.availableWeight}）`,
    ],
    [
      '高优预留池 (reserved)',
      `已用 ${snapshot.reservedPool.usedWeight} / ${snapshot.reservedPool.maxWeight}（可用 ${snapshot.reservedPool.availableWeight}）`,
    ],
    [
      '物理活跃标签页',
      `已占 ${snapshot.tabs.activeTabs} / ${snapshot.tabs.maxConcurrentTabs}（高优预留 ${snapshot.tabs.reservedPriorityTabs}，标准可用 ${snapshot.tabs.availableStandardTabs}，预留可用 ${snapshot.tabs.availableReservedTabs}）`,
    ],
    ['运行中会话总数', String(snapshot.activeRunningSessions)],
  ];

  const sections: string[] = [formatKeyValue(entries)];
  if (snapshot.byProject.length > 0) {
    sections.push(
      '',
      '按项目与优先级在途占用:',
      formatTable(
        ['项目', '优先级', '运行会话', '占用权重'],
        snapshot.byProject.map((item) => [
          item.projectAlias,
          item.priority,
          String(item.sessions),
          String(item.usedWeight),
        ]),
      ),
    );
  }
  return sections.join('\n');
}

export function renderSubagentCapacity(data: unknown): string {
  const parsed = SubagentCapacitySnapshotSchema.safeParse(data);
  if (parsed.success) {
    return renderCapacityBody(parsed.data);
  }
  return renderGenericActionResult(data);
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
      session.mode === 'task'
        ? session.pure
          ? '任务·纯净'
          : '任务'
        : session.pure
          ? '对话·纯净'
          : '对话',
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
    [
      '模式',
      `${result.mode === 'task' ? 'task（云端沙箱）' : 'chat（对话）'}${result.pure === true ? ' · 纯净模式' : ''}`,
    ],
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
    [
      '模式',
      `${result.mode === 'task' ? 'task（云端沙箱）' : 'chat（对话）'}${result.pure === true ? ' · 纯净模式' : ''}`,
    ],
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

function renderInspectResultBody(result: SubagentInspectResult): string {
  const entries: [string, string][] = [];
  if (result.sessionId !== null) {
    entries.push(['会话 ID', result.sessionId]);
  }
  entries.push(['Provider', result.provider]);
  if (result.project !== null) {
    entries.push(['项目', result.project]);
  }
  if (result.mode !== null) {
    entries.push(['模式', result.mode === 'task' ? 'task（云端沙箱）' : 'chat（对话）']);
  }
  entries.push(['标题', result.title || '-']);
  entries.push([
    '网页状态',
    result.hasPendingConfirm
      ? '等待人工/工具确认'
      : result.isGenerating
        ? '运行中（生成中）'
        : result.status,
  ]);
  entries.push(['轮次', String(result.turnCount)]);
  entries.push(['历史消息', `${result.messages.length} / ${result.totalMessages}`]);
  entries.push(['对话地址', result.conversationUrl]);
  entries.push(['同步方式', result.liveSynced ? '实时网页只读同步' : '本地缓存']);
  if (result.progressText !== null && result.progressText.length > 0) {
    entries.push(['实时进度', result.progressText]);
  }
  if (result.autoConfirmedCount > 0) {
    entries.push(['本次自动确认', `${result.autoConfirmedCount} 次`]);
  }
  if (result.note !== null && result.note !== undefined && result.note.length > 0) {
    entries.push(['说明', result.note]);
  }

  const sections: string[] = [formatKeyValue(entries)];

  if (result.messages.length > 0) {
    sections.push('');
    if (result.truncated) {
      sections.push(
        `历史记录（仅展示最近 ${result.messages.length} / ${result.totalMessages} 条）:`,
      );
    } else {
      sections.push(`历史记录（共 ${result.totalMessages} 条）:`);
    }

    for (const msg of result.messages) {
      const roleLabel = msg.role === 'user' ? '用户' : '助手';
      sections.push('', `[#${msg.index + 1} ${roleLabel}]`, msg.text);
    }
  } else if (result.latestReply !== null && result.latestReply.length > 0) {
    sections.push('', '最近回复:', result.latestReply);
  }

  return sections.join('\n');
}

export function renderSubagentInspectResult(data: unknown): string {
  const parsed = SubagentInspectResultSchema.safeParse(data);
  if (parsed.success) {
    return renderInspectResultBody(parsed.data);
  }
  return renderGenericActionResult(data);
}

function renderAttachResultBody(result: SubagentAttachResult): string {
  const { session, alreadyExisted, inspection } = result;
  const headerEntries: [string, string][] = [
    ['操作结果', alreadyExisted ? '已复用既有本地会话' : '已接管并登记为本地会话'],
    ['会话 ID', session.sessionId],
    ['项目', session.projectAlias],
    ['Provider', session.provider],
    [
      '模式',
      `${session.mode === 'task' ? 'task（云端沙箱）' : 'chat（对话）'}${session.pure ? ' · 纯净模式' : ''}`,
    ],
    ['状态', session.status],
    ['轮次', String(session.turnCount)],
    ['标题', session.title || '-'],
  ];
  if (session.conversationUrl !== null) {
    headerEntries.push(['对话地址', session.conversationUrl]);
  }
  if (session.progressText !== null && session.progressText.length > 0) {
    headerEntries.push(['当前进度', session.progressText]);
  }

  const sections: string[] = [
    formatKeyValue(headerEntries),
    '',
    `后续续接命令: wmc subagent run --project ${session.projectAlias} --session ${session.sessionId} --prompt "<继续指令>"`,
  ];

  if (inspection !== null && inspection.messages.length > 0) {
    sections.push(
      '',
      inspection.truncated
        ? `已同步历史记录（最近 ${inspection.messages.length} / ${inspection.totalMessages} 条）:`
        : `已同步历史记录（共 ${inspection.totalMessages} 条）:`,
    );
    for (const msg of inspection.messages) {
      const roleLabel = msg.role === 'user' ? '用户' : '助手';
      sections.push('', `[#${msg.index + 1} ${roleLabel}]`, msg.text);
    }
  }

  return sections.join('\n');
}

export function renderSubagentAttachResult(data: unknown): string {
  const parsed = SubagentAttachResultSchema.safeParse(data);
  if (parsed.success) {
    return renderAttachResultBody(parsed.data);
  }
  return renderGenericActionResult(data);
}
