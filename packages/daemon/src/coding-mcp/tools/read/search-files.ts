import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import {
  IGNORED_DIR_SET,
  compileGlobMatcher,
  formatRelativePath,
  isBinaryBuffer,
  mapFsError,
} from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

const DEFAULT_MAX_RESULTS = 50;
const MAX_ALLOWED_RESULTS = 200;
const MAX_SEARCHABLE_FILE_BYTES = 1024 * 1024;
const MAX_LINE_PREVIEW_CHARS = 500;

const SEARCH_FILES_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  query: z.string().min(1).describe('搜索关键词或正则表达式'),
  path: z.string().optional().describe('限定搜索的相对目录或文件路径，默认项目根目录'),
  isRegex: z.boolean().optional().describe('是否将 query 按正则表达式解析，默认 false'),
  filePattern: z.string().optional().describe('文件名或路径通配模式，例如 *.ts 或 src/**/*.tsx'),
  caseSensitive: z.boolean().optional().describe('是否区分大小写，默认 false'),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(MAX_ALLOWED_RESULTS)
    .optional()
    .describe('最大匹配条数（默认 50，上限 200）'),
};

export interface SearchMatchItem {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface SearchFilesResult {
  readonly project: string;
  readonly query: string;
  readonly matches: readonly SearchMatchItem[];
  readonly totalMatches: number;
  readonly truncated: boolean;
}

interface SearchContext {
  readonly lineMatches: (line: string) => boolean;
  readonly fileMatches: ((relativePath: string) => boolean) | null;
  readonly maxResults: number;
  readonly matches: SearchMatchItem[];
  truncated: boolean;
}

function createLineMatcher(
  query: string,
  isRegex: boolean,
  caseSensitive: boolean,
): (line: string) => boolean {
  if (isRegex) {
    try {
      const regex = new RegExp(query, caseSensitive ? '' : 'i');
      return (line: string): boolean => regex.test(line);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      throw new WmcError('INVALID_ARGUMENT', `无效正则表达式: ${message}`, { cause: err });
    }
  }

  if (caseSensitive) {
    return (line: string): boolean => line.includes(query);
  }

  const lowerQuery = query.toLowerCase();
  return (line: string): boolean => line.toLowerCase().includes(lowerQuery);
}

async function searchSingleFile(
  absFilePath: string,
  relFilePath: string,
  searchCtx: SearchContext,
): Promise<void> {
  if (searchCtx.fileMatches !== null && !searchCtx.fileMatches(relFilePath)) {
    return;
  }

  let fileSize = 0;
  try {
    const fileStats = await stat(absFilePath);
    if (!fileStats.isFile()) {
      return;
    }
    fileSize = fileStats.size;
  } catch {
    return;
  }

  if (fileSize === 0 || fileSize > MAX_SEARCHABLE_FILE_BYTES) {
    return;
  }

  let buffer: Buffer;
  try {
    buffer = await readFile(absFilePath);
  } catch {
    return;
  }

  if (isBinaryBuffer(buffer)) {
    return;
  }

  const lines = buffer.toString('utf8').split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx];
    if (lineText === undefined || !searchCtx.lineMatches(lineText)) {
      continue;
    }

    if (searchCtx.matches.length >= searchCtx.maxResults) {
      searchCtx.truncated = true;
      return;
    }

    const preview =
      lineText.length > MAX_LINE_PREVIEW_CHARS
        ? `${lineText.slice(0, MAX_LINE_PREVIEW_CHARS)}...`
        : lineText;

    searchCtx.matches.push({
      path: relFilePath,
      line: idx + 1,
      text: preview,
    });
  }
}

async function walkAndSearch(
  absDir: string,
  relPrefix: string,
  searchCtx: SearchContext,
): Promise<void> {
  const dirents = await readdir(absDir, { withFileTypes: true });
  dirents.sort((a, b) => a.name.localeCompare(b.name));

  for (const dirent of dirents) {
    if (searchCtx.truncated) {
      return;
    }

    if (dirent.isSymbolicLink()) {
      continue;
    }

    if (dirent.isDirectory()) {
      if (IGNORED_DIR_SET.has(dirent.name)) {
        continue;
      }
      const nextRel = relPrefix === '.' ? dirent.name : `${relPrefix}/${dirent.name}`;
      await walkAndSearch(join(absDir, dirent.name), nextRel, searchCtx);
      continue;
    }

    if (dirent.isFile()) {
      const fileRel = relPrefix === '.' ? dirent.name : `${relPrefix}/${dirent.name}`;
      await searchSingleFile(join(absDir, dirent.name), fileRel, searchCtx);
    }
  }
}

export const searchFilesTool: CodingMcpToolDescriptor = {
  name: 'search_files',
  description: '在项目内按关键词或正则检索文本行，自动跳过忽略目录、二进制及超过 1MB 的大文件',
  inputSchema: SEARCH_FILES_SCHEMA,
  async execute(rawArgs, ctx): Promise<SearchFilesResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawQuery = readOptionalStringArg(rawArgs, 'query') ?? '';
    const rawPath = readOptionalStringArg(rawArgs, 'path');
    const targetSummary = rawPath !== null ? `${rawQuery} @ ${rawPath}` : rawQuery;

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'search_files',
        targetSummary,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(SEARCH_FILES_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'read');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const displayPath = formatRelativePath(resolved.relativePath);

        const lineMatches = createLineMatcher(
          args.query,
          args.isRegex === true,
          args.caseSensitive === true,
        );
        const fileMatches =
          args.filePattern !== undefined ? compileGlobMatcher(args.filePattern) : null;

        const searchCtx: SearchContext = {
          lineMatches,
          fileMatches,
          maxResults: args.maxResults ?? DEFAULT_MAX_RESULTS,
          matches: [],
          truncated: false,
        };

        try {
          const targetStats = await stat(resolved.resolvedPath);
          if (targetStats.isDirectory()) {
            await walkAndSearch(resolved.resolvedPath, displayPath, searchCtx);
          } else {
            await searchSingleFile(resolved.resolvedPath, displayPath, searchCtx);
          }
        } catch (err: unknown) {
          mapFsError(err, displayPath);
        }

        return {
          value: {
            project: project.alias,
            query: args.query,
            matches: searchCtx.matches,
            totalMatches: searchCtx.matches.length,
            truncated: searchCtx.truncated,
          },
          resultSummary: `命中 ${searchCtx.matches.length} 处${searchCtx.truncated ? ' (已截断)' : ''}`,
        };
      },
    );
  },
};
