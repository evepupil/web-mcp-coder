import { lstat, mkdir, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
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

const MOVE_PATH_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  fromPath: z.string().min(1).describe('项目内源相对路径'),
  toPath: z.string().min(1).describe('项目内目标相对路径'),
  actor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional actor handle for advisory board path-lock verification'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role (readonly actors are blocked from moving paths)',
  ),
  boardId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional target board ID (required when multiple boards are active)'),
};

export interface MovePathResult {
  readonly project: string;
  readonly fromPath: string;
  readonly toPath: string;
}

export const movePathTool: CodingMcpToolDescriptor = {
  name: 'move_path',
  description: '在项目沙箱内移动或重命名文件与目录（需开启 deleteMove 权限）',
  inputSchema: MOVE_PATH_SCHEMA,
  async execute(rawArgs, ctx): Promise<MovePathResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawFrom = readOptionalStringArg(rawArgs, 'fromPath') ?? '';
    const rawTo = readOptionalStringArg(rawArgs, 'toPath') ?? '';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'move_path',
        targetSummary: `${rawFrom} -> ${rawTo}`,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(MOVE_PATH_SCHEMA, rawArgs);
        assertWritableBoardActor(args.actor, args.actorRole);
        const project = ctx.projectService.assertAccess(args.project, 'deleteMove');
        const fromResolved = await resolveProjectPath(project.rootPath, args.fromPath);
        const toResolved = await resolveProjectPath(project.rootPath, args.toPath);

        const fromDisplay = formatRelativePath(fromResolved.relativePath);
        const toDisplay = formatRelativePath(toResolved.relativePath);

        if (fromDisplay === '.' || toDisplay === '.') {
          throw new WmcError('INVALID_ARGUMENT', '不允许移动或覆盖项目根目录本身');
        }
        ctx.boardService?.assertPathUnlocked(
          project.alias,
          fromDisplay,
          args.actor,
          args.boardId,
          args.actorRole,
        );
        ctx.boardService?.assertPathUnlocked(
          project.alias,
          toDisplay,
          args.actor,
          args.boardId,
          args.actorRole,
        );

        if (fromResolved.resolvedPath === toResolved.resolvedPath) {
          throw new WmcError('INVALID_ARGUMENT', '源路径与目标路径完全相同');
        }

        try {
          await lstat(fromResolved.resolvedPath);
        } catch (err: unknown) {
          mapFsError(err, fromDisplay);
        }

        try {
          await mkdir(dirname(toResolved.resolvedPath), { recursive: true });
          await rename(fromResolved.resolvedPath, toResolved.resolvedPath);
        } catch (err: unknown) {
          mapFsError(err, toDisplay);
        }

        return {
          value: {
            project: project.alias,
            fromPath: fromDisplay,
            toPath: toDisplay,
          },
          resultSummary: `移动 ${fromDisplay} -> ${toDisplay}`,
        };
      },
    );
  },
};
