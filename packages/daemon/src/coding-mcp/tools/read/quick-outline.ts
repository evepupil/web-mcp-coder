import { readFile, stat } from 'node:fs/promises';
import { WmcError, isWmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import {
  formatRelativePath,
  isBinaryBuffer,
  isNodeErrno,
  mapFsError,
} from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

export const DEFAULT_MAX_CHARS = 32_768;
export const MAX_ALLOWED_CHARS = 65_536;
export const MAX_OUTLINE_SYMBOLS_PER_FILE = 500;
const MAX_OUTLINE_LINE_CHARS = 120;
const MAX_OUTLINE_FILE_BYTES = 2 * 1024 * 1024;

const OUTLINE_PATTERNS: readonly RegExp[] = [
  /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+[a-zA-Z_$][\w$]*/u,
  /^\s*(?:export\s+)?(?:abstract\s+)?(?:class|interface|type|enum)\s+[a-zA-Z_$][\w$]*/u,
  /^\s*export\s+(?:const|let)\s+[a-zA-Z_$][\w$]*/u,
  /^\s*(?:const|let)\s+[a-zA-Z_$][\w$]*\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>/u,
  /^\s*(?:async\s+)?def\s+[a-zA-Z_][\w]*/u,
  /^\s*class\s+[a-zA-Z_][\w]*/u,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s+[a-zA-Z_][\w<>,:]*/u,
  /^\s*func\s+(?:\([^)]+\)\s*)?[a-zA-Z_][\w]*/u,
  /^\s*#{1,4}\s+\S+/u,
];

const WIRE_QUICK_OUTLINE_SCHEMA = {
  project: z.string(),
  paths: z.array(z.string()),
  slices: z.array(z.string()).optional(),
  maxChars: z.number().optional(),
};

const SLICE_ITEM_SCHEMA = z.union([
  z.string().min(3),
  z.object({
    path: z.string().min(1),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
  }),
]);

const QUICK_OUTLINE_SCHEMA = {
  project: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1).max(30),
  slices: z.array(SLICE_ITEM_SCHEMA).max(16).optional(),
  maxChars: z.number().int().min(500).max(MAX_ALLOWED_CHARS).optional(),
};

function parseSliceSpec(raw: z.infer<typeof SLICE_ITEM_SCHEMA>): {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
} {
  if (typeof raw !== 'string') {
    return raw;
  }
  const match = /^(.+):(\d+)-(\d+)$/u.exec(raw.trim());
  if (
    match === null ||
    match[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined
  ) {
    throw new WmcError('INVALID_ARGUMENT', `切片格式无效 "${raw}"，应为 "path:startLine-endLine"`);
  }
  return {
    path: match[1].trim(),
    startLine: Number.parseInt(match[2], 10),
    endLine: Number.parseInt(match[3], 10),
  };
}

export interface OutlineEntry {
  readonly line: number;
  readonly text: string;
}

export interface FileOutlineItem {
  readonly path: string;
  readonly ok: boolean;
  readonly totalLines?: number;
  readonly symbols: readonly OutlineEntry[];
  readonly error?: string;
}

export interface FileSliceItem {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly ok?: boolean;
  readonly content: string;
  readonly error?: string;
}

export interface QuickOutlineResult {
  readonly project: string;
  readonly outlines: readonly FileOutlineItem[];
  readonly slices: readonly FileSliceItem[];
  readonly truncated: boolean;
}

/**
 * 极简轻量多语言正则大纲提取（拒绝重型 AST），仅抽取函数/类/接口/导出/标题/YAML-JSON 顶层键名。
 */
export function extractLightweightOutline(content: string, pathHint = ''): OutlineEntry[] {
  const lines = content.split(/\r?\n/u);
  const lowerPath = pathHint.toLowerCase();
  const isDataConfig =
    lowerPath.endsWith('.json') || lowerPath.endsWith('.yaml') || lowerPath.endsWith('.yml');
  const symbols: OutlineEntry[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined || line.trim().length === 0) {
      continue;
    }

    let matched = false;
    if (isDataConfig) {
      matched =
        /^\s{0,2}"?[a-zA-Z0-9_.-]+"?\s*:/u.test(line) || /^\s*-\s+[a-zA-Z0-9_.-]+\s*:/u.test(line);
    } else {
      matched = OUTLINE_PATTERNS.some((re) => re.test(line));
    }

    if (!matched) {
      continue;
    }

    const trimmed = line.trim().replace(/\{$/u, '').trim();
    const compact =
      trimmed.length > MAX_OUTLINE_LINE_CHARS
        ? `${trimmed.slice(0, MAX_OUTLINE_LINE_CHARS)}...`
        : trimmed;
    symbols.push({ line: i + 1, text: compact });
    if (symbols.length >= MAX_OUTLINE_SYMBOLS_PER_FILE) {
      break;
    }
  }

  return symbols;
}

async function readTextLinesChecked(
  absPath: string,
  displayPath: string,
): Promise<readonly string[]> {
  let buf: Buffer;
  try {
    const stats = await stat(absPath);
    if (stats.isDirectory()) {
      throw new WmcError('INVALID_ARGUMENT', `目标路径是目录: ${displayPath}`);
    }
    if (stats.size > MAX_OUTLINE_FILE_BYTES) {
      throw new WmcError('INVALID_ARGUMENT', `文件超过 2MB 大纲上限: ${displayPath}`);
    }
    buf = await readFile(absPath);
  } catch (err: unknown) {
    mapFsError(err, displayPath);
  }

  if (isBinaryBuffer(buf)) {
    throw new WmcError('INVALID_ARGUMENT', `检测到二进制文件，跳过文本读取: ${displayPath}`);
  }
  return buf.toString('utf8').split(/\r?\n/u);
}

function formatOutlinePathError(err: unknown): string {
  if (
    (isWmcError(err) && err.code === 'FILE_NOT_FOUND') ||
    isNodeErrno(err, 'ENOENT') ||
    isNodeErrno(err, 'ENOTDIR')
  ) {
    return 'ENOENT';
  }
  if (isWmcError(err)) {
    return `${err.code}: ${err.message}`;
  }
  return err instanceof Error ? err.message : String(err);
}

export const quickOutlineTool: CodingMcpToolDescriptor = {
  name: 'quick_outline',
  description: 'Batch outline & line slices',
  inputSchema: WIRE_QUICK_OUTLINE_SCHEMA,
  async execute(rawArgs, ctx): Promise<QuickOutlineResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'quick_outline',
        targetSummary: rawProject ?? 'quick_outline',
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(QUICK_OUTLINE_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'read');
        let remainingChars = args.maxChars ?? DEFAULT_MAX_CHARS;
        let truncated = false;

        const fileCache = new Map<string, readonly string[]>();
        const loadLines = async (
          relInput: string,
        ): Promise<{
          readonly displayPath: string;
          readonly lines: readonly string[];
        }> => {
          const resolved = await resolveProjectPath(project.rootPath, relInput);
          const displayPath = formatRelativePath(resolved.relativePath);
          const cached = fileCache.get(displayPath);
          if (cached !== undefined) {
            return { displayPath, lines: cached };
          }
          const lines = await readTextLinesChecked(resolved.resolvedPath, displayPath);
          fileCache.set(displayPath, lines);
          return { displayPath, lines };
        };

        const outlines: FileOutlineItem[] = [];
        for (const pathArg of args.paths) {
          if (remainingChars <= 100) {
            truncated = true;
            break;
          }
          try {
            const { displayPath, lines } = await loadLines(pathArg);
            const allSymbols = extractLightweightOutline(lines.join('\n'), displayPath);
            const keptSymbols: OutlineEntry[] = [];
            remainingChars -= displayPath.length + 48;
            for (const sym of allSymbols) {
              const cost = sym.text.length + 18;
              if (remainingChars < cost) {
                truncated = true;
                break;
              }
              keptSymbols.push(sym);
              remainingChars -= cost;
            }
            outlines.push({
              path: displayPath,
              ok: true,
              totalLines: lines.length,
              symbols: keptSymbols,
            });
          } catch (err: unknown) {
            const failPath = formatRelativePath(pathArg);
            const errMsg = formatOutlinePathError(err);
            remainingChars -= failPath.length + errMsg.length + 48;
            outlines.push({
              path: failPath,
              ok: false,
              error: errMsg,
              symbols: [],
            });
          }
        }

        const slices: FileSliceItem[] = [];
        for (const rawSlice of args.slices ?? []) {
          const sliceReq = parseSliceSpec(rawSlice);
          if (sliceReq.endLine < sliceReq.startLine) {
            throw new WmcError('INVALID_ARGUMENT', 'endLine 不能小于 startLine');
          }
          if (remainingChars <= 80) {
            truncated = true;
            break;
          }
          try {
            const { displayPath, lines } = await loadLines(sliceReq.path);
            const start = Math.min(sliceReq.startLine, lines.length);
            const end = Math.min(sliceReq.endLine, lines.length);
            const rendered: string[] = [];
            let lastLine = start - 1;
            for (let lineNo = start; lineNo <= end; lineNo += 1) {
              const formatted = `${lineNo}: ${lines[lineNo - 1] ?? ''}`;
              if (remainingChars < formatted.length + 2) {
                truncated = true;
                break;
              }
              rendered.push(formatted);
              remainingChars -= formatted.length + 1;
              lastLine = lineNo;
            }
            slices.push({
              path: displayPath,
              startLine: start,
              endLine: lastLine,
              ok: true,
              content: rendered.join('\n'),
            });
          } catch (err: unknown) {
            const failPath = formatRelativePath(sliceReq.path);
            const errMsg = formatOutlinePathError(err);
            remainingChars -= failPath.length + errMsg.length + 48;
            slices.push({
              path: failPath,
              startLine: sliceReq.startLine,
              endLine: sliceReq.endLine,
              ok: false,
              error: errMsg,
              content: '',
            });
          }
        }

        return {
          value: {
            project: project.alias,
            outlines,
            slices,
            truncated,
          },
          resultSummary: `提取 ${outlines.length} 个文件大纲与 ${slices.length} 个切片${truncated ? ' (已限流)' : ''}`,
        };
      },
    );
  },
};
