import { realpath, stat } from 'node:fs/promises';
import {
  type CreateProjectInput,
  CreateProjectInputSchema,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_PROJECT_PERMISSIONS,
  type PermissionScope,
  type ProjectConfig,
  ProjectConfigSchema,
  type ProjectPermissions,
  type UpdateProjectInput,
  UpdateProjectInputSchema,
  WmcError,
} from '@wmc/shared';
import type { ConfigStore, DaemonEventBus } from '../storage/index.js';
import { assertProjectPermission } from './permissions.js';

interface PartialProjectPermissions {
  readonly read?: boolean | undefined;
  readonly write?: boolean | undefined;
  readonly deleteMove?: boolean | undefined;
  readonly exec?: boolean | undefined;
}

function mergePermissions(
  base: ProjectPermissions,
  patch?: PartialProjectPermissions,
): ProjectPermissions {
  if (patch === undefined) {
    return { ...base };
  }
  return {
    read: patch.read ?? base.read,
    write: patch.write ?? base.write,
    deleteMove: patch.deleteMove ?? base.deleteMove,
    exec: patch.exec ?? base.exec,
  };
}

async function resolveAndValidateRootDir(rootPath: string): Promise<string> {
  if (rootPath.includes('\0')) {
    throw new WmcError('INVALID_ARGUMENT', '项目根目录包含非法空字节');
  }

  let dirStat: Awaited<ReturnType<typeof stat>>;
  try {
    dirStat = await stat(rootPath);
  } catch (error: unknown) {
    throw new WmcError('INVALID_ARGUMENT', `项目根目录不存在或无法访问: ${rootPath}`, {
      cause: error,
      details: { rootPath },
    });
  }

  if (!dirStat.isDirectory()) {
    throw new WmcError('INVALID_ARGUMENT', `项目根目录必须是文件夹: ${rootPath}`, {
      details: { rootPath },
    });
  }

  try {
    return await realpath(rootPath);
  } catch (error: unknown) {
    throw new WmcError('INVALID_ARGUMENT', `无法解析项目根目录真实路径: ${rootPath}`, {
      cause: error,
      details: { rootPath },
    });
  }
}

export class ProjectService {
  private readonly configStore: ConfigStore;
  private readonly eventBus: DaemonEventBus;

  public constructor(configStore: ConfigStore, eventBus: DaemonEventBus) {
    this.configStore = configStore;
    this.eventBus = eventBus;
  }

  public list(onlyEnabled = false): ProjectConfig[] {
    const projects = this.configStore.get().projects;
    if (!onlyEnabled) {
      return projects;
    }
    return projects.filter((project) => project.enabled);
  }

  public get(alias: string): ProjectConfig | null {
    const found = this.configStore.get().projects.find((project) => project.alias === alias);
    return found ?? null;
  }

  public async create(input: CreateProjectInput): Promise<ProjectConfig> {
    const parsed = CreateProjectInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new WmcError('INVALID_ARGUMENT', `创建项目参数无效: ${parsed.error.message}`, {
        details: { issues: parsed.error.issues },
      });
    }

    const data = parsed.data;
    const canonicalRoot = await resolveAndValidateRootDir(data.rootPath);
    const now = new Date().toISOString();

    const createdProject = ProjectConfigSchema.parse({
      alias: data.alias,
      rootPath: canonicalRoot,
      description: data.description ?? '',
      enabled: data.enabled ?? true,
      permissions: mergePermissions(DEFAULT_PROJECT_PERMISSIONS, data.permissions),
      commandTimeoutMs: data.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      createdAt: now,
      updatedAt: now,
    });

    const updatedConfig = await this.configStore.update((draft) => {
      const exists = draft.projects.some((project) => project.alias === createdProject.alias);
      if (exists) {
        throw new WmcError('INVALID_ARGUMENT', `项目别名已存在: ${createdProject.alias}`, {
          details: { alias: createdProject.alias },
        });
      }
      draft.projects.push(createdProject);
    });

    this.emitProjectsUpdated(updatedConfig.projects);
    return structuredClone(createdProject);
  }

  public async update(alias: string, patch: UpdateProjectInput): Promise<ProjectConfig> {
    const parsed = UpdateProjectInputSchema.safeParse(patch);
    if (!parsed.success) {
      throw new WmcError('INVALID_ARGUMENT', `更新项目参数无效: ${parsed.error.message}`, {
        details: { issues: parsed.error.issues },
      });
    }

    const data = parsed.data;
    const nextRootPath =
      data.rootPath !== undefined ? await resolveAndValidateRootDir(data.rootPath) : undefined;

    const updatedConfig = await this.configStore.update((draft) => {
      const index = draft.projects.findIndex((project) => project.alias === alias);
      const current = index >= 0 ? draft.projects[index] : undefined;
      if (current === undefined) {
        throw new WmcError('PROJECT_NOT_FOUND', `项目不存在: ${alias}`, {
          details: { alias },
        });
      }

      const merged = ProjectConfigSchema.parse({
        alias: current.alias,
        rootPath: nextRootPath ?? current.rootPath,
        description: data.description ?? current.description,
        enabled: data.enabled ?? current.enabled,
        permissions: mergePermissions(current.permissions, data.permissions),
        commandTimeoutMs: data.commandTimeoutMs ?? current.commandTimeoutMs,
        createdAt: current.createdAt,
        updatedAt: new Date().toISOString(),
      });

      draft.projects[index] = merged;
    });

    const persisted = updatedConfig.projects.find((project) => project.alias === alias);
    if (persisted === undefined) {
      throw new WmcError('PROJECT_NOT_FOUND', `项目不存在: ${alias}`, {
        details: { alias },
      });
    }

    this.emitProjectsUpdated(updatedConfig.projects);
    return structuredClone(persisted);
  }

  public async remove(alias: string): Promise<boolean> {
    if (this.get(alias) === null) {
      return false;
    }

    const outcome = { removed: false };
    const updatedConfig = await this.configStore.update((draft) => {
      const index = draft.projects.findIndex((project) => project.alias === alias);
      if (index === -1) {
        return;
      }
      draft.projects.splice(index, 1);
      outcome.removed = true;
    });

    if (outcome.removed) {
      this.emitProjectsUpdated(updatedConfig.projects);
    }
    return outcome.removed;
  }

  public assertAccess(alias: string, scope: PermissionScope): ProjectConfig {
    return assertProjectPermission(this.get(alias), scope);
  }

  private emitProjectsUpdated(projects: ProjectConfig[]): void {
    this.eventBus.emit({
      type: 'projects_updated',
      timestamp: new Date().toISOString(),
      data: { projects: structuredClone(projects) },
    });
  }
}
