import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { IGNORED_DIR_SET, formatRelativePath, mapFsError } from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

const DEFAULT_MAX_DEPTH = 3;
const MAX_ALLOWED_DEPTH = 6;
const DEFAULT_MAX_ENTRIES = 200;
const MAX_ALLOWED_ENTRIES = 500;

const LIST_DIRECTORY_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  path: z.string().optional().describe('项目内相对目录路径，默认根目录'),
  maxDepth: z
    .number()
    .int()
    .min(1)
    .max(MAX_ALLOWED_DEPTH)
    .optional()
    .describe('最大递归深度（默认 3，上限 6）'),
  maxEntries: z
    .number()
    .int()
    .min(1)
    .max(MAX_ALLOWED_ENTRIES)
    .optional()
    .describe('最大返回条目数（默认 200，上限 500）'),
};

export interface DirectoryEntryItem {
  readonly path: string;
  readonly type: 'dir' | 'file' | 'symlink';
}

export interface ListDirectoryResult {
  readonly project: string;
  readonly path: string;
  readonly entries: readonly DirectoryEntryItem[];
  readonly truncated: boolean;
}

interface WalkState {
  readonly entries: DirectoryEntryItem[];
  readonly maxDepth: number;
  readonly maxEntries: number;
  truncated: boolean;
}

async function walkDirectory(
  absDir: string,
  relPrefix: string,
  currentDepth: number,
  state: WalkState,
): Promise<void> {
  const dirents = await readdir(absDir, { withFileTypes: true });
  dirents.sort((a, b) => a.name.localeCompare(b.name));

  for (const dirent of dirents) {
    if (dirent.isDirectory() && IGNORED_DIR_SET.has(dirent.name)) {
      continue;
    }

    if (state.entries.length >= state.maxEntries) {
      state.truncated = true;
      return;
    }

    const entryRelPath = relPrefix === '.' ? dirent.name : `${relPrefix}/${dirent.name}`;

    if (dirent.isSymbolicLink()) {
      // 不沿软链接向下递归，防止遍历越出项目沙箱或陷入循环链接
      state.entries.push({ path: entryRelPath, type: 'symlink' });
      continue;
    }

    if (dirent.isDirectory()) {
      state.entries.push({ path: entryRelPath, type: 'dir' });
      if (currentDepth < state.maxDepth) {
        await walkDirectory(join(absDir, dirent.name), entryRelPath, currentDepth + 1, state);
        if (state.truncated) {
          return;
        }
      }
      continue;
    }

    state.entries.push({ path: entryRelPath, type: 'file' });
  }
}

export const listDirectoryTool: CodingMcpToolDescriptor = {
  name: 'list_directory',
  description: '列出项目指定目录下的文件与子目录树（自动跳过依赖与构建产物目录）',
  inputSchema: LIST_DIRECTORY_SCHEMA,
  async execute(rawArgs, ctx): Promise<ListDirectoryResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawPath = readOptionalStringArg(rawArgs, 'path') ?? '.';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'list_directory',
        targetSummary: rawPath,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(LIST_DIRECTORY_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'read');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const displayPath = formatRelativePath(resolved.relativePath);

        try {
          const stats = await stat(resolved.resolvedPath);
          if (!stats.isDirectory()) {
            throw new WmcError('INVALID_ARGUMENT', `目标路径不是目录: ${displayPath}`);
          }
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        const state: WalkState = {
          entries: [],
          maxDepth: args.maxDepth ?? DEFAULT_MAX_DEPTH,
          maxEntries: args.maxEntries ?? DEFAULT_MAX_ENTRIES,
          truncated: false,
        };

        try {
          await walkDirectory(resolved.resolvedPath, displayPath, 1, state);
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        return {
          value: {
            project: project.alias,
            path: displayPath,
            entries: state.entries,
            truncated: state.truncated,
          },
          resultSummary: `列出 ${state.entries.length} 项${state.truncated ? ' (已截断)' : ''}`,
        };
      },
    );
  },
};
