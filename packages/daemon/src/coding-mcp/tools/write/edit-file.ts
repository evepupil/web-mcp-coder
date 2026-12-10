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
  isBinaryBuffer,
  mapFsError,
} from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';
import { applyExactEdits, buildUnifiedDiff } from './patch.js';

const TEXT_EDIT_SCHEMA = z.object({
  oldText: z.string().min(1).describe('需要精确匹配的原文片段'),
  newText: z.string().describe('替换后的文本内容'),
  replaceAll: z.boolean().optional().describe('是否替换全部匹配项，默认 false（要求唯一匹配）'),
});

const EDIT_FILE_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  path: z.string().min(1).describe('项目内相对文件路径'),
  edits: z.array(TEXT_EDIT_SCHEMA).min(1).describe('按顺序执行的精确替换列表'),
  actor: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional actor handle for advisory board path-lock verification'),
  actorRole: BoardActorRoleSchema.optional().describe(
    'Optional actor permission role (readonly actors are blocked from editing)',
  ),
  boardId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe('Optional target board ID (required when multiple boards are active)'),
};

export interface EditFileResult {
  readonly project: string;
  readonly path: string;
  readonly replacements: number;
  readonly diff: string;
}

export const editFileTool: CodingMcpToolDescriptor = {
  name: 'edit_file',
  description: '对项目内文本文件执行顺序精确局部替换，原子落盘并返回统一 Diff',
  inputSchema: EDIT_FILE_SCHEMA,
  async execute(rawArgs, ctx): Promise<EditFileResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawPath = readOptionalStringArg(rawArgs, 'path') ?? '';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'edit_file',
        targetSummary: rawPath,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(EDIT_FILE_SCHEMA, rawArgs);
        assertWritableBoardActor(args.actor, args.actorRole);
        const project = ctx.projectService.assertAccess(args.project, 'write');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const displayPath = formatRelativePath(resolved.relativePath);
        ctx.boardService?.assertPathUnlocked(
          project.alias,
          displayPath,
          args.actor,
          args.boardId,
          args.actorRole,
        );

        let buffer: Buffer;
        try {
          const stats = await stat(resolved.resolvedPath);
          if (stats.isDirectory()) {
            throw new WmcError('INVALID_ARGUMENT', `目标路径是目录，无法编辑: ${displayPath}`);
          }
          buffer = await readFile(resolved.resolvedPath);
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        if (isBinaryBuffer(buffer)) {
          throw new WmcError('INVALID_ARGUMENT', `检测到二进制文件，拒绝文本替换: ${displayPath}`);
        }

        const before = buffer.toString('utf8');
        const applied = applyExactEdits(before, args.edits);
        const diffText = buildUnifiedDiff(displayPath, before, applied.content);

        try {
          await atomicWriteFile(resolved.resolvedPath, applied.content);
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        return {
          value: {
            project: project.alias,
            path: displayPath,
            replacements: applied.replacements,
            diff: diffText,
          },
          resultSummary: `编辑 ${displayPath}，完成 ${applied.replacements} 处替换`,
          diffText: diffText.length > 0 ? diffText : null,
        };
      },
    );
  },
};
