import { z } from 'zod';
import { DEFAULT_COMMAND_TIMEOUT_MS, MAX_COMMAND_TIMEOUT_MS } from '../constants/index.js';

export const PermissionScopeSchema = z.enum(['read', 'write', 'deleteMove', 'exec']);

export const ProjectPermissionsSchema = z.object({
  read: z.boolean(),
  write: z.boolean(),
  deleteMove: z.boolean(),
  exec: z.boolean(),
});

// 新增项目的默认权限策略：允许读取与普通编辑，默认关闭删除移动与命令执行
export const DEFAULT_PROJECT_PERMISSIONS: Readonly<z.infer<typeof ProjectPermissionsSchema>> = {
  read: true,
  write: true,
  deleteMove: false,
  exec: false,
};

const PROJECT_ALIAS_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const PROJECT_ALIAS_MSG = '项目别名需以字母或数字开头，长度 1-64 位';

export const ProjectAliasSchema = z.string().regex(PROJECT_ALIAS_REGEX, PROJECT_ALIAS_MSG);

export const ProjectConfigSchema = z.object({
  alias: ProjectAliasSchema,
  rootPath: z.string().min(1),
  description: z.string().default(''),
  enabled: z.boolean().default(true),
  permissions: ProjectPermissionsSchema.default(() => ({ ...DEFAULT_PROJECT_PERMISSIONS })),
  commandTimeoutMs: z
    .number()
    .int()
    .min(1_000)
    .max(MAX_COMMAND_TIMEOUT_MS)
    .default(DEFAULT_COMMAND_TIMEOUT_MS),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});

export const CreateProjectInputSchema = z.object({
  alias: ProjectAliasSchema,
  rootPath: z.string().min(1),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  permissions: ProjectPermissionsSchema.partial().optional(),
  commandTimeoutMs: z.number().int().min(1_000).max(MAX_COMMAND_TIMEOUT_MS).optional(),
});

export const UpdateProjectInputSchema = z.object({
  rootPath: z.string().min(1).optional(),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  permissions: ProjectPermissionsSchema.partial().optional(),
  commandTimeoutMs: z.number().int().min(1_000).max(MAX_COMMAND_TIMEOUT_MS).optional(),
});
