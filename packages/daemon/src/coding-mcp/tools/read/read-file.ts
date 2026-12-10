import { readFile, stat } from 'node:fs/promises';
import { WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { formatRelativePath, isBinaryBuffer, mapFsError } from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

export const DEFAULT_MAX_CHARS = 65_536;
export const HARD_MAX_CHARS = 262_144;
const MAX_DISK_FILE_BYTES = 20 * 1024 * 1024;

const READ_FILE_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  path: z.string().min(1).describe('项目内相对文件路径'),
  startLine: z.number().int().min(1).optional().describe('起始行号（从 1 开始，含）'),
  endLine: z.number().int().min(1).optional().describe('结束行号（从 1 开始，含）'),
  maxBytes: z
    .number()
    .int()
    .min(1)
    .max(HARD_MAX_CHARS)
    .optional()
    .describe('最大返回字节数（默认 65536，上限 262144）'),
};

export interface ReadFileResult {
  readonly project: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly totalLines: number;
  readonly truncated: boolean;
  readonly nextStartLine?: number;
  readonly hint?: string;
  readonly content: string;
}

function sliceNumberedLines(
  lines: readonly string[],
  startLine: number,
  endLine: number,
  maxBytes: number,
): { readonly content: string; readonly lastLine: number; readonly truncated: boolean } {
  const formatted: string[] = [];
  let accumulatedBytes = 0;
  let lastLine = startLine - 1;
  let truncated = false;

  for (let lineNo = startLine; lineNo <= endLine; lineNo += 1) {
    const rawLine = lines[lineNo - 1];
    if (rawLine === undefined) {
      break;
    }
    const numbered = `${lineNo}: ${rawLine}`;
    const lineBytes = Buffer.byteLength(numbered, 'utf8') + (formatted.length > 0 ? 1 : 0);

    if (accumulatedBytes + lineBytes > maxBytes) {
      if (formatted.length === 0) {
        // 单行内容就超出字节预算时截断首行，避免返回空串误导调用方
        const clipped = Buffer.from(numbered, 'utf8').subarray(0, maxBytes).toString('utf8');
        formatted.push(clipped);
        lastLine = lineNo;
      }
      truncated = true;
      break;
    }

    formatted.push(numbered);
    accumulatedBytes += lineBytes;
    lastLine = lineNo;
  }

  return {
    content: formatted.join('\n'),
    lastLine,
    truncated,
  };
}

export const readFileTool: CodingMcpToolDescriptor = {
  name: 'read_file',
  description: '读取项目内文本文件内容，返回带 1-based 行号的文本片段（拒绝二进制文件）',
  inputSchema: READ_FILE_SCHEMA,
  async execute(rawArgs, ctx): Promise<ReadFileResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawPath = readOptionalStringArg(rawArgs, 'path') ?? '';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'read_file',
        targetSummary: rawPath,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(READ_FILE_SCHEMA, rawArgs);
        if (
          args.startLine !== undefined &&
          args.endLine !== undefined &&
          args.endLine < args.startLine
        ) {
          throw new WmcError('INVALID_ARGUMENT', 'endLine 不能小于 startLine');
        }

        const project = ctx.projectService.assertAccess(args.project, 'read');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const displayPath = formatRelativePath(resolved.relativePath);

        let buffer: Buffer;
        try {
          const stats = await stat(resolved.resolvedPath);
          if (stats.isDirectory()) {
            throw new WmcError(
              'INVALID_ARGUMENT',
              `目标路径是目录，请使用 list_directory: ${displayPath}`,
            );
          }
          if (stats.size > MAX_DISK_FILE_BYTES) {
            throw new WmcError('INVALID_ARGUMENT', `文件超过 20MB 读取上限: ${displayPath}`);
          }
          buffer = await readFile(resolved.resolvedPath);
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        if (isBinaryBuffer(buffer)) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `检测到二进制文件，无法按文本读取: ${displayPath}`,
          );
        }

        const decoded = buffer.toString('utf8');
        if (decoded.length === 0) {
          return {
            value: {
              project: project.alias,
              path: displayPath,
              startLine: 0,
              endLine: 0,
              totalLines: 0,
              truncated: false,
              content: '',
            },
            resultSummary: '空文件（0 行）',
          };
        }

        const lines = decoded.split(/\r?\n/);
        const totalLines = lines.length;
        const startLine = Math.min(args.startLine ?? 1, totalLines);
        const endLine = Math.min(args.endLine ?? totalLines, totalLines);
        const maxBytes = args.maxBytes ?? DEFAULT_MAX_CHARS;

        const sliced = sliceNumberedLines(lines, startLine, endLine, maxBytes);
        const returnedLines = Math.max(0, sliced.lastLine - startLine + 1);
        const nextStartLine = sliced.truncated ? sliced.lastLine + 1 : undefined;
        const hint =
          sliced.truncated && nextStartLine !== undefined
            ? `输出达 ${maxBytes}B 上限（停于第 ${sliced.lastLine}/${totalLines} 行），请用 startLine=${nextStartLine} 续读或改用 quick_outline/batch_search 定位`
            : undefined;

        return {
          value: {
            project: project.alias,
            path: displayPath,
            startLine,
            endLine: sliced.lastLine,
            totalLines,
            truncated: sliced.truncated,
            ...(nextStartLine !== undefined ? { nextStartLine } : {}),
            ...(hint !== undefined ? { hint } : {}),
            content: sliced.content,
          },
          resultSummary: `读取 ${returnedLines}/${totalLines} 行${sliced.truncated ? ' (已截断，建议分片)' : ''}`,
        };
      },
    );
  },
};
