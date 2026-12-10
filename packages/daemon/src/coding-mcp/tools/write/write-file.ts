import { readFile, stat } from 'node:fs/promises';
import { BoardActorRoleSchema, WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import {
  assertWritableBoardActor,
  parseToolArgs,
  readOptionalStringArg,
} from '../../helpers/args.js';
import {
  atomicWriteFile,
  formatRelativePath,
  isNodeErrno,
  mapFsError,
} from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';
import { buildUnifiedDiff } from './patch.js';

const WRITE_FILE_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  path: z.string().min(1).describe('项目内相对文件路径'),
  content: z.string().describe('要写入的完整文本内容'),
  actor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional actor handle for advisory board path-lock verification'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role (readonly actors are blocked from writing)',
  ),
  boardId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional target board ID (required when multiple boards are active)'),
};

export interface WriteFileResult {
  readonly project: string;
  readonly path: string;
  readonly created: boolean;
  readonly bytesWritten: number;
}

export const writeFileTool: CodingMcpToolDescriptor = {
  name: 'write_file',
  description: '新建或整文件原子覆写项目内文本文件，自动创建父目录并记录统一 Diff',
  inputSchema: WRITE_FILE_SCHEMA,
  async execute(rawArgs, ctx): Promise<WriteFileResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawPath = readOptionalStringArg(rawArgs, 'path') ?? '';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'write_file',
        targetSummary: rawPath,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(WRITE_FILE_SCHEMA, rawArgs);
        assertWritableBoardActor(args.actor, args.actorRole);
        const project = ctx.projectService.assertAccess(args.project, 'write');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const displayPath = formatRelativePath(resolved.relativePath);

        if (displayPath === '.') {
          throw new WmcError('INVALID_ARGUMENT', '不能将文件内容写入项目根目录本身');
        }
        ctx.boardService?.assertPathUnlocked(
          project.alias,
          displayPath,
          args.actor,
          args.boardId,
          args.actorRole,
        );

        let existed = false;
        let previousContent = '';
        try {
          const stats = await stat(resolved.resolvedPath);
          if (stats.isDirectory()) {
            throw new WmcError('INVALID_ARGUMENT', `目标路径已存在且是目录: ${displayPath}`);
          }
          existed = true;
          previousContent = await readFile(resolved.resolvedPath, 'utf8');
        } catch (err: unknown) {
          if (!isNodeErrno(err, 'ENOENT')) {
            mapFsError(err, displayPath);
          }
        }

        const diffText = buildUnifiedDiff(displayPath, previousContent, args.content);

        try {
          await atomicWriteFile(resolved.resolvedPath, args.content);
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        const bytesWritten = Buffer.byteLength(args.content, 'utf8');
        const actionLabel = existed ? '覆写' : '新建';

        return {
          value: {
            project: project.alias,
            path: displayPath,
            created: !existed,
            bytesWritten,
          },
          resultSummary: `${actionLabel} ${displayPath} (${bytesWritten} bytes)`,
          diffText: diffText.length > 0 ? diffText : null,
        };
      },
    );
  },
};
