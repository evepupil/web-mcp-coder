import type { PermissionScope, ProjectConfig } from '@wmc/shared';
import { FolderGit2, Plus, Trash2 } from 'lucide-react';
import { Button, CopyButton, EmptyState, Switch } from '../../components/ui';

export interface ProjectMatrixTableProps {
  readonly projects: readonly ProjectConfig[];
  readonly totalCount: number;
  readonly pendingKeys: ReadonlySet<string>;
  readonly confirmRemoveAlias: string | null;
  readonly removingAlias: string | null;
  readonly onOpenAddModal: () => void;
  readonly onToggleEnabled: (project: ProjectConfig, enabled: boolean) => void;
  readonly onTogglePermission: (
    project: ProjectConfig,
    scope: PermissionScope,
    enabled: boolean,
  ) => void;
  readonly onRequestRemove: (alias: string | null) => void;
  readonly onConfirmRemove: (alias: string) => void;
}

export function ProjectMatrixTable({
  projects,
  totalCount,
  pendingKeys,
  confirmRemoveAlias,
  removingAlias,
  onOpenAddModal,
  onToggleEnabled,
  onTogglePermission,
  onRequestRemove,
  onConfirmRemove,
}: ProjectMatrixTableProps) {
  return (
    <section className="wmc-card overflow-hidden" aria-label="项目四档权限矩阵">
      {projects.length === 0 ? (
        <EmptyState
          icon={<FolderGit2 size={20} />}
          message={totalCount === 0 ? '暂无项目' : '无匹配项目'}
          action={
            totalCount === 0 ? (
              <Button
                variant="primary"
                size="sm"
                icon={<Plus size={14} aria-hidden="true" />}
                onClick={onOpenAddModal}
              >
                添加项目
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[11px] leading-[16px] font-medium text-[var(--text-muted)]">
                <th className="w-[56px] px-3 py-2 font-medium whitespace-nowrap">启用</th>
                <th className="w-[156px] px-3 py-2 font-medium whitespace-nowrap">项目别名</th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">本机目录</th>
                <th className="w-[56px] px-1.5 py-2 text-center font-medium whitespace-nowrap">
                  读取
                </th>
                <th className="w-[56px] px-1.5 py-2 text-center font-medium whitespace-nowrap">
                  写入
                </th>
                <th className="w-[56px] px-1.5 py-2 text-center font-medium whitespace-nowrap">
                  删改
                </th>
                <th className="w-[56px] px-1.5 py-2 text-center font-medium whitespace-nowrap">
                  命令
                </th>
                <th className="w-[84px] px-3 py-2 text-right font-medium whitespace-nowrap">
                  操作
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] text-[12px] leading-[18px]">
              {projects.map((project) => {
                const isConfirming = confirmRemoveAlias === project.alias;
                const isRemoving = removingAlias === project.alias;
                return (
                  <tr
                    key={project.alias}
                    className={`h-[42px] bg-[var(--bg-surface)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--bg-hover)] ${
                      project.enabled ? '' : 'opacity-60'
                    }`}
                  >
                    <td className="px-3 py-2">
                      <Switch
                        checked={project.enabled}
                        loading={pendingKeys.has(`${project.alias}:enabled`)}
                        onChange={(checked) => onToggleEnabled(project, checked)}
                        ariaLabel={`启用项目 ${project.alias}`}
                      />
                    </td>
                    <td className="max-w-[156px] px-3 py-2">
                      <div
                        className="truncate font-mono font-semibold text-[var(--text-primary)]"
                        title={project.alias}
                      >
                        {project.alias}
                      </div>
                      {project.description.length > 0 ? (
                        <div
                          className="truncate text-[11px] text-[var(--text-muted)]"
                          title={project.description}
                        >
                          {project.description}
                        </div>
                      ) : null}
                    </td>
                    <td className="max-w-[230px] px-3 py-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="truncate font-mono text-[var(--text-muted)]"
                          title={project.rootPath}
                        >
                          {project.rootPath}
                        </span>
                        <CopyButton text={project.rootPath} title="复制目录路径" />
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center">
                      <div className="inline-flex justify-center">
                        <Switch
                          checked={project.permissions.read}
                          loading={pendingKeys.has(`${project.alias}:read`)}
                          onChange={(checked) => onTogglePermission(project, 'read', checked)}
                          ariaLabel={`${project.alias} 文件读取权限`}
                        />
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center">
                      <div className="inline-flex justify-center">
                        <Switch
                          checked={project.permissions.write}
                          loading={pendingKeys.has(`${project.alias}:write`)}
                          onChange={(checked) => onTogglePermission(project, 'write', checked)}
                          ariaLabel={`${project.alias} 文件写入权限`}
                        />
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center">
                      <div className="inline-flex justify-center">
                        <Switch
                          checked={project.permissions.deleteMove}
                          tone="warning"
                          loading={pendingKeys.has(`${project.alias}:deleteMove`)}
                          onChange={(checked) => onTogglePermission(project, 'deleteMove', checked)}
                          ariaLabel={`${project.alias} 路径删改权限`}
                        />
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center">
                      <div className="inline-flex justify-center">
                        <Switch
                          checked={project.permissions.exec}
                          tone="warning"
                          loading={pendingKeys.has(`${project.alias}:exec`)}
                          onChange={(checked) => onTogglePermission(project, 'exec', checked)}
                          ariaLabel={`${project.alias} 命令执行权限`}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {isConfirming ? (
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="danger"
                            size="sm"
                            loading={isRemoving}
                            onClick={() => onConfirmRemove(project.alias)}
                          >
                            确认
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={isRemoving}
                            onClick={() => onRequestRemove(null)}
                          >
                            取消
                          </Button>
                        </div>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 size={13} aria-hidden="true" />}
                          onClick={() => onRequestRemove(project.alias)}
                          className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                        >
                          移除
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
