import type { Dirent } from 'node:fs';
import { lstat, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { WmcError, isWmcError } from '@wmc/shared';
import { z } from 'zod';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { isBinaryBuffer, isNodeErrno } from '../../helpers/fs-utils.js';
import { sliceUtf8Prefix } from '../../helpers/text-output.js';
import {
  type CodingMcpToolDescriptor,
  resolveConfiguredSkillRoots,
  resolveToolSource,
} from '../../types.js';

export const SKILL_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
export const DEFAULT_READ_SKILL_MAX_CHARS = 32_768;
export const MAX_READ_SKILL_CHARS = 65_536;
export const MAX_SKILL_DESCRIPTION_CHARS = 140;
const MAX_SKILL_FILE_BYTES = 5 * 1024 * 1024;

export type SkillSource = 'project' | 'configured' | 'global' | 'plugin';

export interface AvailableSkillSummary {
  readonly name: string;
  readonly source: SkillSource;
  readonly description: string;
}

export interface DiscoverSkillsOptions {
  readonly homeDir?: string | undefined;
}

export interface ReadSkillResult {
  readonly name: string;
  readonly source: SkillSource;
  readonly description: string;
  readonly relativePath: string;
  readonly content: string;
  readonly truncated: boolean;
  readonly totalLines: number;
  readonly nextStartLine?: number;
}

interface CandidateSkillRoot {
  readonly rootDir: string;
  readonly source: SkillSource;
  readonly boundaryRoot?: string | undefined;
}

interface ResolvedSkillEntry extends AvailableSkillSummary {
  readonly realSkillDir: string;
  readonly boundaryRoot?: string | undefined;
}

const READ_SKILL_SCHEMA = {
  name: z.string().min(1).max(128).describe('技能名称（仅允许字母数字及 . _ : -）'),
  project: z.string().min(1).optional().describe('可选项目别名（用于优先解析项目级技能）'),
  relativePath: z
    .string()
    .min(1)
    .optional()
    .describe('可选技能目录内相对路径（默认 SKILL.md，如 references/foo.md）'),
  startLine: z.number().int().min(1).optional().describe('可选起始行号（从 1 开始）'),
  maxChars: z
    .number()
    .int()
    .min(1)
    .max(MAX_READ_SKILL_CHARS)
    .optional()
    .describe('最大返回字符/字节数（默认 32768，上限 65536）'),
};

function normalizePathForCompare(targetPath: string): string {
  const normalized = resolve(targetPath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isPathInsideRoot(rootPath: string, candidatePath: string): boolean {
  const root = normalizePathForCompare(rootPath);
  const candidate = normalizePathForCompare(candidatePath);
  if (candidate === root) {
    return true;
  }
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(rootWithSep);
}

async function tryRealpathDir(dirPath: string): Promise<string | null> {
  try {
    const resolved = await realpath(dirPath);
    const st = await stat(resolved);
    return st.isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

function stripMatchingQuotes(raw: string): string {
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

export function truncateSkillDescription(
  raw: string,
  maxChars = MAX_SKILL_DESCRIPTION_CHARS,
): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  if (maxChars <= 3) {
    return collapsed.slice(0, maxChars);
  }
  return `${collapsed.slice(0, maxChars - 3).trimEnd()}...`;
}

export function parseSkillMarkdownMeta(
  markdown: string,
  fallbackName: string,
): { readonly name: string; readonly description: string } {
  const normalized = markdown.replace(/^\uFEFF/, '');
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
  let parsedName = '';
  let parsedDesc = '';

  if (fmMatch !== null && fmMatch[1] !== undefined) {
    const fmLines = fmMatch[1].split(/\r?\n/);
    let idx = 0;
    while (idx < fmLines.length) {
      const line = fmLines[idx] ?? '';
      const kvMatch = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (kvMatch === null || kvMatch[1] === undefined) {
        idx += 1;
        continue;
      }
      const key = kvMatch[1].toLowerCase();
      const rawVal = (kvMatch[2] ?? '').trim();

      if (/^[>|][+-]?$/.test(rawVal) || rawVal === '') {
        const blockLines: string[] = [];
        let nextIdx = idx + 1;
        while (nextIdx < fmLines.length) {
          const nextLine = fmLines[nextIdx] ?? '';
          if (nextLine.trim().length === 0) {
            blockLines.push('');
            nextIdx += 1;
            continue;
          }
          if (/^\s+/.test(nextLine)) {
            blockLines.push(nextLine.trim());
            nextIdx += 1;
            continue;
          }
          break;
        }
        const joined = blockLines
          .filter((item) => item.length > 0)
          .join(' ')
          .trim();
        if (key === 'name' && joined.length > 0) {
          parsedName = stripMatchingQuotes(joined);
        } else if (key === 'description' && joined.length > 0) {
          parsedDesc = stripMatchingQuotes(joined);
        }
        idx = nextIdx;
        continue;
      }

      const inlineParts = [stripMatchingQuotes(rawVal)];
      let nextIdx = idx + 1;
      while (nextIdx < fmLines.length) {
        const nextLine = fmLines[nextIdx] ?? '';
        if (/^\s{2,}\S/.test(nextLine)) {
          inlineParts.push(nextLine.trim());
          nextIdx += 1;
          continue;
        }
        break;
      }
      const combined = inlineParts.join(' ').trim();
      if (key === 'name' && combined.length > 0) {
        parsedName = combined;
      } else if (key === 'description' && combined.length > 0) {
        parsedDesc = combined;
      }
      idx = nextIdx;
    }
  }

  const body = fmMatch !== null ? normalized.slice(fmMatch[0].length) : normalized;

  if (parsedDesc.length === 0) {
    const paragraphLines: string[] = [];
    let inFence = false;
    for (const rawLine of body.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (trimmed.startsWith('```')) {
        inFence = !inFence;
        if (paragraphLines.length > 0) {
          break;
        }
        continue;
      }
      if (inFence) {
        continue;
      }
      if (
        trimmed.length === 0 ||
        trimmed === '---' ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('<!--')
      ) {
        if (paragraphLines.length > 0) {
          break;
        }
        continue;
      }
      const cleaned = trimmed
        .replace(/^>\s*/, '')
        .replace(/^[-*]\s+/, '')
        .trim();
      if (cleaned.length > 0) {
        paragraphLines.push(cleaned);
      }
    }
    parsedDesc = paragraphLines.join(' ').trim();
  }

  const effectiveName = SKILL_NAME_REGEX.test(parsedName) ? parsedName : fallbackName;
  const effectiveDesc = truncateSkillDescription(
    parsedDesc.length > 0 ? parsedDesc : effectiveName,
    MAX_SKILL_DESCRIPTION_CHARS,
  );
  return {
    name: effectiveName,
    description: effectiveDesc,
  };
}

async function collectCandidateSkillRoots(
  projectRoot?: string,
  configuredRoots?: readonly string[],
  options?: DiscoverSkillsOptions,
): Promise<CandidateSkillRoot[]> {
  const roots: CandidateSkillRoot[] = [];

  if (projectRoot !== undefined && projectRoot.trim().length > 0) {
    const realProjectRoot = await tryRealpathDir(projectRoot.trim());
    if (realProjectRoot !== null) {
      roots.push({
        rootDir: join(realProjectRoot, '.agents', 'skills'),
        source: 'project',
        boundaryRoot: realProjectRoot,
      });
    }
  }

  if (configuredRoots !== undefined) {
    for (const item of configuredRoots) {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        roots.push({
          rootDir: resolve(trimmed),
          source: 'configured',
        });
      }
    }
  }

  const effectiveHome = options?.homeDir?.trim() || homedir();
  if (effectiveHome.length > 0) {
    roots.push({
      rootDir: join(effectiveHome, '.agents', 'skills'),
      source: 'global',
    });

    const pluginsBaseDir = join(effectiveHome, '.gemini', 'config', 'plugins');
    try {
      const pluginEntries = await readdir(pluginsBaseDir, { withFileTypes: true });
      const sortedPlugins = [...pluginEntries].sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of sortedPlugins) {
        if (entry.name.startsWith('.')) {
          continue;
        }
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          roots.push({
            rootDir: join(pluginsBaseDir, entry.name, 'skills'),
            source: 'plugin',
          });
        }
      }
    } catch {
      // 插件目录不存在或无权限时静默跳过
    }
  }

  return roots;
}

async function scanSkillsInCandidateRoot(
  candidate: CandidateSkillRoot,
  options?: { readonly strictSymlinkName?: string | undefined },
): Promise<ResolvedSkillEntry[]> {
  let rootLstat: Awaited<ReturnType<typeof lstat>>;
  try {
    rootLstat = await lstat(candidate.rootDir);
  } catch {
    return [];
  }

  const realRootDir = await tryRealpathDir(candidate.rootDir);
  if (realRootDir === null) {
    if (rootLstat.isSymbolicLink() && candidate.boundaryRoot !== undefined) {
      throw new WmcError('SYMLINK_ESCAPE', '检测到项目技能根目录存在越界符号链接，拒绝访问');
    }
    return [];
  }

  if (
    candidate.boundaryRoot !== undefined &&
    !isPathInsideRoot(candidate.boundaryRoot, realRootDir)
  ) {
    if (options?.strictSymlinkName !== undefined) {
      throw new WmcError('SYMLINK_ESCAPE', '检测到项目技能根目录符号链接逃逸，拒绝访问');
    }
    return [];
  }

  let dirEntries: Dirent[];
  try {
    dirEntries = await readdir(realRootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const sorted = [...dirEntries].sort((a, b) => a.name.localeCompare(b.name));
  const results: ResolvedSkillEntry[] = [];

  for (const entry of sorted) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const entryPath = join(realRootDir, entry.name);
    const realSkillDir = await tryRealpathDir(entryPath);
    if (realSkillDir === null) {
      if (entry.isSymbolicLink() && options?.strictSymlinkName === entry.name) {
        try {
          const linkTarget = await readlink(entryPath);
          const resolvedLink = resolve(dirname(entryPath), linkTarget);
          if (
            candidate.boundaryRoot !== undefined &&
            !isPathInsideRoot(candidate.boundaryRoot, resolvedLink)
          ) {
            throw new WmcError('SYMLINK_ESCAPE', '检测到技能目录悬空符号链接逃逸，拒绝访问');
          }
        } catch (err: unknown) {
          if (isWmcError(err)) {
            throw err;
          }
        }
      }
      continue;
    }

    if (
      candidate.boundaryRoot !== undefined &&
      !isPathInsideRoot(candidate.boundaryRoot, realSkillDir)
    ) {
      if (options?.strictSymlinkName === entry.name) {
        throw new WmcError('SYMLINK_ESCAPE', '检测到项目技能目录符号链接逃逸，拒绝访问');
      }
      continue;
    }

    const skillMdCandidate = join(realSkillDir, 'SKILL.md');
    let realSkillMdPath = skillMdCandidate;
    try {
      const mdLstat = await lstat(skillMdCandidate);
      if (mdLstat.isSymbolicLink()) {
        realSkillMdPath = await realpath(skillMdCandidate);
        if (!isPathInsideRoot(realSkillDir, realSkillMdPath)) {
          if (options?.strictSymlinkName === entry.name) {
            throw new WmcError('SYMLINK_ESCAPE', '检测到 SKILL.md 符号链接逃逸，拒绝访问');
          }
          continue;
        }
      }
      const mdStat = await stat(realSkillMdPath);
      if (!mdStat.isFile() || mdStat.size > MAX_SKILL_FILE_BYTES) {
        continue;
      }
      const buf = await readFile(realSkillMdPath);
      if (isBinaryBuffer(buf)) {
        continue;
      }
      const meta = parseSkillMarkdownMeta(buf.toString('utf8'), entry.name);
      if (!SKILL_NAME_REGEX.test(meta.name)) {
        continue;
      }
      results.push({
        name: meta.name,
        source: candidate.source,
        description: meta.description,
        realSkillDir,
        boundaryRoot: candidate.boundaryRoot,
      });
    } catch (err: unknown) {
      if (isWmcError(err)) {
        throw err;
      }
    }
  }

  return results;
}

/**
 * 扫描项目级、显式配置、全局及插件目录中的可用技能，按 project > configured > global > plugin 优先级去重。
 */
export async function discoverAvailableSkills(
  projectRoot?: string,
  configuredRoots?: readonly string[],
  options?: DiscoverSkillsOptions,
): Promise<AvailableSkillSummary[]> {
  const candidates = await collectCandidateSkillRoots(projectRoot, configuredRoots, options);
  const seenNames = new Set<string>();
  const discovered: AvailableSkillSummary[] = [];

  for (const candidate of candidates) {
    const entries = await scanSkillsInCandidateRoot(candidate);
    for (const item of entries) {
      if (seenNames.has(item.name)) {
        continue;
      }
      seenNames.add(item.name);
      discovered.push({
        name: item.name,
        source: item.source,
        description: item.description,
      });
    }
  }

  return discovered;
}

function validateAndNormalizeSkillRelativePath(rawRelativePath?: string): {
  readonly normalizedPath: string;
  readonly segments: readonly string[];
} {
  if (rawRelativePath === undefined) {
    return { normalizedPath: 'SKILL.md', segments: ['SKILL.md'] };
  }
  if (rawRelativePath.includes('\0')) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', '非法技能相对路径：包含空字节');
  }
  const trimmed = rawRelativePath.trim();
  if (trimmed.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', 'relativePath 不能为空字符串');
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed) ||
    isAbsolute(trimmed)
  ) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', '非法技能相对路径：严禁使用绝对路径');
  }

  const rawSegments = trimmed.split(/[\\/]+/);
  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '..') {
      throw new WmcError('PATH_OUT_OF_BOUNDS', '非法技能相对路径：严禁使用 .. 目录穿越');
    }
    if (seg === '' || seg === '.') {
      continue;
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', 'relativePath 必须指向技能目录内的具体文件');
  }

  return {
    normalizedPath: cleanSegments.join('/'),
    segments: cleanSegments,
  };
}

async function resolveSafeFileInsideSkillDir(
  skill: ResolvedSkillEntry,
  segments: readonly string[],
  normalizedRelPath: string,
): Promise<string> {
  const lexicalCandidate = resolve(skill.realSkillDir, ...segments);
  if (!isPathInsideRoot(skill.realSkillDir, lexicalCandidate)) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', '目标路径超出技能目录边界，拒绝访问');
  }

  let currentProbe = skill.realSkillDir;
  for (const seg of segments) {
    currentProbe = join(currentProbe, seg);
    let entryLstat: Awaited<ReturnType<typeof lstat>>;
    try {
      entryLstat = await lstat(currentProbe);
    } catch (err: unknown) {
      if (isNodeErrno(err, 'ENOENT') || isNodeErrno(err, 'ENOTDIR')) {
        throw new WmcError(
          'FILE_NOT_FOUND',
          `技能 "${skill.name}" 内未找到文件: ${normalizedRelPath}`,
        );
      }
      throw new WmcError(
        'PERMISSION_DENIED',
        `无法访问技能 "${skill.name}" 内的路径: ${normalizedRelPath}`,
      );
    }

    if (entryLstat.isSymbolicLink()) {
      let resolvedTarget: string;
      try {
        resolvedTarget = await realpath(currentProbe);
      } catch (err: unknown) {
        if (isNodeErrno(err, 'ELOOP')) {
          throw new WmcError('SYMLINK_ESCAPE', '检测到循环符号链接，已拦截技能文件访问');
        }
        try {
          const linkDest = await readlink(currentProbe);
          const resolvedDest = resolve(dirname(currentProbe), linkDest);
          if (!isPathInsideRoot(skill.realSkillDir, resolvedDest)) {
            throw new WmcError('SYMLINK_ESCAPE', '检测到悬空符号链接逃逸出技能目录边界，拒绝访问');
          }
        } catch (linkErr: unknown) {
          if (isWmcError(linkErr)) {
            throw linkErr;
          }
        }
        throw new WmcError(
          'FILE_NOT_FOUND',
          `技能 "${skill.name}" 内未找到文件: ${normalizedRelPath}`,
        );
      }

      if (!isPathInsideRoot(skill.realSkillDir, resolvedTarget)) {
        throw new WmcError('SYMLINK_ESCAPE', '检测到符号链接逃逸出技能目录边界，拒绝访问');
      }
      if (
        skill.boundaryRoot !== undefined &&
        !isPathInsideRoot(skill.boundaryRoot, resolvedTarget)
      ) {
        throw new WmcError('SYMLINK_ESCAPE', '检测到符号链接逃逸出项目边界，拒绝访问');
      }
    }
  }

  let finalRealPath: string;
  try {
    finalRealPath = await realpath(lexicalCandidate);
  } catch (err: unknown) {
    if (isNodeErrno(err, 'ENOENT') || isNodeErrno(err, 'ENOTDIR')) {
      throw new WmcError(
        'FILE_NOT_FOUND',
        `技能 "${skill.name}" 内未找到文件: ${normalizedRelPath}`,
      );
    }
    throw new WmcError('SYMLINK_ESCAPE', '解析技能文件真实路径失败，已拒绝访问');
  }

  if (!isPathInsideRoot(skill.realSkillDir, finalRealPath)) {
    throw new WmcError('SYMLINK_ESCAPE', '检测到目标真实路径越出技能目录边界，拒绝访问');
  }
  if (skill.boundaryRoot !== undefined && !isPathInsideRoot(skill.boundaryRoot, finalRealPath)) {
    throw new WmcError('SYMLINK_ESCAPE', '检测到目标真实路径越出项目边界，拒绝访问');
  }

  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(finalRealPath);
  } catch {
    throw new WmcError('FILE_NOT_FOUND', `技能 "${skill.name}" 内未找到文件: ${normalizedRelPath}`);
  }

  if (!fileStat.isFile()) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `技能 "${skill.name}" 目标路径不是普通文件: ${normalizedRelPath}`,
    );
  }
  if (fileStat.size > MAX_SKILL_FILE_BYTES) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `技能 "${skill.name}" 文件超过 5MB 读取上限: ${normalizedRelPath}`,
    );
  }

  return finalRealPath;
}

function sliceSkillContentLines(
  lines: readonly string[],
  startLine: number,
  maxChars: number,
): {
  readonly content: string;
  readonly truncated: boolean;
  readonly nextStartLine?: number;
} {
  const selected: string[] = [];
  let usedBytes = 0;
  let usedChars = 0;
  let lastLine = startLine - 1;
  let truncated = false;

  for (let lineNo = startLine; lineNo <= lines.length; lineNo += 1) {
    const line = lines[lineNo - 1];
    if (line === undefined) {
      break;
    }
    const sepLen = selected.length > 0 ? 1 : 0;
    const lineBytes = Buffer.byteLength(line, 'utf8') + sepLen;
    const lineChars = line.length + sepLen;

    if (usedBytes + lineBytes > maxChars || usedChars + lineChars > maxChars) {
      if (selected.length === 0) {
        const clippedByBytes = sliceUtf8Prefix(line, maxChars);
        const clipped =
          clippedByBytes.length > maxChars ? clippedByBytes.slice(0, maxChars) : clippedByBytes;
        selected.push(clipped);
        lastLine = lineNo;
      }
      truncated = true;
      break;
    }

    selected.push(line);
    usedBytes += lineBytes;
    usedChars += lineChars;
    lastLine = lineNo;
  }

  const nextStartLine =
    truncated && lastLine < lines.length ? lastLine + 1 : truncated ? lines.length : undefined;

  return {
    content: selected.join('\n'),
    truncated,
    ...(nextStartLine !== undefined ? { nextStartLine } : {}),
  };
}

export const readSkillTool: CodingMcpToolDescriptor = {
  name: 'read_skill',
  description: '按只读白名单读取可用技能的 SKILL.md 或内部参考文件（零宿主机路径暴露）',
  inputSchema: READ_SKILL_SCHEMA,
  async execute(rawArgs, ctx): Promise<ReadSkillResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawName = readOptionalStringArg(rawArgs, 'name') ?? '';
    const rawRelPath = readOptionalStringArg(rawArgs, 'relativePath') ?? 'SKILL.md';

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'read_skill',
        targetSummary: `${rawName}:${rawRelPath}`,
        args: rawArgs,
      },
      async () => {
        // 先行校验 name 与 relativePath 的恶意路径穿越字符，避免交给通用参数报错或触碰磁盘
        if (typeof rawArgs.name === 'string' && !SKILL_NAME_REGEX.test(rawArgs.name)) {
          const rawStr = rawArgs.name;
          if (rawStr.includes('..') || rawStr.includes('/') || rawStr.includes('\\')) {
            throw new WmcError(
              'PATH_OUT_OF_BOUNDS',
              '非法技能名称：严禁包含路径分隔符或 .. 目录穿越',
            );
          }
          throw new WmcError(
            'INVALID_ARGUMENT',
            '非法技能名称：仅允许字母、数字及 . _ : -（长度 1..128）',
          );
        }

        const args = parseToolArgs(READ_SKILL_SCHEMA, rawArgs);
        if (!SKILL_NAME_REGEX.test(args.name)) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            '非法技能名称：仅允许字母、数字及 . _ : -（长度 1..128）',
          );
        }

        const { normalizedPath, segments } = validateAndNormalizeSkillRelativePath(
          args.relativePath,
        );

        const project =
          args.project !== undefined
            ? ctx.projectService.assertAccess(args.project, 'read')
            : undefined;

        const candidates = await collectCandidateSkillRoots(
          project?.rootPath,
          resolveConfiguredSkillRoots(ctx),
          { homeDir: ctx.homeDir },
        );

        let matchedSkill: ResolvedSkillEntry | null = null;
        for (const candidate of candidates) {
          const entries = await scanSkillsInCandidateRoot(candidate, {
            strictSymlinkName: args.name,
          });
          const hit = entries.find((entry) => entry.name === args.name);
          if (hit !== undefined) {
            matchedSkill = hit;
            break;
          }
        }

        if (matchedSkill === null) {
          throw new WmcError('FILE_NOT_FOUND', `未找到可用技能: ${args.name}`);
        }

        const safeFilePath = await resolveSafeFileInsideSkillDir(
          matchedSkill,
          segments,
          normalizedPath,
        );

        let buffer: Buffer;
        try {
          buffer = await readFile(safeFilePath);
        } catch {
          throw new WmcError(
            'INTERNAL_ERROR',
            `读取技能 "${matchedSkill.name}" 文件失败: ${normalizedPath}`,
          );
        }

        if (isBinaryBuffer(buffer)) {
          throw new WmcError(
            'INVALID_ARGUMENT',
            `技能 "${matchedSkill.name}" 目标文件为二进制内容，拒绝按文本读取: ${normalizedPath}`,
          );
        }

        const decoded = buffer.toString('utf8');
        if (decoded.length === 0) {
          return {
            value: {
              name: matchedSkill.name,
              source: matchedSkill.source,
              description: matchedSkill.description,
              relativePath: normalizedPath,
              content: '',
              truncated: false,
              totalLines: 0,
            },
            resultSummary: `读取技能 ${matchedSkill.name} (${matchedSkill.source}) 空文件`,
          };
        }

        const lines = decoded.split(/\r?\n/);
        const totalLines = lines.length;
        const startLine = Math.min(args.startLine ?? 1, totalLines);
        const maxChars = args.maxChars ?? DEFAULT_READ_SKILL_MAX_CHARS;
        const sliced = sliceSkillContentLines(lines, startLine, maxChars);

        const result: ReadSkillResult = {
          name: matchedSkill.name,
          source: matchedSkill.source,
          description: matchedSkill.description,
          relativePath: normalizedPath,
          content: sliced.content,
          truncated: sliced.truncated,
          totalLines,
          ...(sliced.nextStartLine !== undefined ? { nextStartLine: sliced.nextStartLine } : {}),
        };

        return {
          value: result,
          resultSummary: `读取技能 ${matchedSkill.name} [${matchedSkill.source}] ${normalizedPath} (${totalLines} 行${sliced.truncated ? ', 已截断' : ''})`,
        };
      },
    );
  },
};
