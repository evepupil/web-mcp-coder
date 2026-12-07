import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActivityLogEntry, SubagentToolChange } from '@wmc/shared';
import type { ZodIssue } from 'zod';

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 以零启动成本检查浏览器用户数据目录是否已有持久化登录痕迹（Local State / Default 目录）。
 */
export async function hasPersistedBrowserProfile(profileDir: string): Promise<boolean> {
  const markers = [
    join(profileDir, 'Local State'),
    join(profileDir, 'Default', 'Preferences'),
    join(profileDir, 'Default', 'Cookies'),
    join(profileDir, 'Default', 'Network', 'Cookies'),
  ];

  for (const marker of markers) {
    if (await pathExists(marker)) {
      return true;
    }
  }
  return false;
}

/**
 * 将任务时间窗口内按倒序查出的远端编程 MCP 日志整理为按时间顺序排列的改动摘要。
 */
export function extractToolChangesFromLogs(
  logs: readonly ActivityLogEntry[],
): SubagentToolChange[] {
  const ordered = [...logs].sort((left, right) => left.timestamp.localeCompare(right.timestamp));

  return ordered.map((entry) => ({
    toolName: entry.toolName,
    targetSummary: entry.targetSummary,
    status: entry.status,
    durationMs: entry.durationMs,
  }));
}

/**
 * 生成写入活动日志表的子代理单轮执行结果摘要（控制长度避免撑大日志行）。
 */
export function formatSubagentResultSummary(
  reply: string,
  toolChangeCount: number,
  autoConfirmedCount: number,
): string {
  const preview = reply.replace(/\s+/gu, ' ').trim();
  const clipped = preview.length > 140 ? `${preview.slice(0, 139)}…` : preview;
  const parts = [`工具调用 ${toolChangeCount} 次`];

  if (autoConfirmedCount > 0) {
    parts.push(`自动确认 ${autoConfirmedCount} 次`);
  }
  if (clipped.length > 0) {
    parts.push(clipped);
  }
  return parts.join(' · ');
}

export function formatZodIssues(issues: readonly ZodIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');
}
