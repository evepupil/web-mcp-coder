import type { Dirent } from 'node:fs';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { WmcError, isWmcError } from '@wmc/shared';
import { z } from 'zod';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { isBinaryBuffer } from '../../helpers/fs-utils.js';
import { sliceUtf8Prefix } from '../../helpers/text-output.js';
import {
  type CodingMcpToolDescriptor,
  resolveConfiguredSkillRoots,
  resolveToolSource,
} from '../../types.js';
import { type AvailableSkillSummary, discoverAvailableSkills } from './read-skill.js';

export const DEFAULT_BOOTSTRAP_MAX_CHARS = 12_288;
export const MAX_BOOTSTRAP_CHARS = 24_576;
export const MAX_RECENT_MEMORY_BYTES = 2_560;
export const MAX_RECENT_MEMORY_ITEMS = 8;
export const MAX_MEMORY_CLAIM_CHARS = 220;
const RECENT_MEMORY_WINDOW_MS = 72 * 60 * 60 * 1000;
const MAX_SINGLE_DOC_READ_BYTES = 512 * 1024;

export type BootstrapRole = 'planner' | 'implementer' | 'reviewer';
export type BootstrapSpecialist = 'core' | 'ux' | 'contract';

export interface InlineDocSnippet {
  readonly path: string;
  readonly section: string;
  readonly content: string;
  readonly truncated: boolean;
}

export interface ScopeDocGroup {
  readonly scopePath: string;
  readonly docs: readonly string[];
}

export interface RecentMemoryItem {
  readonly path: string;
  readonly date: string;
  readonly scope: string;
  readonly type: string;
  readonly claim: string;
}

export interface WorkspaceBootstrapResult {
  readonly project: string;
  readonly role: BootstrapRole;
  readonly specialist?: BootstrapSpecialist;
  readonly scopePaths: readonly string[];
  readonly rootCharter: string | null;
  readonly canonicalDocs: readonly string[];
  readonly scopeDocs: readonly ScopeDocGroup[];
  readonly inlineDocs: readonly InlineDocSnippet[];
  readonly recentMemory: readonly RecentMemoryItem[];
  readonly workspaceTools: readonly string[];
  readonly recommendedChecks: readonly string[];
  readonly availableSkills: readonly AvailableSkillSummary[];
  readonly highlightedSkills?: readonly string[];
  readonly truncated: boolean;
  readonly totalBytes: number;
  readonly maxChars: number;
}

const LEGACY_ROLE_ALIASES: Readonly<Record<string, BootstrapRole>> = {
  general: 'planner',
  combat: 'implementer',
  auditor: 'reviewer',
};

const WORKSPACE_BOOTSTRAP_SCHEMA = {
  project: z.string().min(1).describe('Project alias'),
  scopePaths: z
    .array(z.string().min(1))
    .max(32)
    .optional()
    .describe('Optional relative sub-project or package paths to focus discovery'),
  role: z
    .preprocess(
      (val) =>
        typeof val === 'string' && Object.hasOwn(LEGACY_ROLE_ALIASES, val)
          ? LEGACY_ROLE_ALIASES[val]
          : val,
      z.enum(['planner', 'implementer', 'reviewer']),
    )
    .optional()
    .describe('Execution role profile (planner / implementer / reviewer; defaults to implementer)'),
  specialist: z
    .enum(['core', 'ux', 'contract'])
    .optional()
    .describe('Review focus area (core / ux / contract)'),
  maxChars: z
    .number()
    .int()
    .min(1024)
    .max(MAX_BOOTSTRAP_CHARS)
    .optional()
    .describe('Maximum UTF-8 byte budget for the serialized response (default 12288, max 24576)'),
};

const ROOT_CHARTER_CANDIDATES = ['AGENTS.md', 'CLAUDE.md', 'CONTRIBUTING.md'] as const;

const ROOT_CANONICAL_CANDIDATES = [
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'ARCHITECTURE.md',
  'DESIGN.md',
  'PRODUCT.md',
  'SECURITY.md',
  'README.md',
] as const;

const SCOPE_TOP_DOC_NAMES = [
  'AGENTS.md',
  'CLAUDE.md',
  'CONTRIBUTING.md',
  'ARCHITECTURE.md',
  'DESIGN.md',
  'PRODUCT.md',
  'README.md',
  'IMPLEMENTATION_STATUS.md',
  'TECHNICAL_SUMMARY.md',
] as const;

const DECISION_DOC_DIRS = [
  'docs/adr',
  'docs/decisions',
  'knowledge/decisions',
  'knowledge/adr',
] as const;

const RECENT_NOTE_SOURCES = [
  { dir: 'docs/handoff', maxDepth: 2, maxFiles: 100, defaultType: 'handoff' },
  { dir: 'knowledge/handoff', maxDepth: 2, maxFiles: 100, defaultType: 'handoff' },
  { dir: 'knowledge/inbox', maxDepth: 3, maxFiles: 400, defaultType: 'note' },
  { dir: '.notes', maxDepth: 3, maxFiles: 200, defaultType: 'note' },
] as const;

const TRANSIENT_DOC_SEGMENTS = new Set([
  'inbox',
  'handoff',
  'archive',
  '_archive',
  '.notes',
  'notes',
]);

const GENERIC_PATH_SEGMENTS = new Set([
  'src',
  'packages',
  'apps',
  'tools',
  'crates',
  'services',
  'libs',
  'plugins',
  'modules',
]);

const HIGH_SIGNAL_DOC_REGEX =
  /(INDEX|ARCHITECTURE|DESIGN|PRODUCT|INVARIANTS|RUNBOOK|REGISTRY|OPERATIONS|SECURITY|RULES|SPEC|CONTRACT|WORKTREE|TECH|GUIDE|OVERVIEW)/i;

const SCRIPT_DISCOVERY_REGEX = /(health|lint|check|test|verify|audit|guard|doctor|validate)/i;

const ROOT_SCOPED_CHECK_SCRIPT_REGEX = /(health|lint|doctor|ux|ui|visual|design|a11y)/i;

const UX_SKILL_NAME_REGEX =
  /(?:^|[-_.:/])(ux|ui|design|impeccable|frontend|visual|css|a11y|accessibility|layout|style|theme)(?:$|[-_.:/])|impeccable|ui-standards|frontend-design/i;
const UX_SKILL_DESC_REGEX =
  /\b(ui|ux|design|visual|frontend|css|typography|layout|accessibility|a11y)\b|视觉|界面|设计|前端|排版|交互/i;

function normalizeComparePath(targetPath: string): string {
  const normalized = resolve(targetPath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isInsideRealRoot(realRoot: string, candidateRealPath: string): boolean {
  const root = normalizeComparePath(realRoot);
  const candidate = normalizeComparePath(candidateRealPath);
  if (candidate === root) {
    return true;
  }
  const withSep = root.endsWith(sep) ? root : `${root}${sep}`;
  return candidate.startsWith(withSep);
}

function toPosixRelative(realRoot: string, targetPath: string): string {
  return relative(realRoot, targetPath).split(sep).join('/');
}

async function resolveSafeProjectRealRoot(rootPath: string): Promise<string> {
  try {
    const resolved = await realpath(rootPath);
    const st = await stat(resolved);
    if (!st.isDirectory()) {
      throw new WmcError('PROJECT_NOT_FOUND', 'Target project root is not a directory');
    }
    return resolved;
  } catch (err: unknown) {
    if (isWmcError(err)) {
      throw err;
    }
    throw new WmcError(
      'PROJECT_NOT_FOUND',
      'Target project root does not exist or is inaccessible',
    );
  }
}

function normalizeAndValidateScopeInput(rawScope: string): string | null {
  if (rawScope.includes('\0')) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', 'scopePaths contains invalid null byte');
  }
  const normalized = rawScope
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  if (normalized.length === 0 || normalized === '.') {
    return null;
  }
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', 'scopePaths must not contain absolute paths');
  }
  const parts = normalized.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (parts.some((seg) => seg === '..')) {
    throw new WmcError('PATH_OUT_OF_BOUNDS', 'scopePaths must not contain .. traversal segments');
  }
  return parts.length > 0 ? parts.join('/') : null;
}

async function resolveSafeDirInProject(
  projectRealRoot: string,
  relDir: string,
): Promise<string | null> {
  const candidate = resolve(projectRealRoot, relDir);
  if (!isInsideRealRoot(projectRealRoot, candidate)) {
    return null;
  }
  try {
    const realTarget = await realpath(candidate);
    if (!isInsideRealRoot(projectRealRoot, realTarget)) {
      return null;
    }
    const st = await stat(realTarget);
    return st.isDirectory() ? realTarget : null;
  } catch {
    return null;
  }
}

async function resolveSafeFileInProject(
  projectRealRoot: string,
  relFile: string,
): Promise<{ readonly realPath: string; readonly relPath: string } | null> {
  const candidate = resolve(projectRealRoot, relFile);
  if (!isInsideRealRoot(projectRealRoot, candidate)) {
    return null;
  }
  try {
    const realTarget = await realpath(candidate);
    if (!isInsideRealRoot(projectRealRoot, realTarget)) {
      return null;
    }
    const st = await stat(realTarget);
    if (!st.isFile()) {
      return null;
    }
    return {
      realPath: realTarget,
      relPath: toPosixRelative(projectRealRoot, realTarget),
    };
  } catch {
    return null;
  }
}

async function findCaseInsensitiveFileInDir(
  projectRealRoot: string,
  dirRealPath: string,
  targetName: string,
): Promise<{ readonly realPath: string; readonly relPath: string } | null> {
  let entries: Dirent[];
  try {
    entries = await readdir(dirRealPath, { withFileTypes: true });
  } catch {
    return null;
  }
  const lowerTarget = targetName.toLowerCase();
  const exactHit = entries.find((e) => e.name === targetName);
  const ciHit = exactHit ?? entries.find((e) => e.name.toLowerCase() === lowerTarget);
  if (ciHit === undefined) {
    return null;
  }
  const candidate = join(dirRealPath, ciHit.name);
  try {
    const realTarget = await realpath(candidate);
    if (!isInsideRealRoot(projectRealRoot, realTarget)) {
      return null;
    }
    const st = await stat(realTarget);
    if (!st.isFile()) {
      return null;
    }
    return {
      realPath: realTarget,
      relPath: toPosixRelative(projectRealRoot, realTarget),
    };
  } catch {
    return null;
  }
}

async function safeReadProjectText(
  projectRealRoot: string,
  relFile: string,
): Promise<string | null> {
  const resolved = await resolveSafeFileInProject(projectRealRoot, relFile);
  if (resolved === null) {
    return null;
  }
  try {
    const st = await stat(resolved.realPath);
    if (st.size > MAX_SINGLE_DOC_READ_BYTES) {
      const buf = await readFile(resolved.realPath);
      if (isBinaryBuffer(buf)) {
        return null;
      }
      return sliceUtf8Prefix(buf.toString('utf8'), MAX_SINGLE_DOC_READ_BYTES);
    }
    const buf = await readFile(resolved.realPath);
    if (isBinaryBuffer(buf)) {
      return null;
    }
    return buf.toString('utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

async function walkMarkdownFiles(
  projectRealRoot: string,
  baseRelDir: string,
  maxDepth: number,
  maxFiles = 250,
): Promise<
  Array<{ readonly realPath: string; readonly relPath: string; readonly mtimeMs: number }>
> {
  const startDir = await resolveSafeDirInProject(projectRealRoot, baseRelDir);
  if (startDir === null) {
    return [];
  }

  const collected: Array<{
    readonly realPath: string;
    readonly relPath: string;
    readonly mtimeMs: number;
  }> = [];

  async function walk(curDir: string, depth: number): Promise<void> {
    if (depth > maxDepth || collected.length >= maxFiles) {
      return;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (collected.length >= maxFiles) {
        break;
      }
      if (entry.name.startsWith('.')) {
        continue;
      }
      const entryPath = join(curDir, entry.name);
      try {
        const entryLstat = await lstat(entryPath);
        if (entryLstat.isSymbolicLink()) {
          const targetReal = await realpath(entryPath);
          if (!isInsideRealRoot(projectRealRoot, targetReal)) {
            continue;
          }
        }
        const realEntry = await realpath(entryPath);
        if (!isInsideRealRoot(projectRealRoot, realEntry)) {
          continue;
        }
        const st = await stat(realEntry);
        if (st.isDirectory()) {
          if (depth < maxDepth) {
            await walk(realEntry, depth + 1);
          }
        } else if (st.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          collected.push({
            realPath: realEntry,
            relPath: toPosixRelative(projectRealRoot, realEntry),
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        // Ignore broken symlinks or transiently unreadable entries
      }
    }
  }

  await walk(startDir, 1);
  return collected;
}

function hasTransientDocSegment(relPath: string): boolean {
  const segments = relPath.toLowerCase().split('/');
  for (let i = 1; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (seg !== undefined && TRANSIENT_DOC_SEGMENTS.has(seg)) {
      return true;
    }
  }
  return false;
}

function rankCanonicalDocCandidate(relPath: string): number {
  const baseUpper = basename(relPath).toUpperCase();
  const segments = relPath.split('/');
  const isDepthOneUnderDir = segments.length <= 2;

  if (
    baseUpper === 'INDEX.MD' ||
    baseUpper === 'ARCHITECTURE.MD' ||
    baseUpper === 'DESIGN.MD' ||
    baseUpper === 'PRODUCT.MD'
  ) {
    return 1;
  }
  if (HIGH_SIGNAL_DOC_REGEX.test(baseUpper)) {
    return 2;
  }
  if (isDepthOneUnderDir) {
    return 3;
  }
  return 0;
}

async function discoverCanonicalDocs(
  projectRealRoot: string,
  rootCharter: string | null,
): Promise<string[]> {
  const canonicalDocs: string[] = [];
  const seen = new Set<string>();
  const pushCanonical = (relPath: string): void => {
    if (relPath !== rootCharter && !seen.has(relPath)) {
      seen.add(relPath);
      canonicalDocs.push(relPath);
    }
  };

  for (const docName of ROOT_CANONICAL_CANDIDATES) {
    const hit = await findCaseInsensitiveFileInDir(projectRealRoot, projectRealRoot, docName);
    if (hit !== null) {
      pushCanonical(hit.relPath);
    }
  }

  // Generic scan of top-level knowledge/*.md and docs/*.md (depth <= 2)
  const knowledgeTop = await walkMarkdownFiles(projectRealRoot, 'knowledge', 1, 64);
  for (const item of knowledgeTop.slice(0, 12)) {
    if (basename(item.relPath).toLowerCase() !== 'readme.md') {
      pushCanonical(item.relPath);
    }
  }

  for (const decisionDir of DECISION_DOC_DIRS) {
    const decisionFiles = await walkMarkdownFiles(projectRealRoot, decisionDir, 1, 64);
    const topDecisions = decisionFiles
      .filter((item) => basename(item.relPath).toLowerCase() !== 'readme.md')
      .sort((a, b) => b.relPath.localeCompare(a.relPath))
      .slice(0, 8);
    for (const dec of topDecisions) {
      pushCanonical(dec.relPath);
    }
  }

  const docsTree = await walkMarkdownFiles(projectRealRoot, 'docs', 2, 160);
  const rankedDocs = docsTree
    .filter((item) => {
      if (hasTransientDocSegment(item.relPath)) {
        return false;
      }
      const lower = item.relPath.toLowerCase();
      return !lower.startsWith('docs/adr/') && !lower.startsWith('docs/decisions/');
    })
    .map((item) => ({
      relPath: item.relPath,
      rank: rankCanonicalDocCandidate(item.relPath),
    }))
    .filter((item) => item.rank > 0)
    .sort((a, b) => a.rank - b.rank || a.relPath.localeCompare(b.relPath))
    .slice(0, 16);

  for (const docItem of rankedDocs) {
    pushCanonical(docItem.relPath);
  }

  const knowledgeNested = await walkMarkdownFiles(projectRealRoot, 'knowledge', 2, 120);
  const rankedKnowledgeNested = knowledgeNested
    .filter((item) => {
      if (item.relPath.split('/').length <= 2) {
        return false;
      }
      if (hasTransientDocSegment(item.relPath)) {
        return false;
      }
      const lower = item.relPath.toLowerCase();
      return !lower.startsWith('knowledge/decisions/') && !lower.startsWith('knowledge/adr/');
    })
    .filter((item) => HIGH_SIGNAL_DOC_REGEX.test(basename(item.relPath)))
    .slice(0, 8);

  for (const nested of rankedKnowledgeNested) {
    pushCanonical(nested.relPath);
  }

  return canonicalDocs;
}

function rankScopeDocFileName(fileName: string): number {
  const upper = fileName.toUpperCase();
  if (upper.includes('RUNBOOK')) return 1;
  if (upper.includes('INVARIANTS')) return 2;
  if (upper.includes('INVENTORY')) return 3;
  if (upper.includes('TECH') || upper.includes('SPEC') || upper.includes('CONTRACT')) return 4;
  if (upper.includes('ARCHITECTURE') || upper.includes('DESIGN')) return 5;
  if (upper.includes('FAULT_CODE')) return 6;
  if (upper === 'README.MD' || upper === 'INDEX.MD') return 7;
  return 0;
}

async function discoverScopeDocsForTarget(
  projectRealRoot: string,
  scopeRel: string,
  rootCharter: string | null,
): Promise<string[]> {
  const targetDir =
    scopeRel === '.' ? projectRealRoot : await resolveSafeDirInProject(projectRealRoot, scopeRel);
  if (targetDir === null) {
    return [];
  }

  const found: string[] = [];
  const seen = new Set<string>();
  const addRel = (relPath: string): void => {
    if (!seen.has(relPath)) {
      seen.add(relPath);
      found.push(relPath);
    }
  };

  for (const docName of SCOPE_TOP_DOC_NAMES) {
    const hit = await findCaseInsensitiveFileInDir(projectRealRoot, targetDir, docName);
    if (hit !== null) {
      if (scopeRel === '.' && hit.relPath === rootCharter) {
        continue;
      }
      addRel(hit.relPath);
    }
  }

  const docsSubRel = scopeRel === '.' ? 'docs' : `${scopeRel}/docs`;
  const mdInDocs = await walkMarkdownFiles(projectRealRoot, docsSubRel, 2, 120);
  const rankedDocs = mdInDocs
    .filter((item) => !hasTransientDocSegment(item.relPath))
    .map((item) => ({
      relPath: item.relPath,
      rank: rankScopeDocFileName(basename(item.relPath)),
    }))
    .filter((item) => item.rank > 0)
    .sort((a, b) => a.rank - b.rank || a.relPath.localeCompare(b.relPath))
    .slice(0, 12);

  for (const doc of rankedDocs) {
    addRel(doc.relPath);
  }

  return found;
}

function stripQuotes(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

interface ParsedMemoryFrontmatter {
  readonly hasFrontmatter: boolean;
  readonly id: string;
  readonly date: string;
  readonly scope: string;
  readonly type: string;
  readonly status: string;
  readonly claim: string;
  readonly supersedes: readonly string[];
  readonly body: string;
}

function parseListOrScalarTokens(rawVal: string): string[] {
  const trimmed = rawVal.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return inner
    .split(',')
    .map((item) => stripQuotes(item))
    .filter(
      (item) =>
        item.length > 0 &&
        item.toLowerCase() !== 'none' &&
        item.toLowerCase() !== 'null' &&
        item !== '~',
    );
}

function parseMemoryMarkdown(markdown: string): ParsedMemoryFrontmatter {
  const cleaned = markdown.replace(/^\uFEFF/, '');
  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(cleaned);
  let id = '';
  let date = '';
  let asOf = '';
  let scope = '';
  let type = '';
  let status = '';
  let claim = '';
  const supersedes: string[] = [];

  if (fmMatch !== null && fmMatch[1] !== undefined) {
    const lines = fmMatch[1].split(/\r?\n/);
    let idx = 0;
    while (idx < lines.length) {
      const line = lines[idx] ?? '';
      const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (kv === null || kv[1] === undefined) {
        idx += 1;
        continue;
      }
      const key = kv[1].toLowerCase();
      const rawVal = (kv[2] ?? '').trim();

      if (key === 'supersedes' && rawVal.length === 0) {
        let nextIdx = idx + 1;
        while (nextIdx < lines.length) {
          const itemLine = (lines[nextIdx] ?? '').trim();
          if (itemLine.startsWith('-')) {
            const val = stripQuotes(itemLine.slice(1));
            if (val.length > 0 && val.toLowerCase() !== 'none' && val.toLowerCase() !== 'null') {
              supersedes.push(val);
            }
            nextIdx += 1;
            continue;
          }
          break;
        }
        idx = nextIdx;
        continue;
      }

      const unquoted = stripQuotes(rawVal);
      if (key === 'id') id = unquoted;
      else if (key === 'date') date = unquoted;
      else if (key === 'as_of') asOf = unquoted;
      else if (key === 'scope') {
        scope =
          unquoted.startsWith('[') && unquoted.endsWith(']')
            ? parseListOrScalarTokens(unquoted).join(', ')
            : unquoted;
      } else if (key === 'type') type = unquoted;
      else if (key === 'status') status = unquoted;
      else if (key === 'claim' || key === 'summary') claim = unquoted;
      else if (key === 'supersedes') {
        supersedes.push(...parseListOrScalarTokens(rawVal));
      }
      idx += 1;
    }
  }

  const body = fmMatch !== null ? cleaned.slice(fmMatch[0].length) : cleaned;
  return {
    hasFrontmatter: fmMatch !== null,
    id,
    date: date || asOf,
    scope,
    type,
    status,
    claim,
    supersedes,
    body,
  };
}

function truncateClaimText(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_MEMORY_CLAIM_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_MEMORY_CLAIM_CHARS - 3).trimEnd()}...`;
}

function extractMemoryClaim(meta: ParsedMemoryFrontmatter): string {
  if (meta.claim.length > 0) {
    return truncateClaimText(meta.claim);
  }

  const lines = meta.body.split(/\r?\n/);
  let inClaimSection = false;
  const claimLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^#{1,3}\s+claim\b/i.test(trimmed)) {
      inClaimSection = true;
      continue;
    }
    if (inClaimSection) {
      if (/^#{1,3}\s+/.test(trimmed)) {
        break;
      }
      if (trimmed.length > 0) {
        claimLines.push(trimmed.replace(/^[-*]\s+/, ''));
      } else if (claimLines.length > 0) {
        break;
      }
    }
  }

  if (claimLines.length > 0) {
    return truncateClaimText(claimLines.join(' '));
  }

  const fallbackLines: string[] = [];
  let inFence = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      if (fallbackLines.length > 0) break;
      continue;
    }
    if (inFence) continue;
    if (
      trimmed.length === 0 ||
      trimmed === '---' ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('<!--')
    ) {
      if (fallbackLines.length > 0) break;
      continue;
    }
    fallbackLines.push(trimmed.replace(/^>\s*/, '').replace(/^[-*]\s+/, ''));
  }

  return truncateClaimText(fallbackLines.join(' '));
}

function buildScopeKeywords(scopePaths: readonly string[]): string[] {
  const keywords = new Set<string>();
  for (const rawScope of scopePaths) {
    const lower = rawScope.toLowerCase().replaceAll('\\', '/');
    if (lower.length > 0 && lower !== '.') {
      keywords.add(lower);
      const segments = lower.split('/').filter((s) => s.length > 0);
      const lastSeg = segments.at(-1);
      if (lastSeg !== undefined && lastSeg.length >= 2) {
        keywords.add(lastSeg);
        keywords.add(lastSeg.replaceAll('_', '-'));
        keywords.add(lastSeg.replaceAll('-', '_'));
      }
      for (const seg of segments) {
        if (seg.length >= 3 && !GENERIC_PATH_SEGMENTS.has(seg)) {
          keywords.add(seg);
        }
      }
    }
  }
  return [...keywords];
}

function computeScopeMatchPriority(
  entryScope: string,
  entryRelPath: string,
  scopeKeywords: readonly string[],
): number {
  if (scopeKeywords.length === 0) {
    return 2;
  }

  const scopeTokens = entryScope
    .toLowerCase()
    .split(/[,;|/\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const lowerScopeFull = entryScope.toLowerCase();
  const fileNameLower = basename(entryRelPath).toLowerCase();

  for (const kw of scopeKeywords) {
    if (
      scopeTokens.includes(kw) ||
      (kw.includes('/') && lowerScopeFull.includes(kw)) ||
      (kw.length >= 3 && scopeTokens.some((tok) => tok.includes(kw) || kw.includes(tok)))
    ) {
      return 2;
    }
  }

  const hasExplicitNonGlobalScope =
    scopeTokens.length > 0 &&
    !scopeTokens.some((tok) => tok === 'workspace' || tok === 'global' || tok === 'all');

  if (!hasExplicitNonGlobalScope) {
    for (const kw of scopeKeywords) {
      if (kw.length >= 3 && fileNameLower.includes(kw)) {
        return 2;
      }
    }
  } else {
    for (const kw of scopeKeywords) {
      if (kw.length >= 4 && fileNameLower.includes(kw)) {
        return 2;
      }
    }
  }

  if (scopeTokens.some((tok) => tok === 'workspace' || tok === 'global' || tok === 'all')) {
    return 1;
  }

  return 0;
}

const NOTE_PREFIXES_TO_STRIP = [
  'docs/handoff/',
  'knowledge/handoff/',
  'knowledge/inbox/',
  '.notes/',
  'handoff/',
  'inbox/',
] as const;

function registerSupersededTokens(targetSet: Set<string>, rawRef: string): void {
  const normalized = rawRef
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\.\/+/, '')
    .toLowerCase();
  if (normalized.length === 0 || normalized === 'none') {
    return;
  }
  targetSet.add(normalized);
  for (const prefix of NOTE_PREFIXES_TO_STRIP) {
    if (normalized.startsWith(prefix)) {
      targetSet.add(normalized.slice(prefix.length));
    }
  }
  const base = basename(normalized);
  targetSet.add(base);
  if (base.endsWith('.md')) {
    targetSet.add(base.slice(0, -3));
  } else {
    targetSet.add(`${base}.md`);
  }
}

function isMemoryEntrySuperseded(
  relPath: string,
  meta: ParsedMemoryFrontmatter,
  supersededTokens: ReadonlySet<string>,
): boolean {
  const lowerStatus = meta.status.toLowerCase();
  if (
    lowerStatus === 'superseded' ||
    lowerStatus === 'archived' ||
    lowerStatus === 'obsolete' ||
    lowerStatus === 'rejected'
  ) {
    return true;
  }

  const lowerRel = relPath.toLowerCase();
  const base = basename(lowerRel);
  const baseNoExt = base.endsWith('.md') ? base.slice(0, -3) : base;

  if (
    supersededTokens.has(lowerRel) ||
    supersededTokens.has(base) ||
    supersededTokens.has(baseNoExt)
  ) {
    return true;
  }

  for (const prefix of NOTE_PREFIXES_TO_STRIP) {
    if (lowerRel.startsWith(prefix) && supersededTokens.has(lowerRel.slice(prefix.length))) {
      return true;
    }
  }

  if (meta.id.length > 0 && supersededTokens.has(meta.id.toLowerCase())) {
    return true;
  }

  return false;
}

async function collectRecentMemory(
  projectRealRoot: string,
  scopePaths: readonly string[],
  maxBytesBudget: number,
  nowMs = Date.now(),
): Promise<RecentMemoryItem[]> {
  const discoveredFiles: Array<{
    readonly relPath: string;
    readonly mtimeMs: number;
    readonly defaultType: string;
  }> = [];
  const seenPaths = new Set<string>();

  for (const src of RECENT_NOTE_SOURCES) {
    const files = await walkMarkdownFiles(projectRealRoot, src.dir, src.maxDepth, src.maxFiles);
    for (const file of files) {
      if (basename(file.relPath).toLowerCase() === 'readme.md' || seenPaths.has(file.relPath)) {
        continue;
      }
      seenPaths.add(file.relPath);
      discoveredFiles.push({
        relPath: file.relPath,
        mtimeMs: file.mtimeMs,
        defaultType: src.defaultType,
      });
    }
  }

  if (discoveredFiles.length === 0) {
    return [];
  }

  interface RawMemoryRecord {
    readonly relPath: string;
    readonly mtimeMs: number;
    readonly defaultType: string;
    readonly meta: ParsedMemoryFrontmatter;
  }

  const parsedRecords: RawMemoryRecord[] = [];
  const supersededTokens = new Set<string>();

  for (const file of discoveredFiles) {
    const text = await safeReadProjectText(projectRealRoot, file.relPath);
    if (text === null || text.trim().length === 0) {
      continue;
    }
    const meta = parseMemoryMarkdown(text);
    if (!meta.hasFrontmatter && !/^#{1,3}\s+claim\b/im.test(meta.body)) {
      continue;
    }
    for (const sup of meta.supersedes) {
      registerSupersededTokens(supersededTokens, sup);
    }
    parsedRecords.push({
      relPath: file.relPath,
      mtimeMs: file.mtimeMs,
      defaultType: file.defaultType,
      meta,
    });
  }

  const cutoffMs = nowMs - RECENT_MEMORY_WINDOW_MS;
  const scopeKeywords = buildScopeKeywords(scopePaths);

  interface CandidateMemory {
    readonly item: RecentMemoryItem;
    readonly priority: number;
    readonly timestampMs: number;
  }

  const candidates: CandidateMemory[] = [];
  for (const rec of parsedRecords) {
    if (isMemoryEntrySuperseded(rec.relPath, rec.meta, supersededTokens)) {
      continue;
    }

    let effectiveTs: number;
    let displayDate: string;
    if (rec.meta.date.length > 0) {
      const parsedDate = Date.parse(rec.meta.date);
      if (!Number.isNaN(parsedDate)) {
        effectiveTs = parsedDate;
        displayDate = rec.meta.date;
      } else {
        effectiveTs = rec.mtimeMs;
        displayDate = new Date(rec.mtimeMs).toISOString().slice(0, 10);
      }
    } else {
      effectiveTs = rec.mtimeMs;
      displayDate = new Date(rec.mtimeMs).toISOString().slice(0, 10);
    }

    if (effectiveTs < cutoffMs) {
      continue;
    }

    const priority = computeScopeMatchPriority(rec.meta.scope, rec.relPath, scopeKeywords);
    if (priority <= 0) {
      continue;
    }

    const claim = extractMemoryClaim(rec.meta);
    if (claim.length === 0) {
      continue;
    }

    candidates.push({
      priority,
      timestampMs: effectiveTs,
      item: {
        path: rec.relPath,
        date: displayDate,
        scope: rec.meta.scope || 'workspace',
        type: rec.meta.type || rec.defaultType,
        claim,
      },
    });
  }

  candidates.sort(
    (a, b) =>
      b.priority - a.priority ||
      b.timestampMs - a.timestampMs ||
      a.item.path.localeCompare(b.item.path),
  );

  const budgetCap = Math.min(MAX_RECENT_MEMORY_BYTES, maxBytesBudget);
  const selected: RecentMemoryItem[] = [];
  for (const cand of candidates) {
    if (selected.length >= MAX_RECENT_MEMORY_ITEMS) {
      break;
    }
    const nextList = [...selected, cand.item];
    if (Buffer.byteLength(JSON.stringify(nextList), 'utf8') > budgetCap) {
      continue;
    }
    selected.push(cand.item);
  }

  return selected;
}

function stripFrontmatterBlock(markdown: string): string {
  const cleaned = markdown.replace(/^\uFEFF/, '');
  const fmMatch = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(cleaned);
  return fmMatch !== null ? cleaned.slice(fmMatch[0].length).trim() : cleaned.trim();
}

export function extractScopedOverviewSections(
  markdown: string,
  scopePaths: readonly string[],
): string {
  const body = stripFrontmatterBlock(markdown);
  const lines = body.split(/\r?\n/);
  const sections: Array<{ readonly heading: string; readonly text: string }> = [];
  let currentHeading = '';
  let currentLines: string[] = [];

  for (const line of lines) {
    if (/^#{2,3}\s+/.test(line)) {
      if (currentHeading.length > 0 && currentLines.length > 0) {
        sections.push({ heading: currentHeading, text: currentLines.join('\n').trim() });
      }
      currentHeading = line;
      currentLines = [line];
    } else if (currentHeading.length > 0) {
      currentLines.push(line);
    }
  }
  if (currentHeading.length > 0 && currentLines.length > 0) {
    sections.push({ heading: currentHeading, text: currentLines.join('\n').trim() });
  }

  if (sections.length === 0) {
    return sliceUtf8Prefix(body, 1_800);
  }

  const keywords = buildScopeKeywords(scopePaths);
  if (keywords.length === 0) {
    return sections
      .slice(0, 4)
      .map((s) => s.text)
      .join('\n\n');
  }

  const matched = sections.filter((sec) => {
    const lower = sec.text.toLowerCase();
    return keywords.some((kw) => lower.includes(kw));
  });

  if (matched.length > 0) {
    return matched.map((s) => s.text).join('\n\n');
  }

  return sections
    .map((s) => s.heading)
    .slice(0, 10)
    .join('\n');
}

export function extractDesignSummaryOrRedlines(
  markdown: string,
  mode: 'summary-and-redlines' | 'contract-redlines',
): string {
  const cleaned = markdown.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/);
  const introLines: string[] = [];
  const sections: Array<{ readonly heading: string; readonly text: string }> = [];

  let currentHeading = '';
  let currentLines: string[] = [];

  for (const line of lines) {
    if (/^#{2,3}\s+/.test(line)) {
      if (currentHeading.length > 0) {
        sections.push({ heading: currentHeading, text: currentLines.join('\n').trim() });
      }
      currentHeading = line;
      currentLines = [line];
    } else if (currentHeading.length > 0) {
      currentLines.push(line);
    } else {
      introLines.push(line);
    }
  }
  if (currentHeading.length > 0) {
    sections.push({ heading: currentHeading, text: currentLines.join('\n').trim() });
  }

  const headingPattern =
    mode === 'contract-redlines'
      ? /契约|红线|回归|铁律|禁令|约束|边界|不变量|路由|权限|contract|redline|invariant|regression|rule|must|boundary/i
      : /哲学|铁律|原则|红线|契约|回归|禁令|约束|overview|philosophy|principle|redline|contract|rule|architecture/i;

  const matchedSections = sections.filter((sec) => headingPattern.test(sec.heading));
  const parts: string[] = [];
  const intro = introLines.join('\n').trim();
  if (intro.length > 0) {
    parts.push(sliceUtf8Prefix(intro, 900));
  }
  if (matchedSections.length > 0) {
    parts.push(...matchedSections.map((s) => s.text));
  } else if (sections.length > 0) {
    parts.push(sections[0]?.text ?? '');
  }

  return parts.filter((p) => p.length > 0).join('\n\n');
}

export function extractCoreSecurityBuildRules(markdown: string): string {
  const body = stripFrontmatterBlock(markdown);
  const lines = body.split(/\r?\n/);
  const sections: Array<{ readonly heading: string; readonly text: string }> = [];
  let currentHeading = '';
  let currentLines: string[] = [];

  for (const line of lines) {
    if (/^#{2,3}\s+/.test(line)) {
      if (currentHeading.length > 0) {
        sections.push({ heading: currentHeading, text: currentLines.join('\n').trim() });
      }
      currentHeading = line;
      currentLines = [line];
    } else if (currentHeading.length > 0) {
      currentLines.push(line);
    }
  }
  if (currentHeading.length > 0) {
    sections.push({ heading: currentHeading, text: currentLines.join('\n').trim() });
  }

  if (sections.length === 0) {
    return sliceUtf8Prefix(body, 2_400);
  }

  const coreRulePattern =
    /只读|授权|安全|构建|门禁|测试|发布|依赖|证据|unsafe|clippy|lint|typecheck|security|build|gate|verify|test/i;
  const matched = sections.filter((sec) => coreRulePattern.test(sec.text)).slice(0, 10);
  if (matched.length > 0) {
    return matched.map((s) => s.text).join('\n\n');
  }
  return sections
    .slice(0, 8)
    .map((s) => s.text)
    .join('\n\n');
}

function buildScriptRunnerCommand(scriptRelPath: string): string | null {
  const lower = scriptRelPath.toLowerCase();
  if (lower.endsWith('.mjs') || lower.endsWith('.js') || lower.endsWith('.cjs')) {
    return `node ${scriptRelPath}`;
  }
  if (lower.endsWith('.py')) {
    return `python ${scriptRelPath}`;
  }
  if (lower.endsWith('.ts')) {
    return `npx tsx ${scriptRelPath}`;
  }
  if (lower.endsWith('.ps1')) {
    return `pwsh -NoLogo -NoProfile -NonInteractive -File ${scriptRelPath}`;
  }
  if (lower.endsWith('.sh')) {
    return `bash ${scriptRelPath}`;
  }
  return null;
}

async function detectPackageManager(
  projectRealRoot: string,
  targetRel: string,
): Promise<'pnpm' | 'yarn' | 'npm'> {
  const prefix = targetRel === '.' ? '' : `${targetRel}/`;
  if (
    (await resolveSafeFileInProject(projectRealRoot, `${prefix}pnpm-lock.yaml`)) !== null ||
    (await resolveSafeFileInProject(projectRealRoot, `${prefix}pnpm-workspace.yaml`)) !== null ||
    (await resolveSafeFileInProject(projectRealRoot, 'pnpm-lock.yaml')) !== null
  ) {
    return 'pnpm';
  }
  if (
    (await resolveSafeFileInProject(projectRealRoot, `${prefix}yarn.lock`)) !== null ||
    (await resolveSafeFileInProject(projectRealRoot, 'yarn.lock')) !== null
  ) {
    return 'yarn';
  }
  return 'npm';
}

function formatPkgScriptCommand(
  pm: 'pnpm' | 'yarn' | 'npm',
  targetRel: string,
  scriptName: string,
): string {
  if (targetRel === '.') {
    return pm === 'yarn' ? `yarn ${scriptName}` : `${pm} run ${scriptName}`;
  }
  if (pm === 'pnpm') {
    return `pnpm --dir ${targetRel} run ${scriptName}`;
  }
  if (pm === 'yarn') {
    return `yarn --cwd ${targetRel} ${scriptName}`;
  }
  return `npm --prefix ${targetRel} run ${scriptName}`;
}

function parseMakefileTargets(makefileContent: string): Set<string> {
  const targets = new Set<string>();
  for (const rawLine of makefileContent.split(/\r?\n/)) {
    const match = /^([a-zA-Z0-9_-]+)\s*:(?!=)/.exec(rawLine);
    if (match !== null && match[1] !== undefined) {
      targets.add(match[1]);
    }
  }
  return targets;
}

async function discoverWorkspaceToolsAndChecks(
  projectRealRoot: string,
  scopePaths: readonly string[],
  isReviewerUx: boolean,
): Promise<{
  readonly workspaceTools: string[];
  readonly recommendedChecks: string[];
}> {
  const workspaceTools: string[] = [];
  const seenTools = new Set<string>();
  const addWorkspaceTool = (relPath: string): void => {
    if (!seenTools.has(relPath)) {
      seenTools.add(relPath);
      workspaceTools.push(relPath);
    }
  };

  const checks: string[] = [];
  const uxChecks: string[] = [];
  const seenChecks = new Set<string>();
  const addCheck = (cmd: string, isUx = false): void => {
    if (seenChecks.has(cmd)) {
      return;
    }
    seenChecks.add(cmd);
    if (isUx) {
      uxChecks.push(cmd);
    } else {
      checks.push(cmd);
    }
  };

  const scriptTargets = scopePaths.length > 0 ? ['.', ...scopePaths] : ['.'];
  const uniqueScriptTargets = [...new Set(scriptTargets)];

  // 1. Discover repository and scoped scripts/*(health|lint|check|test|verify|audit|guard|doctor|validate)*
  for (const target of uniqueScriptTargets) {
    const scriptsRelDir = target === '.' ? 'scripts' : `${target}/scripts`;
    const scriptsRealDir = await resolveSafeDirInProject(projectRealRoot, scriptsRelDir);
    if (scriptsRealDir === null) {
      continue;
    }
    let entries: Dirent[];
    try {
      entries = await readdir(scriptsRealDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of sorted) {
      if (entry.name.startsWith('.') || !SCRIPT_DISCOVERY_REGEX.test(entry.name)) {
        continue;
      }
      const relCandidate = `${scriptsRelDir}/${entry.name}`;
      const resolvedFile = await resolveSafeFileInProject(projectRealRoot, relCandidate);
      if (resolvedFile === null) {
        continue;
      }
      const runnerCmd = buildScriptRunnerCommand(resolvedFile.relPath);
      if (runnerCmd === null) {
        continue;
      }

      addWorkspaceTool(resolvedFile.relPath);

      if (/^test_.*\.py$/i.test(entry.name) || /guard/i.test(entry.name)) {
        continue;
      }
      if (
        target === '.' &&
        scopePaths.length > 0 &&
        !ROOT_SCOPED_CHECK_SCRIPT_REGEX.test(entry.name)
      ) {
        continue;
      }

      const isUxScript = /(ux|ui|visual|design|a11y)/i.test(entry.name);
      addCheck(runnerCmd, isUxScript);
    }
  }

  // 2. Discover standard manifest check entrypoints (package.json, Cargo.toml, pyproject.toml, Makefile)
  const targets = scopePaths.length > 0 ? scopePaths : ['.'];
  for (const target of targets) {
    const pkgRel = target === '.' ? 'package.json' : `${target}/package.json`;
    const pkgRaw = await safeReadProjectText(projectRealRoot, pkgRel);
    if (pkgRaw !== null) {
      try {
        const parsed = JSON.parse(pkgRaw) as { scripts?: Record<string, unknown> };
        const scriptsObj = parsed.scripts;
        if (scriptsObj !== undefined && typeof scriptsObj === 'object' && scriptsObj !== null) {
          const pm = await detectPackageManager(projectRealRoot, target);
          for (const key of ['gate', 'typecheck', 'lint', 'test', 'build']) {
            if (typeof scriptsObj[key] === 'string' && scriptsObj[key].trim().length > 0) {
              addCheck(formatPkgScriptCommand(pm, target, key));
            }
          }
        }
      } catch {
        // Ignore malformed package.json
      }
    }

    const cargoRel = target === '.' ? 'Cargo.toml' : `${target}/Cargo.toml`;
    if ((await resolveSafeFileInProject(projectRealRoot, cargoRel)) !== null) {
      if (target === '.') {
        addCheck('cargo check');
        addCheck('cargo test');
      } else {
        addCheck(`cargo check --manifest-path ${target}/Cargo.toml`);
        addCheck(`cargo test --manifest-path ${target}/Cargo.toml`);
      }
    }

    const pyprojectRel = target === '.' ? 'pyproject.toml' : `${target}/pyproject.toml`;
    const pyprojectRaw = await safeReadProjectText(projectRealRoot, pyprojectRel);
    if (pyprojectRaw !== null) {
      const targetArg = target === '.' ? '.' : target;
      let addedPythonCheck = false;
      if (/\bruff\b/i.test(pyprojectRaw)) {
        addCheck(`ruff check ${targetArg}`);
        addedPythonCheck = true;
      }
      if (/\bmypy\b/i.test(pyprojectRaw)) {
        addCheck(`mypy ${targetArg}`);
        addedPythonCheck = true;
      }
      if (/\bpytest\b/i.test(pyprojectRaw) || !addedPythonCheck) {
        addCheck(target === '.' ? 'pytest' : `pytest ${target}`);
      }
    }

    const makefileRel = target === '.' ? 'Makefile' : `${target}/Makefile`;
    const makefileRaw = await safeReadProjectText(projectRealRoot, makefileRel);
    if (makefileRaw !== null) {
      const makeTargets = parseMakefileTargets(makefileRaw);
      for (const key of ['gate', 'check', 'lint', 'typecheck', 'test', 'verify', 'build']) {
        if (makeTargets.has(key)) {
          addCheck(target === '.' ? `make ${key}` : `make -C ${target} ${key}`);
        }
      }
    }
  }

  const orderedChecks = isReviewerUx ? [...uxChecks, ...checks] : [...checks, ...uxChecks];
  return {
    workspaceTools,
    recommendedChecks: orderedChecks,
  };
}

function rankSkillForReviewerUx(skill: AvailableSkillSummary): number {
  if (UX_SKILL_NAME_REGEX.test(skill.name)) {
    return 2;
  }
  if (UX_SKILL_DESC_REGEX.test(skill.description)) {
    return 1;
  }
  return 0;
}

function findOverviewCanonicalDoc(canonicalDocs: readonly string[]): string | null {
  const primary = canonicalDocs.find((docPath) =>
    /(ARCHITECTURE|PROJECTS|OVERVIEW|ROADMAP)\.md$/i.test(basename(docPath)),
  );
  if (primary !== undefined) {
    return primary;
  }
  const fallback = canonicalDocs.find((docPath) => /INDEX\.md$/i.test(basename(docPath)));
  return fallback ?? null;
}

function findSecurityOrRulesCanonicalDoc(canonicalDocs: readonly string[]): string | null {
  const hit = canonicalDocs.find((docPath) =>
    /(RULES|SECURITY|CONTRIBUTING|INVARIANTS|STANDARDS)\.md$/i.test(basename(docPath)),
  );
  return hit ?? null;
}

function isCharterFileName(upperName: string): boolean {
  return upperName === 'AGENTS.MD' || upperName === 'CLAUDE.MD' || upperName === 'CONTRIBUTING.MD';
}

interface WeightedInlineDraft {
  readonly path: string;
  readonly section: string;
  readonly rawContent: string;
  readonly weight: number;
}

function clipTextToUtf8Budget(
  rawText: string,
  maxBytes: number,
): { readonly content: string; readonly truncated: boolean } {
  const trimmed = rawText.trim();
  if (Buffer.byteLength(trimmed, 'utf8') <= maxBytes) {
    return { content: trimmed, truncated: false };
  }
  if (maxBytes <= 32) {
    return { content: sliceUtf8Prefix(trimmed, Math.max(0, maxBytes)), truncated: true };
  }
  const suffix = '\n... [truncated; use read_file for full text]';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const head = sliceUtf8Prefix(trimmed, Math.max(0, maxBytes - suffixBytes));
  return {
    content: `${head.trimEnd()}${suffix}`,
    truncated: true,
  };
}

function allocateInlineBudgets(
  drafts: readonly WeightedInlineDraft[],
  totalRawByteBudget: number,
): InlineDocSnippet[] {
  if (drafts.length === 0) {
    return [];
  }
  if (totalRawByteBudget <= 0) {
    return drafts.map((d) => ({
      path: d.path,
      section: d.section,
      content: '',
      truncated: d.rawContent.length > 0,
    }));
  }

  const rawSizes = drafts.map((d) => Buffer.byteLength(d.rawContent.trim(), 'utf8'));
  const totalNeeded = rawSizes.reduce((acc, cur) => acc + cur, 0);
  if (totalNeeded <= totalRawByteBudget) {
    return drafts.map((d) => ({
      path: d.path,
      section: d.section,
      content: d.rawContent.trim(),
      truncated: false,
    }));
  }

  // Water-filling allocation: unused quota from shorter docs redistributes to longer specs
  const allocations = new Array<number>(drafts.length).fill(0);
  const settled = new Array<boolean>(drafts.length).fill(false);
  let remainingBudget = totalRawByteBudget;

  for (let round = 0; round < drafts.length; round += 1) {
    let unsettledWeightSum = 0;
    for (let i = 0; i < drafts.length; i += 1) {
      if (!settled[i]) {
        unsettledWeightSum += drafts[i]?.weight ?? 1;
      }
    }
    if (unsettledWeightSum <= 0 || remainingBudget <= 0) {
      break;
    }

    let anySettledThisRound = false;
    for (let i = 0; i < drafts.length; i += 1) {
      if (settled[i]) continue;
      const weight = drafts[i]?.weight ?? 1;
      const share = Math.floor((remainingBudget * weight) / unsettledWeightSum);
      const needed = rawSizes[i] ?? 0;
      if (needed <= share) {
        allocations[i] = needed;
        settled[i] = true;
        remainingBudget -= needed;
        anySettledThisRound = true;
      }
    }

    if (!anySettledThisRound) {
      for (let i = 0; i < drafts.length; i += 1) {
        if (settled[i]) continue;
        const weight = drafts[i]?.weight ?? 1;
        allocations[i] = Math.floor((remainingBudget * weight) / unsettledWeightSum);
        settled[i] = true;
      }
      break;
    }
  }

  return drafts.map((d, idx) => {
    const clipped = clipTextToUtf8Budget(d.rawContent, allocations[idx] ?? 0);
    return {
      path: d.path,
      section: d.section,
      content: clipped.content,
      truncated: clipped.truncated,
    };
  });
}

export const workspaceBootstrapTool: CodingMcpToolDescriptor = {
  name: 'workspace_bootstrap',
  description:
    'Aggregate project cold-start context: charter/architecture docs, recent handoff notes (72h), recommended verification commands, and available skills',
  inputSchema: WORKSPACE_BOOTSTRAP_SCHEMA,
  async execute(rawArgs, ctx): Promise<WorkspaceBootstrapResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'workspace_bootstrap',
        targetSummary: rawProject ?? '',
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(WORKSPACE_BOOTSTRAP_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'read');
        const projectRealRoot = await resolveSafeProjectRealRoot(project.rootPath);

        const role: BootstrapRole = args.role ?? 'implementer';
        const specialist: BootstrapSpecialist | undefined =
          role === 'reviewer' ? (args.specialist ?? 'core') : args.specialist;
        const isReviewerUx = role === 'reviewer' && specialist === 'ux';
        const maxChars = args.maxChars ?? DEFAULT_BOOTSTRAP_MAX_CHARS;

        // 1. Normalize and validate scopePaths within project boundary
        const rawScopeInputs: readonly string[] = args.scopePaths ?? [];
        const scopePaths: string[] = [];
        const seenScopes = new Set<string>();
        for (const item of rawScopeInputs) {
          const normalized = normalizeAndValidateScopeInput(item);
          if (normalized === null || seenScopes.has(normalized)) {
            continue;
          }
          const candidate = resolve(projectRealRoot, normalized);
          if (!isInsideRealRoot(projectRealRoot, candidate)) {
            throw new WmcError(
              'PATH_OUT_OF_BOUNDS',
              `scopePath escapes project root: ${normalized}`,
            );
          }
          try {
            const st = await lstat(candidate);
            if (st.isSymbolicLink()) {
              const realTarget = await realpath(candidate);
              if (!isInsideRealRoot(projectRealRoot, realTarget)) {
                throw new WmcError(
                  'SYMLINK_ESCAPE',
                  `scopePath points outside project root via symlink: ${normalized}`,
                );
              }
            }
          } catch (err: unknown) {
            if (isWmcError(err)) {
              throw err;
            }
          }
          seenScopes.add(normalized);
          scopePaths.push(normalized);
        }

        // 2. Discover root charter (AGENTS.md > CLAUDE.md > CONTRIBUTING.md)
        let rootCharter: string | null = null;
        for (const charterName of ROOT_CHARTER_CANDIDATES) {
          const hit = await findCaseInsensitiveFileInDir(
            projectRealRoot,
            projectRealRoot,
            charterName,
          );
          if (hit !== null) {
            rootCharter = hit.relPath;
            break;
          }
        }

        // 3. Discover workspace canonical documentation index
        const canonicalDocs = await discoverCanonicalDocs(projectRealRoot, rootCharter);

        // 4. Discover scoped documentation pointers per target sub-project
        const scopeTargets = scopePaths.length > 0 ? scopePaths : ['.'];
        const scopeDocs: ScopeDocGroup[] = [];
        for (const target of scopeTargets) {
          const docs = await discoverScopeDocsForTarget(projectRealRoot, target, rootCharter);
          if (docs.length > 0 || target !== '.') {
            scopeDocs.push({
              scopePath: target,
              docs,
            });
          }
        }

        // 5. Collect recent 72h handoff/notes, verification commands, and skills in parallel
        const memoryCapForBudget = Math.min(
          MAX_RECENT_MEMORY_BYTES,
          Math.max(512, Math.floor(maxChars * 0.25)),
        );
        const [recentMemory, toolsAndChecks, discoveredSkills] = await Promise.all([
          collectRecentMemory(projectRealRoot, scopePaths, memoryCapForBudget),
          discoverWorkspaceToolsAndChecks(projectRealRoot, scopePaths, isReviewerUx),
          discoverAvailableSkills(projectRealRoot, resolveConfiguredSkillRoots(ctx), {
            homeDir: ctx.homeDir,
          }),
        ]);

        let availableSkills = discoveredSkills;
        let highlightedSkills: string[] | undefined;
        if (isReviewerUx) {
          const ranked = discoveredSkills
            .map((skill, index) => ({
              skill,
              rank: rankSkillForReviewerUx(skill),
              index,
            }))
            .sort((a, b) => b.rank - a.rank || a.index - b.index);
          availableSkills = ranked.map((r) => r.skill);
          const matchedUxNames = ranked.filter((r) => r.rank > 0).map((r) => r.skill.name);
          if (matchedUxNames.length > 0) {
            highlightedSkills = matchedUxNames;
          }
        }

        // 6. Assemble role × specialist weighted inline document drafts
        const inlineDrafts: WeightedInlineDraft[] = [];
        const seenInlineKey = new Set<string>();
        const pushInline = (
          docPath: string,
          section: string,
          rawContent: string | null,
          weight: number,
        ): void => {
          if (rawContent === null || rawContent.trim().length === 0) {
            return;
          }
          const key = `${docPath}::${section}`;
          if (seenInlineKey.has(key)) {
            return;
          }
          seenInlineKey.add(key);
          inlineDrafts.push({
            path: docPath,
            section,
            rawContent,
            weight,
          });
        };

        if (rootCharter !== null) {
          const charterText = await safeReadProjectText(projectRealRoot, rootCharter);
          const charterWeight = isReviewerUx ? 16 : role === 'planner' ? 20 : 35;
          pushInline(rootCharter, 'root-charter', charterText, charterWeight);
        }

        if (role === 'planner') {
          const overviewDocPath = findOverviewCanonicalDoc(canonicalDocs);
          if (overviewDocPath !== null) {
            const overviewMd = await safeReadProjectText(projectRealRoot, overviewDocPath);
            if (overviewMd !== null) {
              const extracted = extractScopedOverviewSections(overviewMd, scopePaths);
              pushInline(overviewDocPath, 'scoped-overview', extracted, 18);
            }
          }

          for (const group of scopeDocs) {
            for (const docRel of group.docs) {
              const upper = basename(docRel).toUpperCase();
              if (isCharterFileName(upper)) {
                pushInline(
                  docRel,
                  'scope-charter',
                  await safeReadProjectText(projectRealRoot, docRel),
                  20,
                );
              } else if (upper === 'PRODUCT.MD') {
                pushInline(
                  docRel,
                  'product-spec',
                  await safeReadProjectText(projectRealRoot, docRel),
                  22,
                );
              } else if (upper === 'DESIGN.MD' || upper === 'ARCHITECTURE.MD') {
                const designText = await safeReadProjectText(projectRealRoot, docRel);
                if (designText !== null) {
                  pushInline(
                    docRel,
                    'design-summary-redlines',
                    extractDesignSummaryOrRedlines(designText, 'summary-and-redlines'),
                    20,
                  );
                }
              }
            }
          }
        } else if (isReviewerUx) {
          for (const group of scopeDocs) {
            for (const docRel of group.docs) {
              const upper = basename(docRel).toUpperCase();
              if (upper === 'PRODUCT.MD') {
                pushInline(
                  docRel,
                  'product-spec',
                  await safeReadProjectText(projectRealRoot, docRel),
                  24,
                );
              } else if (upper === 'DESIGN.MD') {
                pushInline(
                  docRel,
                  'design-full',
                  await safeReadProjectText(projectRealRoot, docRel),
                  60,
                );
              }
            }
          }
        } else if (role === 'reviewer') {
          for (const group of scopeDocs) {
            for (const docRel of group.docs) {
              const upper = basename(docRel).toUpperCase();
              if (isCharterFileName(upper)) {
                pushInline(
                  docRel,
                  'scope-charter',
                  await safeReadProjectText(projectRealRoot, docRel),
                  32,
                );
              } else if (
                specialist === 'contract' &&
                (upper === 'DESIGN.MD' || upper === 'ARCHITECTURE.MD')
              ) {
                const designText = await safeReadProjectText(projectRealRoot, docRel);
                if (designText !== null) {
                  pushInline(
                    docRel,
                    'design-contract-redlines',
                    extractDesignSummaryOrRedlines(designText, 'contract-redlines'),
                    38,
                  );
                }
              }
            }
          }

          if (specialist === 'core') {
            const rulesDocPath = findSecurityOrRulesCanonicalDoc(canonicalDocs);
            if (rulesDocPath !== null) {
              const rulesText = await safeReadProjectText(projectRealRoot, rulesDocPath);
              if (rulesText !== null) {
                pushInline(
                  rulesDocPath,
                  'core-security-build-rules',
                  extractCoreSecurityBuildRules(rulesText),
                  38,
                );
              }
            }
          }
        } else {
          // implementer (default): inline root charter + scoped charter docs; keep design/product/docs as pointers
          for (const group of scopeDocs) {
            for (const docRel of group.docs) {
              const upper = basename(docRel).toUpperCase();
              if (isCharterFileName(upper)) {
                pushInline(
                  docRel,
                  'scope-charter',
                  await safeReadProjectText(projectRealRoot, docRel),
                  55,
                );
              }
            }
          }
        }

        // 7. Enforce hard UTF-8 serialized byte budget (totalBytes <= maxChars)
        let trimmedSkills = availableSkills;
        let trimmedMemory = recentMemory;
        let skillsOrMemoryTruncated = false;

        const buildEnvelope = (
          inlineDocs: readonly InlineDocSnippet[],
          truncatedFlag: boolean,
          measuredBytes: number,
        ): WorkspaceBootstrapResult => ({
          project: project.alias,
          role,
          ...(specialist !== undefined ? { specialist } : {}),
          scopePaths,
          rootCharter,
          canonicalDocs,
          scopeDocs,
          inlineDocs,
          recentMemory: trimmedMemory,
          workspaceTools: toolsAndChecks.workspaceTools,
          recommendedChecks: toolsAndChecks.recommendedChecks,
          availableSkills: trimmedSkills,
          ...(highlightedSkills !== undefined ? { highlightedSkills } : {}),
          truncated: truncatedFlag,
          totalBytes: measuredBytes,
          maxChars,
        });

        const emptyInlinePlaceholders: InlineDocSnippet[] = inlineDrafts.map((d) => ({
          path: d.path,
          section: d.section,
          content: '',
          truncated: false,
        }));

        let skeletonBytes = Buffer.byteLength(
          JSON.stringify(buildEnvelope(emptyInlinePlaceholders, true, maxChars)),
          'utf8',
        );
        const maxMetadataBytes = Math.floor(maxChars * 0.55);
        while (skeletonBytes > maxMetadataBytes && trimmedSkills.length > 6) {
          trimmedSkills = trimmedSkills.slice(0, Math.max(6, trimmedSkills.length - 4));
          skillsOrMemoryTruncated = true;
          skeletonBytes = Buffer.byteLength(
            JSON.stringify(buildEnvelope(emptyInlinePlaceholders, true, maxChars)),
            'utf8',
          );
        }
        while (skeletonBytes > maxChars - 256 && trimmedMemory.length > 1) {
          trimmedMemory = trimmedMemory.slice(0, trimmedMemory.length - 1);
          skillsOrMemoryTruncated = true;
          skeletonBytes = Buffer.byteLength(
            JSON.stringify(buildEnvelope(emptyInlinePlaceholders, true, maxChars)),
            'utf8',
          );
        }

        let inlineRawBudget = Math.max(0, Math.floor((maxChars - skeletonBytes - 64) * 0.92));
        let inlineDocs = allocateInlineBudgets(inlineDrafts, inlineRawBudget);
        let anyTruncated =
          skillsOrMemoryTruncated || inlineDocs.some((snippet) => snippet.truncated);
        let candidateResult = buildEnvelope(inlineDocs, anyTruncated, maxChars);
        let serializedBytes = Buffer.byteLength(JSON.stringify(candidateResult), 'utf8');

        let guardStep = 0;
        while (serializedBytes > maxChars && guardStep < 12) {
          guardStep += 1;
          const overflow = serializedBytes - maxChars;
          if (inlineRawBudget > 0) {
            inlineRawBudget = Math.max(0, inlineRawBudget - Math.max(overflow + 64, 160));
            inlineDocs = allocateInlineBudgets(inlineDrafts, inlineRawBudget);
          } else if (trimmedSkills.length > 0) {
            trimmedSkills = trimmedSkills.slice(0, Math.max(0, trimmedSkills.length - 2));
            skillsOrMemoryTruncated = true;
          } else if (trimmedMemory.length > 0) {
            trimmedMemory = trimmedMemory.slice(0, trimmedMemory.length - 1);
            skillsOrMemoryTruncated = true;
          } else {
            break;
          }
          anyTruncated = skillsOrMemoryTruncated || inlineDocs.some((snippet) => snippet.truncated);
          candidateResult = buildEnvelope(inlineDocs, anyTruncated, maxChars);
          serializedBytes = Buffer.byteLength(JSON.stringify(candidateResult), 'utf8');
        }

        let finalResult = buildEnvelope(inlineDocs, anyTruncated, serializedBytes);
        const actualFinalBytes = Buffer.byteLength(JSON.stringify(finalResult), 'utf8');
        if (actualFinalBytes !== serializedBytes && actualFinalBytes <= maxChars) {
          finalResult = buildEnvelope(inlineDocs, anyTruncated, actualFinalBytes);
        }

        return {
          value: finalResult,
          resultSummary: `workspace_bootstrap [${role}${specialist !== undefined ? `/${specialist}` : ''}] scope=${scopePaths.join(',') || '.'} inline=${inlineDocs.length} notes=${trimmedMemory.length} skills=${trimmedSkills.length} (${finalResult.totalBytes}B)`,
        };
      },
    );
  },
};
