import type { SubagentSessionStatus, ToolCallStatus, ToolSource } from '@wmc/shared';

export function formatInteger(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(Math.round(value));
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0 ms';
  }
  if (ms >= 10_000) {
    return `${(ms / 1_000).toFixed(1)} s`;
  }
  if (ms >= 1_000) {
    return `${(ms / 1_000).toFixed(2)} s`;
  }
  return `${Math.round(ms)} ms`;
}

export function formatPercent(rate: number): string {
  if (!Number.isFinite(rate)) {
    return '0%';
  }
  const clamped = Math.max(0, Math.min(100, rate));
  const fixed = clamped.toFixed(1);
  return `${fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed}%`;
}

export function formatTimeWithMs(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}:${ss}`;
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  const ts = date.getTime();
  if (Number.isNaN(ts)) {
    return iso;
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1_000));
  if (diffSec < 60) {
    return '刚刚';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin} 分钟前`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return `${diffHour} 小时前`;
  }
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

export function formatUptime(startedAt: string | null | undefined): string {
  if (!startedAt) {
    return '—';
  }
  const ts = new Date(startedAt).getTime();
  if (Number.isNaN(ts)) {
    return '—';
  }
  const totalSec = Math.max(0, Math.floor((Date.now() - ts) / 1_000));
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const minutes = Math.floor(totalSec / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainMinutes = minutes % 60;
  if (hours < 24) {
    return `${hours}h ${remainMinutes}m`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export function formatSourceLabel(source: ToolSource): string {
  switch (source) {
    case 'remote-coding-mcp':
      return '远端编程';
    case 'local-control-mcp':
      return '本地主控';
    case 'cli':
      return 'CLI';
    case 'subagent':
      return '子代理';
  }
}

export function formatLogStatusLabel(status: ToolCallStatus): string {
  switch (status) {
    case 'success':
      return '成功';
    case 'denied':
      return '权限拦截';
    case 'out_of_bounds':
      return '路径越界';
    case 'error':
      return '失败';
  }
}

export function formatSessionStatusLabel(status: SubagentSessionStatus): string {
  switch (status) {
    case 'idle':
      return '空闲';
    case 'running':
      return '执行中';
    case 'closed':
      return '已关闭';
    case 'error':
      return '异常';
  }
}

export function formatJsonPretty(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '{}';
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export function maskSecret(secret: string): string {
  if (secret.length === 0) {
    return '未配置';
  }
  if (secret.length <= 8) {
    return '••••••••';
  }
  return `${secret.slice(0, 4)}••••••••${secret.slice(-4)}`;
}

export function extractErrorMessage(error: unknown, fallback = '操作失败'): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return error;
  }
  return fallback;
}
