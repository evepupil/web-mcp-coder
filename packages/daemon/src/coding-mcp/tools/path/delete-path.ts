import { lstat, rm } from 'node:fs/promises';
import { BoardActorRoleSchema, WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import {
  assertWritableBoardActor,
  parseToolArgs,
  readOptionalStringArg,
} from '../../helpers/args.js';
import { formatRelativePath, mapFsError } from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

const DELETE_PATH_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  path: z.string().min(1).describe('要删除的项目内相对路径'),
  recursive: z.boolean().optional().describe('删除目录时必须显式设为 true，默认 false'),
  actor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional actor handle for advisory board path-lock verification'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role (readonly actors are blocked from deleting)',
  ),
  boardId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional target board ID (required when multiple boards are active)'),
};

export interface DeletePathResult {
  readonly project: string;
  readonly path: string;
  readonly deleted: true;
}

export const deletePathTool: CodingMcpToolDescriptor = {
  name: 'delete_path',
  description: '删除项目沙箱内的指定文件或目录（禁止删除根目录，需开启 deleteMove 权限）',
  inputSchema: DELETE_PATH_SCHEMA,
  async execute(rawArgs, ctx): Promise<DeletePathResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawPath = readOptionalStringArg(rawArgs, 'path') ?? '';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'delete_path',
        targetSummary: rawPath,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(DELETE_PATH_SCHEMA, rawArgs);
        assertWritableBoardActor(args.actor, args.actorRole);
        const project = ctx.projectService.assertAccess(args.project, 'deleteMove');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const displayPath = formatRelativePath(resolved.relativePath);

        if (displayPath === '.') {
          throw new WmcError('INVALID_ARGUMENT', '禁止删除项目根目录本身');
        }
        ctx.boardService?.assertPathUnlocked(
          project.alias,
          displayPath,
          args.actor,
          args.boardId,
          args.actorRole,
        );

        const recursive = args.recursive === true;
        try {
          const stats = await lstat(resolved.resolvedPath);
          if (stats.isDirectory() && !recursive) {
            throw new WmcError(
              'INVALID_ARGUMENT',
              `删除目录必须指定 recursive: true (${displayPath})`,
            );
          }
          await rm(resolved.resolvedPath, { recursive, force: false });
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        return {
          value: {
            project: project.alias,
            path: displayPath,
            deleted: true,
          },
          resultSummary: `已删除 ${displayPath}`,
        };
      },
    );
  },
};
