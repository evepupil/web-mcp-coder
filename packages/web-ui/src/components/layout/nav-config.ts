import type { TunnelRuntimeStatus } from '@wmc/shared';
import type { NavPageId } from '../../api/types';

export interface NavItemConfig {
  readonly id: NavPageId;
  readonly label: string;
}

export interface NavGroupConfig {
  readonly id: string;
  readonly label: string;
  readonly items: readonly NavItemConfig[];
}

export const NAV_GROUPS: readonly NavGroupConfig[] = [
  {
    id: 'workspace',
    label: '工作台',
    items: [
      { id: 'projects', label: '项目与权限' },
      { id: 'tunnel', label: '隧道与接入' },
    ],
  },
  {
    id: 'observability',
    label: '观测',
    items: [
      { id: 'overview', label: '调用概览' },
      { id: 'logs', label: '调用日志' },
    ],
  },
  {
    id: 'extensions',
    label: '扩展',
    items: [
      { id: 'board', label: '协作看板' },
      { id: 'subagents', label: '子代理会话' },
      { id: 'plugins', label: '插件' },
    ],
  },
];

export interface BreadcrumbMeta {
  readonly group: string | null;
  readonly label: string;
}

export const PAGE_BREADCRUMBS: Record<NavPageId, BreadcrumbMeta> = {
  projects: { group: '工作台', label: '项目与权限' },
  tunnel: { group: '工作台', label: '隧道与接入' },
  overview: { group: '观测', label: '调用概览' },
  logs: { group: '观测', label: '调用日志' },
  board: { group: '扩展', label: '协作看板' },
  subagents: { group: '扩展', label: '子代理会话' },
  plugins: { group: '扩展', label: '插件' },
  settings: { group: null, label: '设置' },
};

export interface TunnelBadgeDisplay {
  readonly tone: 'success' | 'warning' | 'danger' | 'neutral';
  readonly capsuleLabel: string;
  readonly cardLabel: string;
  readonly pulse: boolean;
}

export function describeTunnelStatus(status: TunnelRuntimeStatus | null): TunnelBadgeDisplay {
  if (status === null) {
    return {
      tone: 'neutral',
      capsuleLabel: '隧道未启',
      cardLabel: '未启动',
      pulse: false,
    };
  }

  const modeLabel = status.mode === 'named' ? '固定' : '临时';

  switch (status.state) {
    case 'running':
      return {
        tone: 'success',
        capsuleLabel: '隧道在线',
        cardLabel: `已连接 · ${modeLabel}`,
        pulse: false,
      };
    case 'starting':
      return {
        tone: 'warning',
        capsuleLabel: '隧道启动中',
        cardLabel: `启动中 · ${modeLabel}`,
        pulse: true,
      };
    case 'reconnecting':
      return {
        tone: 'warning',
        capsuleLabel: '隧道重连中',
        cardLabel: `重连中 · ${modeLabel}`,
        pulse: true,
      };
    case 'error':
      return {
        tone: 'danger',
        capsuleLabel: '隧道异常',
        cardLabel: `异常 · ${modeLabel}`,
        pulse: false,
      };
    case 'stopped':
      return {
        tone: 'neutral',
        capsuleLabel: '隧道未启',
        cardLabel: '未启动',
        pulse: false,
      };
  }
}

export function formatCompactCalls(count: number): string {
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (count >= 1_000) {
    return `${(count / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(Math.max(0, Math.round(count)));
}
