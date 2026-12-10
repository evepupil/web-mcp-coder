import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { IGNORED_DIRECTORY_NAMES, WmcError, isWmcError } from '@wmc/shared';
import { z } from 'zod';
import { type ResolvedSandboxPath, resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import {
  IGNORED_DIR_SET,
  compileGlobMatcher,
  formatRelativePath,
  isBinaryBuffer,
  isNodeErrno,
} from '../../helpers/fs-utils.js';
import { sliceUtf8Prefix } from '../../helpers/text-output.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

export const DEFAULT_MAX_CHARS = 32_768;
export const MAX_ALLOWED_CHARS = 65_536;
export const MIN_WATER_FILL_QUOTA = 3_072;
const DEFAULT_MAX_RESULTS_PER_QUERY = 200;
const MAX_SEARCHABLE_FILE_BYTES = 1024 * 1024;
const MAX_LINE_PREVIEW_CHARS = 320;
const EXEC_TIMEOUT_MS = 15_000;
const EXEC_MAX_BUFFER = 2 * 1024 * 1024;

const ALLOWED_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'branch',
  'rev-parse',
  'ls-files',
]);

const FORBIDDEN_GIT_FLAGS = [
  '--exec',
  '--upload-pack',
  '--receive-pack',
  '--output',
  '--ext-diff',
  '--textconv',
  '--git-dir',
  '--work-tree',
  '--paginate',
  '-c',
  '-O',
];

const WIRE_BATCH_SEARCH_SCHEMA = {
  project: z.string(),
  queries: z.array(
    z.object({
      type: z.enum(['text', 'regex', 'glob', 'git']),
      pattern: z.string(),
      path: z.string().optional(),
      glob: z.string().optional(),
      mode: z.enum(['content', 'files', 'count']).optional(),
      caseSensitive: z.boolean().optional(),
      maxResults: z.number().optional(),
    }),
  ),
  maxChars: z.number().optional(),
};

const BATCH_QUERY_ITEM_SCHEMA = z.object({
  type: z.enum(['text', 'regex', 'glob', 'git']),
  pattern: z.string().min(1),
  path: z.string().optional(),
  glob: z.string().optional(),
  mode: z.enum(['content', 'files', 'count']).optional(),
  caseSensitive: z.boolean().optional(),
  maxResults: z.number().int().min(1).max(500).optional(),
});

const BATCH_SEARCH_SCHEMA = {
  project: z.string().min(1),
  queries: z.array(BATCH_QUERY_ITEM_SCHEMA).min(1).max(16),
  maxChars: z.number().int().min(500).max(MAX_ALLOWED_CHARS).optional(),
};

type BatchQueryItem = z.infer<typeof BATCH_QUERY_ITEM_SCHEMA>;

export interface BatchQueryOutcome {
  readonly index: number;
  readonly type: BatchQueryItem['type'];
  readonly pattern: string;
  readonly engine?: 'rg' | 'node' | 'git';
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly items?: readonly string[];
  readonly output?: string;
  readonly error?: string;
}

export interface BatchSearchResult {
  readonly project: string;
  readonly results: readonly BatchQueryOutcome[];
  readonly truncated: boolean;
}

let cachedRgPath: string | null | undefined;

function execFileCapture(
  bin: string,
  args: readonly string[],
  cwd: string,
  allowExitOne = false,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...args],
      {
        cwd,
        timeout: EXEC_TIMEOUT_MS,
        maxBuffer: EXEC_MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const errno = error as NodeJS.ErrnoException;
          const numericCode = typeof errno.code === 'number' ? errno.code : null;
          if (allowExitOne && numericCode === 1) {
            resolve({ exitCode: 1, stdout: stdout ?? '', stderr: stderr ?? '' });
            return;
          }
          reject(error);
          return;
        }
        resolve({ exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

/**
 * 自动探测本机可用的 ripgrep 可执行文件路径（结果缓存）；找不到时返回 null 触发 Node 平滑降级。
 */
export async function resolveRipgrepBinary(): Promise<string | null> {
  if (cachedRgPath !== undefined) {
    return cachedRgPath;
  }

  const candidates: string[] = [];
  const envRg = process.env.WMC_RG_PATH?.trim();
  if (envRg !== undefined && envRg.length > 0) {
    candidates.push(envRg);
  }
  candidates.push('rg');

  for (const candidate of candidates) {
    if (candidate !== 'rg' && !existsSync(candidate)) {
      continue;
    }
    try {
      const check = await execFileCapture(candidate, ['--version'], process.cwd());
      if (check.exitCode === 0) {
        cachedRgPath = candidate;
        return cachedRgPath;
      }
    } catch {
      // 探测下一候选路径
    }
  }

  cachedRgPath = null;
  return null;
}

/**
 * 解析并校验只读 Git 子命令参数列表（无 shell 拼装，严禁危险选项或路径越界）。
 */
export function parseReadOnlyGitArgs(rawCommand: string): string[] {
  const trimmed = rawCommand.trim();
  if (trimmed.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', 'git 查询不能为空');
  }
  if (/[;&|`$><\r\n]/u.test(trimmed)) {
    throw new WmcError('PERMISSION_DENIED', 'git 查询包含禁止的 Shell 元字符');
  }

  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === undefined) {
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (quote !== null) {
    throw new WmcError('INVALID_ARGUMENT', 'git 查询引号未闭合');
  }
  if (current.length > 0) {
    tokens.push(current);
  }

  if (tokens[0] === 'git') {
    tokens.shift();
  }
  const subcommand = tokens[0];
  if (subcommand === undefined || !ALLOWED_GIT_SUBCOMMANDS.has(subcommand)) {
    throw new WmcError(
      'PERMISSION_DENIED',
      `git 仅允许只读子命令 (${[...ALLOWED_GIT_SUBCOMMANDS].join('/')})`,
    );
  }

  for (const token of tokens) {
    const lower = token.toLowerCase();
    for (const forbidden of FORBIDDEN_GIT_FLAGS) {
      if (lower === forbidden || lower.startsWith(`${forbidden}=`)) {
        throw new WmcError('PERMISSION_DENIED', `git 禁止使用危险选项: ${token}`);
      }
    }
    if (token.includes('..') && (token.includes('/') || token.includes('\\'))) {
      throw new WmcError('PERMISSION_DENIED', `git 禁止父级路径引用: ${token}`);
    }
  }

  return tokens;
}

async function runRgSearch(
  rgBin: string,
  projectRealRoot: string,
  relTargetPath: string,
  query: BatchQueryItem,
): Promise<BatchQueryOutcome | null> {
  const mode = query.mode ?? 'content';
  const maxResults = query.maxResults ?? DEFAULT_MAX_RESULTS_PER_QUERY;
  const args: string[] = ['--no-heading', '--color', 'never', '--max-filesize', '1M'];

  if (query.type === 'text') {
    args.push('--fixed-strings');
  }
  if (query.caseSensitive !== true) {
    args.push('--ignore-case');
  } else {
    args.push('--case-sensitive');
  }
  for (const ignored of IGNORED_DIRECTORY_NAMES) {
    args.push('--glob', `!**/${ignored}/**`);
  }
  if (query.glob !== undefined && query.glob.trim().length > 0) {
    args.push('--glob', query.glob.trim());
  }

  if (mode === 'files') {
    args.push('--files-with-matches');
  } else if (mode === 'count') {
    args.push('--count');
  } else {
    args.push('--line-number', '--max-count', String(maxResults));
  }

  args.push('--', query.pattern, relTargetPath);

  let capture: { readonly exitCode: number; readonly stdout: string; readonly stderr: string };
  try {
    capture = await execFileCapture(rgBin, args, projectRealRoot, true);
  } catch {
    return null;
  }

  const rawLines = capture.stdout
    .split(/\r?\n/u)
    .map((line) => line.replaceAll('\\', '/').trimEnd())
    .filter((line) => line.length > 0);
  const items = rawLines
    .slice(0, maxResults)
    .map((line) =>
      line.length > MAX_LINE_PREVIEW_CHARS ? `${line.slice(0, MAX_LINE_PREVIEW_CHARS)}...` : line,
    );

  return {
    index: 0,
    type: query.type,
    pattern: query.pattern,
    engine: 'rg',
    totalMatches: rawLines.length,
    truncated: rawLines.length > maxResults,
    items,
  };
}

async function walkProjectFiles(
  absDir: string,
  relPrefix: string,
  fileMatcher: ((relPath: string) => boolean) | null,
  out: { absPath: string; relPath: string }[],
  limit = 4_000,
): Promise<void> {
  if (out.length >= limit) {
    return;
  }
  const dirents = await readdir(absDir, { withFileTypes: true });
  dirents.sort((a, b) => a.name.localeCompare(b.name));
  for (const dirent of dirents) {
    if (out.length >= limit) {
      return;
    }
    if (dirent.isSymbolicLink()) {
      continue;
    }
    const nextRel = relPrefix === '.' ? dirent.name : `${relPrefix}/${dirent.name}`;
    if (dirent.isDirectory()) {
      if (!IGNORED_DIR_SET.has(dirent.name)) {
        await walkProjectFiles(join(absDir, dirent.name), nextRel, fileMatcher, out, limit);
      }
      continue;
    }
    if (dirent.isFile() && (fileMatcher === null || fileMatcher(nextRel))) {
      out.push({ absPath: join(absDir, dirent.name), relPath: nextRel });
    }
  }
}

async function runNodeSearch(
  absTarget: string,
  relTarget: string,
  isTargetDirectory: boolean,
  query: BatchQueryItem,
): Promise<BatchQueryOutcome> {
  const mode = query.mode ?? 'content';
  const maxResults = query.maxResults ?? DEFAULT_MAX_RESULTS_PER_QUERY;
  const globMatcher =
    query.type === 'glob'
      ? compileGlobMatcher(query.pattern)
      : query.glob !== undefined && query.glob.trim().length > 0
        ? compileGlobMatcher(query.glob)
        : null;

  const files: { absPath: string; relPath: string }[] = [];
  if (isTargetDirectory) {
    await walkProjectFiles(absTarget, relTarget, globMatcher, files);
  } else if (globMatcher === null || globMatcher(relTarget)) {
    files.push({ absPath: absTarget, relPath: relTarget });
  }

  if (query.type === 'glob') {
    const items = files.slice(0, maxResults).map((f) => f.relPath);
    return {
      index: 0,
      type: 'glob',
      pattern: query.pattern,
      engine: 'node',
      totalMatches: files.length,
      truncated: files.length > maxResults,
      items,
    };
  }

  let matcher: (line: string) => boolean;
  if (query.type === 'regex') {
    const re = new RegExp(query.pattern, query.caseSensitive === true ? '' : 'i');
    matcher = (line) => re.test(line);
  } else if (query.caseSensitive === true) {
    matcher = (line) => line.includes(query.pattern);
  } else {
    const lower = query.pattern.toLowerCase();
    matcher = (line) => line.toLowerCase().includes(lower);
  }

  const items: string[] = [];
  let truncated = false;
  for (const file of files) {
    if (items.length >= maxResults) {
      truncated = true;
      break;
    }
    const fStats = await stat(file.absPath).catch(() => null);
    if (fStats === null || fStats.size === 0 || fStats.size > MAX_SEARCHABLE_FILE_BYTES) {
      continue;
    }
    const buf = await readFile(file.absPath).catch(() => null);
    if (buf === null || isBinaryBuffer(buf)) {
      continue;
    }
    const lines = buf.toString('utf8').split(/\r?\n/u);
    let fileCount = 0;
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
      const line = lines[lineIdx];
      if (line === undefined || !matcher(line)) {
        continue;
      }
      fileCount += 1;
      if (mode === 'content') {
        if (items.length >= maxResults) {
          truncated = true;
          break;
        }
        const preview =
          line.length > MAX_LINE_PREVIEW_CHARS
            ? `${line.slice(0, MAX_LINE_PREVIEW_CHARS)}...`
            : line;
        items.push(`${file.relPath}:${lineIdx + 1}:${preview}`);
      } else if (mode === 'files') {
        items.push(file.relPath);
        break;
      }
    }
    if (mode === 'count' && fileCount > 0) {
      items.push(`${file.relPath}:${fileCount}`);
    }
  }

  return {
    index: 0,
    type: query.type,
    pattern: query.pattern,
    engine: 'node',
    totalMatches: items.length,
    truncated,
    items,
  };
}

function isMissingPathError(err: unknown): boolean {
  if (isNodeErrno(err, 'ENOENT') || isNodeErrno(err, 'ENOTDIR')) {
    return true;
  }
  if (isWmcError(err)) {
    if (err.code === 'FILE_NOT_FOUND') {
      return true;
    }
    // 当目标路径穿越一个已存在文件（例如 src/a.ts/sub）时，realpath 会报 ENOTDIR/INVALID_ARGUMENT
    if (
      err.cause !== undefined &&
      (isNodeErrno(err.cause, 'ENOENT') || isNodeErrno(err.cause, 'ENOTDIR'))
    ) {
      return true;
    }
  }
  return false;
}

async function resolveExistingQueryTarget(
  projectRoot: string,
  rawPath: string | undefined,
): Promise<{ readonly resolved: ResolvedSandboxPath; readonly isDirectory: boolean } | null> {
  let resolved: ResolvedSandboxPath;
  try {
    resolved = await resolveProjectPath(projectRoot, rawPath);
  } catch (err: unknown) {
    if (isMissingPathError(err)) {
      return null;
    }
    throw err;
  }

  try {
    const targetStats = await stat(resolved.resolvedPath);
    return { resolved, isDirectory: targetStats.isDirectory() };
  } catch (err: unknown) {
    if (isMissingPathError(err)) {
      return null;
    }
    throw err;
  }
}

function computeOutcomeDemandBytes(outcome: BatchQueryOutcome): number {
  if (outcome.output !== undefined) {
    return Buffer.byteLength(outcome.output, 'utf8');
  }
  let total = 0;
  for (const item of outcome.items ?? []) {
    total += Buffer.byteLength(item, 'utf8') + 4;
  }
  return total;
}

function materializeOutcomeWithQuota(
  outcome: BatchQueryOutcome,
  quotaBytes: number,
): {
  readonly outcome: BatchQueryOutcome;
  readonly usedBytes: number;
  readonly clippedByBudget: boolean;
} {
  if (outcome.output !== undefined) {
    const fullBytes = Buffer.byteLength(outcome.output, 'utf8');
    if (fullBytes <= quotaBytes) {
      return { outcome, usedBytes: fullBytes, clippedByBudget: false };
    }
    const clipped = sliceUtf8Prefix(outcome.output, Math.max(0, quotaBytes));
    return {
      outcome: {
        ...outcome,
        truncated: true,
        output: clipped,
      },
      usedBytes: Buffer.byteLength(clipped, 'utf8'),
      clippedByBudget: true,
    };
  }

  const sourceItems = outcome.items ?? [];
  const keptItems: string[] = [];
  let usedBytes = 0;
  let clippedByBudget = false;

  for (const item of sourceItems) {
    const cost = Buffer.byteLength(item, 'utf8') + 4;
    if (usedBytes + cost > quotaBytes) {
      if (keptItems.length === 0 && quotaBytes >= 16) {
        const clippedItem = `${sliceUtf8Prefix(item, Math.max(8, quotaBytes - 7))}...`;
        keptItems.push(clippedItem);
        usedBytes += Buffer.byteLength(clippedItem, 'utf8') + 4;
      }
      clippedByBudget = true;
      break;
    }
    keptItems.push(item);
    usedBytes += cost;
  }

  return {
    outcome: {
      ...outcome,
      truncated: outcome.truncated || clippedByBudget,
      items: keptItems,
    },
    usedBytes,
    clippedByBudget,
  };
}

/**
 * 两阶段水填充（Two-Phase Water-Filling）公平预算分配：
 * 1) 仅对无 error 的有效查询参与预算分配；
 * 2) 第一阶段分配保底额度 minQuota，短查询未用完额度释放至公共池；
 * 3) 第二阶段按各溢出查询超出保底的需求比例二次分配公共池，彻底消除饥饿且零预算浪费。
 */
export function capResultsByChars(
  results: readonly BatchQueryOutcome[],
  maxChars: number,
): { readonly results: BatchQueryOutcome[]; readonly truncated: boolean } {
  let envelopeBytes = 48;
  const validIndices: number[] = [];

  for (let i = 0; i < results.length; i += 1) {
    const item = results[i];
    if (item === undefined) {
      continue;
    }
    envelopeBytes +=
      72 +
      Buffer.byteLength(item.pattern, 'utf8') +
      (item.error !== undefined ? Buffer.byteLength(item.error, 'utf8') + 16 : 0);
    if (item.error === undefined) {
      validIndices.push(i);
    }
  }

  const validCount = validIndices.length;
  if (validCount === 0) {
    return {
      results: results.map((r) =>
        r.error !== undefined && r.items === undefined ? { ...r, items: [] } : r,
      ),
      truncated: false,
    };
  }

  const budget = Math.max(validCount * 24, maxChars - envelopeBytes);
  const demands = new Map<number, number>();
  let totalDemand = 0;
  for (const idx of validIndices) {
    const item = results[idx];
    const demand = item !== undefined ? computeOutcomeDemandBytes(item) : 0;
    demands.set(idx, demand);
    totalDemand += demand;
  }

  if (totalDemand <= budget) {
    return {
      results: [...results],
      truncated: false,
    };
  }

  // 第一阶段：计算每条有效查询保底额度并回收短查询富余额度至公共池
  const evenShare = Math.floor(budget / validCount);
  const minQuota = Math.min(evenShare, Math.max(MIN_WATER_FILL_QUOTA, evenShare));
  const quotas = new Map<number, number>();
  let sharedPool = Math.max(0, budget - minQuota * validCount);
  const overflowIndices: number[] = [];

  for (const idx of validIndices) {
    const need = demands.get(idx) ?? 0;
    if (need <= minQuota) {
      quotas.set(idx, need);
      sharedPool += minQuota - need;
    } else {
      quotas.set(idx, minQuota);
      overflowIndices.push(idx);
    }
  }

  // 第二阶段：按溢出查询超出保底的需求比例二次分配公共池
  if (overflowIndices.length > 0 && sharedPool > 0) {
    const totalExcess = overflowIndices.reduce(
      (sum, idx) => sum + Math.max(0, (demands.get(idx) ?? 0) - minQuota),
      0,
    );
    if (totalExcess > 0) {
      let distributed = 0;
      for (const idx of overflowIndices) {
        const excess = Math.max(0, (demands.get(idx) ?? 0) - minQuota);
        const extra = Math.min(excess, Math.floor((sharedPool * excess) / totalExcess));
        quotas.set(idx, (quotas.get(idx) ?? 0) + extra);
        distributed += extra;
      }

      const remainder = sharedPool - distributed;
      if (remainder > 0) {
        const ranked = [...overflowIndices].sort((a, b) => {
          const unmetA = (demands.get(a) ?? 0) - (quotas.get(a) ?? 0);
          const unmetB = (demands.get(b) ?? 0) - (quotas.get(b) ?? 0);
          return unmetB - unmetA;
        });
        let left = remainder;
        for (const idx of ranked) {
          if (left <= 0) {
            break;
          }
          const unmet = Math.max(0, (demands.get(idx) ?? 0) - (quotas.get(idx) ?? 0));
          if (unmet === 0) {
            continue;
          }
          const grant = Math.min(left, unmet);
          quotas.set(idx, (quotas.get(idx) ?? 0) + grant);
          left -= grant;
        }
      }
    }
  }

  const capped = new Array<BatchQueryOutcome>(results.length);
  let globalTruncated = false;

  // 先落盘错误项与未溢出的短查询
  const overflowSet = new Set(overflowIndices);
  for (let i = 0; i < results.length; i += 1) {
    const outcome = results[i];
    if (outcome === undefined) {
      continue;
    }
    if (outcome.error !== undefined) {
      capped[i] = outcome.items === undefined ? { ...outcome, items: [] } : outcome;
      continue;
    }
    if (!overflowSet.has(i)) {
      const mat = materializeOutcomeWithQuota(outcome, quotas.get(i) ?? 0);
      capped[i] = mat.outcome;
      if (mat.clippedByBudget) {
        globalTruncated = true;
      }
    }
  }

  // 再落盘溢出查询，前序条目因整行量化剩余的零头字节顺延给后续溢出查询，确保零预算浪费
  let quantizationSlack = 0;
  for (const idx of overflowIndices) {
    const outcome = results[idx];
    if (outcome === undefined) {
      continue;
    }
    const effectiveQuota = (quotas.get(idx) ?? 0) + quantizationSlack;
    const mat = materializeOutcomeWithQuota(outcome, effectiveQuota);
    capped[idx] = mat.outcome;
    quantizationSlack = Math.max(0, effectiveQuota - mat.usedBytes);
    if (mat.clippedByBudget) {
      globalTruncated = true;
    }
  }

  return { results: capped, truncated: globalTruncated };
}

export const batchSearchTool: CodingMcpToolDescriptor = {
  name: 'batch_search',
  description: 'Batch search (rg/glob/git)',
  inputSchema: WIRE_BATCH_SEARCH_SCHEMA,
  async execute(rawArgs, ctx): Promise<BatchSearchResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'batch_search',
        targetSummary: rawProject ?? 'batch_search',
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(BATCH_SEARCH_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'read');
        const rgBin = await resolveRipgrepBinary();
        const maxChars = args.maxChars ?? DEFAULT_MAX_CHARS;

        const outcomes = await Promise.all(
          args.queries.map(async (query, index): Promise<BatchQueryOutcome> => {
            if (query.type === 'git') {
              if (query.path !== undefined && query.path.trim().length > 0) {
                const checked = await resolveExistingQueryTarget(project.rootPath, query.path);
                if (checked === null) {
                  return {
                    index,
                    type: 'git',
                    pattern: query.pattern,
                    totalMatches: 0,
                    truncated: false,
                    items: [],
                    error: 'PATH_NOT_FOUND',
                  };
                }
              }
              const resolvedRoot = await resolveProjectPath(project.rootPath, '.');
              const gitArgs = parseReadOnlyGitArgs(query.pattern);
              const cap = await execFileCapture('git', gitArgs, resolvedRoot.projectRealRoot);
              const outLines = cap.stdout.split(/\r?\n/u).filter((l) => l.length > 0).length;
              return {
                index,
                type: 'git',
                pattern: query.pattern,
                engine: 'git',
                totalMatches: outLines,
                truncated: false,
                output: cap.stdout.trimEnd(),
              };
            }

            const target = await resolveExistingQueryTarget(project.rootPath, query.path);
            if (target === null) {
              return {
                index,
                type: query.type,
                pattern: query.pattern,
                totalMatches: 0,
                truncated: false,
                items: [],
                error: 'PATH_NOT_FOUND',
              };
            }

            const relPath = formatRelativePath(target.resolved.relativePath);
            if ((query.type === 'text' || query.type === 'regex') && rgBin !== null) {
              const rgRes = await runRgSearch(
                rgBin,
                target.resolved.projectRealRoot,
                relPath,
                query,
              );
              if (rgRes !== null) {
                return { ...rgRes, index };
              }
            }
            const nodeRes = await runNodeSearch(
              target.resolved.resolvedPath,
              relPath,
              target.isDirectory,
              query,
            );
            return { ...nodeRes, index };
          }),
        );

        const bounded = capResultsByChars(outcomes, maxChars);
        return {
          value: {
            project: project.alias,
            results: bounded.results,
            truncated: bounded.truncated,
          },
          resultSummary: `批量检索 ${args.queries.length} 项完成${bounded.truncated ? ' (已限流截断)' : ''}`,
        };
      },
    );
  },
};
