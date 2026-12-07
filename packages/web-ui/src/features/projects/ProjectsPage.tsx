import type { PermissionScope, ProjectConfig, UpdateProjectInput } from '@wmc/shared';
import { Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WebUiApiClient } from '../../api';
import { Button, Input, TableSkeleton, useToast } from '../../components/ui';
import { extractErrorMessage } from '../shared/format';
import { AddProjectModal } from './AddProjectModal';
import { ProjectMatrixTable } from './ProjectMatrixTable';

export interface ProjectsPageProps {
  readonly api: WebUiApiClient;
  readonly refreshSignal: number;
  readonly onProjectsChanged?: ((projects: ProjectConfig[]) => void) | undefined;
}

const PERMISSION_LABELS: Readonly<Record<PermissionScope, string>> = {
  read: '文件读取',
  write: '文件写入',
  deleteMove: '路径删改',
  exec: '命令执行',
};

function buildPermissionPatch(
  scope: PermissionScope,
  value: boolean,
): NonNullable<UpdateProjectInput['permissions']> {
  switch (scope) {
    case 'read':
      return { read: value };
    case 'write':
      return { write: value };
    case 'deleteMove':
      return { deleteMove: value };
    case 'exec':
      return { exec: value };
  }
}

export function ProjectsPage({ api, refreshSignal, onProjectsChanged }: ProjectsPageProps) {
  const { showToast } = useToast();
  const [projects, setProjects] = useState<ProjectConfig[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [pendingKeys, setPendingKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmRemoveAlias, setConfirmRemoveAlias] = useState<string | null>(null);
  const [removingAlias, setRemovingAlias] = useState<string | null>(null);

  const hasLoadedRef = useRef(false);

  const syncProjects = useCallback(
    (next: ProjectConfig[]) => {
      setProjects(next);
      onProjectsChanged?.(next);
    },
    [onProjectsChanged],
  );

  const loadProjects = useCallback(
    async (silent: boolean) => {
      if (!silent && !hasLoadedRef.current) {
        setInitialLoading(true);
      }
      try {
        const list = await api.listProjects();
        syncProjects(list);
        setError(null);
        hasLoadedRef.current = true;
      } catch (err) {
        setError(extractErrorMessage(err, '加载项目列表失败'));
      } finally {
        setInitialLoading(false);
      }
    },
    [api, syncProjects],
  );

  useEffect(() => {
    void loadProjects(hasLoadedRef.current || refreshSignal > 0);
  }, [loadProjects, refreshSignal]);

  const markPending = useCallback((key: string, active: boolean) => {
    setPendingKeys((prev) => {
      const next = new Set(prev);
      if (active) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }, []);

  const handleToggleEnabled = useCallback(
    async (project: ProjectConfig, nextEnabled: boolean) => {
      const pendingKey = `${project.alias}:enabled`;
      markPending(pendingKey, true);
      const previous = projects;
      syncProjects(
        projects.map((item) =>
          item.alias === project.alias ? { ...item, enabled: nextEnabled } : item,
        ),
      );
      try {
        const updated = await api.updateProject(project.alias, { enabled: nextEnabled });
        syncProjects(previous.map((item) => (item.alias === project.alias ? updated : item)));
        showToast(`项目 ${project.alias} 已${nextEnabled ? '启用' : '停用'}`, 'success');
      } catch (err) {
        syncProjects(previous);
        showToast(extractErrorMessage(err, '更新项目状态失败'), 'error');
      } finally {
        markPending(pendingKey, false);
      }
    },
    [api, markPending, projects, showToast, syncProjects],
  );

  const handleTogglePermission = useCallback(
    async (project: ProjectConfig, scope: PermissionScope, nextValue: boolean) => {
      const pendingKey = `${project.alias}:${scope}`;
      markPending(pendingKey, true);
      const previous = projects;
      syncProjects(
        projects.map((item) =>
          item.alias === project.alias
            ? { ...item, permissions: { ...item.permissions, [scope]: nextValue } }
            : item,
        ),
      );
      try {
        const patch: UpdateProjectInput = {
          permissions: buildPermissionPatch(scope, nextValue),
        };
        const updated = await api.updateProject(project.alias, patch);
        syncProjects(previous.map((item) => (item.alias === project.alias ? updated : item)));
        showToast(
          `${project.alias} ${PERMISSION_LABELS[scope]}已${nextValue ? '开启' : '关闭'}`,
          'success',
        );
      } catch (err) {
        syncProjects(previous);
        showToast(extractErrorMessage(err, '更新权限失败'), 'error');
      } finally {
        markPending(pendingKey, false);
      }
    },
    [api, markPending, projects, showToast, syncProjects],
  );

  const handleRemoveProject = useCallback(
    async (alias: string) => {
      setRemovingAlias(alias);
      try {
        await api.deleteProject(alias);
        setConfirmRemoveAlias(null);
        syncProjects(projects.filter((item) => item.alias !== alias));
        showToast(`已移除项目 ${alias}`, 'success');
      } catch (err) {
        showToast(extractErrorMessage(err, '移除项目失败'), 'error');
      } finally {
        setRemovingAlias(null);
      }
    },
    [api, projects, showToast, syncProjects],
  );

  const filteredProjects = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (keyword.length === 0) {
      return projects;
    }
    return projects.filter(
      (item) =>
        item.alias.toLowerCase().includes(keyword) ||
        item.rootPath.toLowerCase().includes(keyword) ||
        item.description.toLowerCase().includes(keyword),
    );
  }, [projects, search]);

  const enabledCount = useMemo(() => projects.filter((item) => item.enabled).length, [projects]);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-[12px] text-[var(--text-muted)] tabular-nums">
            <span>共 {projects.length} 个项目</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-[var(--accent-primary)]">已启用 {enabledCount}</span>
          </div>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索别名或目录..."
            aria-label="搜索项目"
            wrapperClassName="w-[220px]"
          />
        </div>

        <Button
          variant="primary"
          size="sm"
          icon={<Plus size={14} aria-hidden="true" />}
          onClick={() => setModalOpen(true)}
        >
          添加项目
        </Button>
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--status-danger)] bg-[var(--status-danger-soft)] px-3.5 py-2 text-[12px] text-[var(--status-danger)]"
        >
          <span className="truncate">{error}</span>
          <Button variant="secondary" size="sm" onClick={() => void loadProjects(false)}>
            重试
          </Button>
        </div>
      ) : null}

      {initialLoading && projects.length === 0 ? (
        <TableSkeleton rows={5} cols={7} />
      ) : (
        <ProjectMatrixTable
          projects={filteredProjects}
          totalCount={projects.length}
          pendingKeys={pendingKeys}
          confirmRemoveAlias={confirmRemoveAlias}
          removingAlias={removingAlias}
          onOpenAddModal={() => setModalOpen(true)}
          onToggleEnabled={(project, enabled) => void handleToggleEnabled(project, enabled)}
          onTogglePermission={(project, scope, enabled) =>
            void handleTogglePermission(project, scope, enabled)
          }
          onRequestRemove={setConfirmRemoveAlias}
          onConfirmRemove={(alias) => void handleRemoveProject(alias)}
        />
      )}

      <AddProjectModal
        open={modalOpen}
        api={api}
        onClose={() => setModalOpen(false)}
        onCreated={(created) => {
          syncProjects([...projects, created]);
          showToast(`已添加项目 ${created.alias}`, 'success');
        }}
      />
    </div>
  );
}
