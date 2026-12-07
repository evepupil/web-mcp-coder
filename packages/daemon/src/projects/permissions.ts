import { type PermissionScope, type ProjectConfig, WmcError } from '@wmc/shared';

const PERMISSION_SCOPE_LABELS: Readonly<Record<PermissionScope, string>> = {
  read: '读取 (read)',
  write: '写入编辑 (write)',
  deleteMove: '删除与移动 (deleteMove)',
  exec: '命令执行 (exec)',
};

/**
 * 核验目标项目是否存在、处于启用状态，并开启了本次操作所需的权限档位。
 */
export function assertProjectPermission(
  project: ProjectConfig | null,
  scope: PermissionScope,
): ProjectConfig {
  if (project === null) {
    throw new WmcError('PROJECT_NOT_FOUND', '目标项目不存在或未注册', {
      details: { scope },
    });
  }

  if (!project.enabled) {
    throw new WmcError('PROJECT_DISABLED', `项目 "${project.alias}" 当前已停用`, {
      details: { alias: project.alias, scope },
    });
  }

  if (!project.permissions[scope]) {
    const scopeLabel = PERMISSION_SCOPE_LABELS[scope];
    throw new WmcError('PERMISSION_DENIED', `项目 "${project.alias}" 未开启 ${scopeLabel} 权限`, {
      details: { alias: project.alias, scope },
    });
  }

  return project;
}
