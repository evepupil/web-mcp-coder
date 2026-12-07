import {
  type CreateProjectInput,
  DEFAULT_PROJECT_PERMISSIONS,
  type ProjectConfig,
  type ProjectPermissions,
} from '@wmc/shared';
import { FolderOpen, X } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { type WebUiApiClient, isTauriRuntime, pickNativeDirectory } from '../../api';
import { Button, Input, Switch } from '../../components/ui';
import { extractErrorMessage } from '../shared/format';

export interface AddProjectModalProps {
  readonly open: boolean;
  readonly api: WebUiApiClient;
  readonly onClose: () => void;
  readonly onCreated: (project: ProjectConfig) => void;
}

export function AddProjectModal({ open, api, onClose, onCreated }: AddProjectModalProps) {
  const titleId = useId();
  const aliasId = useId();
  const rootPathId = useId();
  const descId = useId();

  const [alias, setAlias] = useState('');
  const [rootPath, setRootPath] = useState('');
  const [description, setDescription] = useState('');
  const [permissions, setPermissions] = useState<ProjectPermissions>({
    ...DEFAULT_PROJECT_PERMISSIONS,
  });
  const [submitting, setSubmitting] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inTauri = isTauriRuntime();

  useEffect(() => {
    if (!open) {
      return;
    }
    setAlias('');
    setRootPath('');
    setDescription('');
    setPermissions({ ...DEFAULT_PROJECT_PERMISSIONS });
    setError(null);
    setSubmitting(false);
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, submitting, onClose]);

  const handlePickDirectory = useCallback(async () => {
    setPickingDir(true);
    try {
      const picked = await pickNativeDirectory();
      if (picked !== null) {
        setRootPath(picked);
        if (alias.trim().length === 0) {
          const segments = picked.replace(/[\\/]+$/, '').split(/[\\/]/);
          const folderName = segments[segments.length - 1] ?? '';
          const sanitized = folderName
            .replace(/[^a-zA-Z0-9._-]/g, '-')
            .replace(/^[^a-zA-Z0-9]+/, '');
          if (sanitized.length > 0) {
            setAlias(sanitized.slice(0, 64));
          }
        }
      }
    } finally {
      setPickingDir(false);
    }
  }, [alias]);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmedAlias = alias.trim();
      const trimmedPath = rootPath.trim();
      if (trimmedAlias.length === 0) {
        setError('请填写项目别名');
        return;
      }
      if (trimmedPath.length === 0) {
        setError('请填写本机目录路径');
        return;
      }

      setSubmitting(true);
      setError(null);
      try {
        const input: CreateProjectInput = {
          alias: trimmedAlias,
          rootPath: trimmedPath,
          enabled: true,
          permissions,
        };
        const trimmedDesc = description.trim();
        if (trimmedDesc.length > 0) {
          input.description = trimmedDesc;
        }
        const created = await api.createProject(input);
        onCreated(created);
        onClose();
      } catch (err) {
        setError(extractErrorMessage(err, '创建项目失败'));
      } finally {
        setSubmitting(false);
      }
    },
    [alias, rootPath, description, permissions, api, onCreated, onClose],
  );

  if (!open || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="关闭弹窗"
        onClick={() => {
          if (!submitting) {
            onClose();
          }
        }}
        className="fixed inset-0 border-0 bg-[var(--backdrop-overlay)] p-0"
      />
      <dialog
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-10 m-0 w-full max-w-[460px] rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0 text-inherit shadow-[var(--shadow-popover)]"
      >
        <header className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2
            id={titleId}
            className="m-0 text-[15px] leading-[22px] font-semibold text-[var(--text-primary)]"
          >
            添加项目
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="关闭"
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className="flex flex-col gap-3.5 px-5 py-4"
        >
          {error !== null ? (
            <div
              role="alert"
              className="rounded-[var(--radius-sm)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3 py-2 text-[12px] leading-[18px] text-[var(--status-danger)]"
            >
              {error}
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <label
              htmlFor={aliasId}
              className="text-[12px] font-medium text-[var(--text-secondary)]"
            >
              项目别名
            </label>
            <Input
              id={aliasId}
              size="md"
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              placeholder="例如 web-mcp-coder"
              className="font-mono"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor={rootPathId}
              className="text-[12px] font-medium text-[var(--text-secondary)]"
            >
              本机目录路径
            </label>
            <div className="flex items-center gap-2">
              <Input
                id={rootPathId}
                size="md"
                value={rootPath}
                onChange={(event) => setRootPath(event.target.value)}
                placeholder="例如 D:\project\my-repo 或 /Users/dev/my-repo"
                wrapperClassName="flex-1"
                className="font-mono"
              />
              {inTauri ? (
                <Button
                  variant="secondary"
                  size="md"
                  loading={pickingDir}
                  icon={<FolderOpen size={14} aria-hidden="true" />}
                  onClick={() => void handlePickDirectory()}
                >
                  选择目录
                </Button>
              ) : null}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor={descId}
              className="text-[12px] font-medium text-[var(--text-secondary)]"
            >
              备注
            </label>
            <Input
              id={descId}
              size="md"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="可选"
            />
          </div>

          <div className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
            <div className="mb-2 text-[11px] font-medium text-[var(--text-muted)]">
              初始四档权限
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                <span>文件读取</span>
                <Switch
                  checked={permissions.read}
                  onChange={(checked) => setPermissions((prev) => ({ ...prev, read: checked }))}
                  ariaLabel="初始文件读取权限"
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                <span>文件写入</span>
                <Switch
                  checked={permissions.write}
                  onChange={(checked) => setPermissions((prev) => ({ ...prev, write: checked }))}
                  ariaLabel="初始文件写入权限"
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                <span>路径删改</span>
                <Switch
                  checked={permissions.deleteMove}
                  tone="warning"
                  onChange={(checked) =>
                    setPermissions((prev) => ({ ...prev, deleteMove: checked }))
                  }
                  ariaLabel="初始路径删改权限"
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
                <span>命令执行</span>
                <Switch
                  checked={permissions.exec}
                  tone="warning"
                  onChange={(checked) => setPermissions((prev) => ({ ...prev, exec: checked }))}
                  ariaLabel="初始命令执行权限"
                />
              </div>
            </div>
          </div>

          <div className="mt-1 flex items-center justify-end gap-2">
            <Button variant="secondary" size="md" disabled={submitting} onClick={onClose}>
              取消
            </Button>
            <Button variant="primary" size="md" type="submit" loading={submitting}>
              添加
            </Button>
          </div>
        </form>
      </dialog>
    </div>,
    document.body,
  );
}
