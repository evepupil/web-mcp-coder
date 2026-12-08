import type {
  SubagentConfig,
  SubagentExecutionMode,
  SubagentProviderStatus,
  SubagentWindowMode,
} from '@wmc/shared';
import { LogIn, RefreshCw } from 'lucide-react';
import { Button, CopyButton, SegmentedControl, Switch } from '../../components/ui';

export interface SubagentControlCardProps {
  readonly config: SubagentConfig;
  readonly primaryProvider: SubagentProviderStatus | null;
  readonly actionError: string | null;
  readonly loggingIn: boolean;
  readonly refreshingStatus: boolean;
  readonly savingSetting: string | null;
  readonly onLogin: () => void;
  readonly onRefreshStatus: () => void;
  readonly onChangeDefaultMode: (mode: SubagentExecutionMode) => void;
  readonly onChangeWindowMode: (mode: SubagentWindowMode) => void;
  readonly onChangeAutoConfirm: (enabled: boolean) => void;
}

const EXECUTION_MODE_OPTIONS = [
  { value: 'chat', label: '对话' },
  { value: 'task', label: '任务' },
] as const;

const WINDOW_MODE_OPTIONS = [
  { value: 'headless', label: '无头后台' },
  { value: 'headed', label: '有头可见' },
] as const;

export function SubagentControlCard({
  config,
  primaryProvider,
  actionError,
  loggingIn,
  refreshingStatus,
  savingSetting,
  onLogin,
  onRefreshStatus,
  onChangeDefaultMode,
  onChangeWindowMode,
  onChangeAutoConfirm,
}: SubagentControlCardProps) {
  return (
    <section className="wmc-card overflow-hidden" aria-label="子代理控制配置">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
        <span className="text-[13px] font-semibold text-[var(--text-primary)]">控制配置</span>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={refreshingStatus}
            icon={<RefreshCw size={12} aria-hidden="true" />}
            onClick={onRefreshStatus}
          >
            刷新状态
          </Button>
          <Button
            variant="primary"
            size="sm"
            loading={loggingIn}
            icon={<LogIn size={12} aria-hidden="true" />}
            onClick={onLogin}
          >
            启动浏览器登录
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-3.5 p-4">
        {actionError !== null ? (
          <div
            role="alert"
            className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] text-[var(--status-danger)] break-words"
          >
            {actionError}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2.5">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">默认模式</span>
              <SegmentedControl<SubagentExecutionMode>
                options={EXECUTION_MODE_OPTIONS}
                value={config.defaultMode}
                disabled={savingSetting === 'defaultMode'}
                onChange={onChangeDefaultMode}
                ariaLabel="默认执行模式"
              />
            </div>

            <div className="flex items-center gap-2.5">
              <span className="text-[12px] font-medium text-[var(--text-secondary)]">运行窗口</span>
              <SegmentedControl<SubagentWindowMode>
                options={WINDOW_MODE_OPTIONS}
                value={config.windowMode}
                disabled={savingSetting === 'windowMode'}
                onChange={onChangeWindowMode}
                ariaLabel="运行窗口"
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-[12px] text-[var(--text-secondary)]">
            <span>自动确认工具与沙箱权限弹窗</span>
            <Switch
              checked={config.autoConfirmToolDialog}
              loading={savingSetting === 'autoConfirmToolDialog'}
              onChange={onChangeAutoConfirm}
              ariaLabel="自动确认工具与沙箱权限弹窗"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                本机 Chrome / Edge 路径
              </span>
              {primaryProvider?.browserExecutable !== null &&
              primaryProvider?.browserExecutable !== undefined ? (
                <CopyButton text={primaryProvider.browserExecutable} title="复制浏览器路径" />
              ) : null}
            </div>
            <div
              className="mt-1 truncate font-mono text-[12px] text-[var(--text-muted)]"
              title={primaryProvider?.browserExecutable ?? ''}
            >
              {primaryProvider?.browserExecutable ?? '未检测到可用浏览器'}
            </div>
          </div>

          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[var(--text-muted)]">
                浏览器登录配置目录
              </span>
              {primaryProvider !== null && primaryProvider.profileDir.length > 0 ? (
                <CopyButton text={primaryProvider.profileDir} title="复制配置目录" />
              ) : null}
            </div>
            <div
              className="mt-1 truncate font-mono text-[12px] text-[var(--text-muted)]"
              title={primaryProvider?.profileDir ?? ''}
            >
              {primaryProvider?.profileDir ?? '—'}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
