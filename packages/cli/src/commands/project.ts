import { resolve } from 'node:path';
import {
  type CreateProjectInput,
  MAX_COMMAND_TIMEOUT_MS,
  type ProjectConfig,
  type UpdateProjectInput,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import {
  formatKeyValue,
  formatPermissions,
  formatTable,
  printJsonOrText,
} from '../formatters/output.js';
import {
  connectDaemon,
  isJsonOutput,
  parsePositiveIntOption,
  readExplicitBooleanOption,
} from './context.js';

interface ProjectAddOptions {
  readonly desc?: string | undefined;
  readonly timeout?: string | undefined;
}

type PartialPermissionsPatch = {
  read?: boolean;
  write?: boolean;
  deleteMove?: boolean;
  exec?: boolean;
};

function collectPermissionPatch(command: Command): PartialPermissionsPatch {
  const patch: PartialPermissionsPatch = {};
  const read = readExplicitBooleanOption(command, 'read');
  if (read !== undefined) {
    patch.read = read;
  }
  const write = readExplicitBooleanOption(command, 'write');
  if (write !== undefined) {
    patch.write = write;
  }
  const deleteMove = readExplicitBooleanOption(command, 'deleteMove');
  if (deleteMove !== undefined) {
    patch.deleteMove = deleteMove;
  }
  const exec = readExplicitBooleanOption(command, 'exec');
  if (exec !== undefined) {
    patch.exec = exec;
  }
  return patch;
}

function renderProjectSummary(project: ProjectConfig): string {
  const entries: [string, string][] = [
    ['别名', project.alias],
    ['状态', project.enabled ? '已启用' : '已停用'],
    ['权限 (R/W/D/X)', formatPermissions(project.permissions)],
    ['路径', project.rootPath],
    ['命令超时', `${project.commandTimeoutMs}ms`],
  ];
  if (project.description.length > 0) {
    entries.push(['备注', project.description]);
  }
  return formatKeyValue(entries);
}

export function registerProjectCommand(program: Command): void {
  const project = program.command('project').description('管理受管项目与四档权限');

  project
    .command('list')
    .description('列出全部已配置项目')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const projects = await client.listProjects();

      printJsonOrText(projects, asJson, () => {
        if (projects.length === 0) {
          return '暂无已配置项目';
        }
        return formatTable(
          ['别名', '状态', '权限 (R/W/D/X)', '路径', '备注'],
          projects.map((item) => [
            item.alias,
            item.enabled ? '启用' : '停用',
            formatPermissions(item.permissions),
            item.rootPath,
            item.description || '-',
          ]),
        );
      });
    });

  project
    .command('add <alias> <path>')
    .description('添加受管项目')
    .option('--desc <text>', '项目备注说明')
    .option('--read', '允许文件读取')
    .option('--no-read', '禁止文件读取')
    .option('--write', '允许文件写入')
    .option('--no-write', '禁止文件写入')
    .option('--delete-move', '允许路径删改')
    .option('--no-delete-move', '禁止路径删改')
    .option('--exec', '允许命令执行')
    .option('--no-exec', '禁止命令执行')
    .option('--timeout <ms>', '命令执行超时毫秒数（1000-300000）')
    .action(
      async (alias: string, rawPath: string, options: ProjectAddOptions, command: Command) => {
        const asJson = isJsonOutput(command);
        const input: CreateProjectInput = {
          alias,
          rootPath: resolve(rawPath),
        };

        if (options.desc !== undefined) {
          input.description = options.desc;
        }
        if (options.timeout !== undefined) {
          input.commandTimeoutMs = parsePositiveIntOption(options.timeout, '--timeout', {
            min: 1_000,
            max: MAX_COMMAND_TIMEOUT_MS,
          });
        }

        const permissions = collectPermissionPatch(command);
        if (Object.keys(permissions).length > 0) {
          input.permissions = permissions;
        }

        const { client } = await connectDaemon();
        const created = await client.createProject(input);
        printJsonOrText(created, asJson, () => renderProjectSummary(created));
      },
    );

  project
    .command('remove <alias>')
    .description('移除受管项目配置（不会删除本地目录文件）')
    .action(async (alias: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const result = await client.removeProject(alias);

      printJsonOrText(result, asJson, () =>
        result.removed ? `已移除项目: ${alias}` : `未找到项目: ${alias}`,
      );
    });

  project
    .command('enable <alias>')
    .description('启用指定项目')
    .action(async (alias: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const updated = await client.updateProject(alias, { enabled: true });

      printJsonOrText(updated, asJson, () => renderProjectSummary(updated));
    });

  project
    .command('disable <alias>')
    .description('停用指定项目')
    .action(async (alias: string, _options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const updated = await client.updateProject(alias, { enabled: false });

      printJsonOrText(updated, asJson, () => renderProjectSummary(updated));
    });

  project
    .command('perm <alias>')
    .description('调整指定项目的四档权限')
    .option('--read', '允许文件读取')
    .option('--no-read', '禁止文件读取')
    .option('--write', '允许文件写入')
    .option('--no-write', '禁止文件写入')
    .option('--delete-move', '允许路径删改')
    .option('--no-delete-move', '禁止路径删改')
    .option('--exec', '允许命令执行')
    .option('--no-exec', '禁止命令执行')
    .action(async (alias: string, _options: unknown, command: Command) => {
      const permissions = collectPermissionPatch(command);
      if (Object.keys(permissions).length === 0) {
        throw new WmcError(
          'INVALID_ARGUMENT',
          '请至少指定一个权限开关（--read、--write、--delete-move、--exec 或对应 --no-* 选项）',
        );
      }

      const patch: UpdateProjectInput = { permissions };
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const updated = await client.updateProject(alias, patch);

      printJsonOrText(updated, asJson, () => renderProjectSummary(updated));
    });
}
