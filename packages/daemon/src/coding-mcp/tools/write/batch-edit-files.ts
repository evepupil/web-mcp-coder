import { readFile, stat } from 'node:fs/promises';
import { WmcError, isWmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import {
  atomicWriteFile,
  formatRelativePath,
  isBinaryBuffer,
  mapFsError,
} from '../../helpers/fs-utils.js';
import { sliceUtf8Prefix } from '../../helpers/text-output.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';
import { applyExactEdits, buildUnifiedDiff } from './patch.js';

export const MAX_BATCH_EDIT_FILES = 50;
export const MAX_EDITS_PER_FILE = 200;
export const FAILURE_CONTEXT_RADIUS_LINES = 5;
export const MAX_FAILURE_CONTEXT_BYTES = 2_048;

const WIRE_BATCH_EDIT_FILES_SCHEMA = {
  project: z.string(),
  files: z.array(
    z.object({
      path: z.string(),
      edits: z.array(
        z.object({
          oldText: z.string(),
          newText: z.string(),
          replaceAll: z.boolean().optional(),
        }),
      ),
    }),
  ),
  dryRun: z.boolean().optional(),
  bestEffort: z.boolean().optional(),
};

const BATCH_TEXT_EDIT_SCHEMA = z.object({
  oldText: z.string().min(1),
  newText: z.string(),
  replaceAll: z.boolean().optional(),
});

const BATCH_FILE_EDIT_SCHEMA = z.object({
  path: z.string().min(1),
  edits: z.array(BATCH_TEXT_EDIT_SCHEMA).min(1).max(MAX_EDITS_PER_FILE),
});

const BATCH_EDIT_FILES_SCHEMA = {
  project: z.string().min(1),
  files: z.array(BATCH_FILE_EDIT_SCHEMA).min(1).max(MAX_BATCH_EDIT_FILES),
  dryRun: z.boolean().optional(),
  bestEffort: z.boolean().optional(),
  includeDiff: z.boolean().optional(),
};

export interface BatchEditFileOutcome {
  readonly path: string;
  readonly status: 'applied' | 'dry_run' | 'error';
  readonly replacements: number;
  readonly diff?: string;
  readonly error?: string;
  readonly failedEditIndex?: number;
  readonly failedHunkIndex?: number;
  readonly context?: string;
}

export interface BatchEditFilesResult {
  readonly project: string;
  readonly dryRun: boolean;
  readonly bestEffort: boolean;
  readonly filesEdited: number;
  readonly totalReplacements: number;
  readonly results: readonly BatchEditFileOutcome[];
}

export interface BatchEditFilesDeps {
  readonly writeFileFn?: (filePath: string, content: string) => Promise<void>;
}

interface PreparedFileWrite {
  readonly displayPath: string;
  readonly resolvedPath: string;
  readonly beforeContent: string;
  readonly afterContent: string;
  readonly replacements: number;
  readonly diffText: string;
}

export interface NearbyEditContext {
  readonly anchorLine: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly context: string;
}

/**
 * 在编辑匹配失败时定位目标文件中最接近 oldText 的锚点区域，并抽取前后各 ±5 行带行号上下文（上限 2KB）。
 */
export function extractNearbyEditContext(
  content: string,
  failedOldText: string,
): NearbyEditContext {
  if (content.length === 0) {
    return { anchorLine: 1, startLine: 1, endLine: 1, context: '' };
  }

  const fileLines = content.split(/\r?\n/u);
  const totalLines = fileLines.length;
  let anchorStart = 1;
  let anchorEnd = 1;

  const exactIdx = failedOldText.length > 0 ? content.indexOf(failedOldText) : -1;
  if (exactIdx >= 0) {
    anchorStart = content.slice(0, exactIdx).split(/\r?\n/u).length;
    const needleLineCount = failedOldText.split(/\r?\n/u).length;
    anchorEnd = Math.min(totalLines, anchorStart + Math.min(needleLineCount - 1, 8));
  } else {
    const needleTrimmed = failedOldText
      .split(/\r?\n/u)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const tokens = [
      ...new Set(failedOldText.match(/[a-zA-Z0-9_$\u4e00-\u9fa5]{2,}/gu) ?? []),
    ].slice(0, 24);
    const lowerTokens = tokens.map((t) => t.toLowerCase());
    const winLen = Math.max(1, Math.min(needleTrimmed.length, 6));

    let bestScore = 0;
    let bestLineIdx = 0;

    for (let i = 0; i < totalLines; i += 1) {
      let score = 0;
      for (let k = 0; k < winLen && i + k < totalLines; k += 1) {
        const candidateTrim = (fileLines[i + k] ?? '').trim();
        if (candidateTrim.length === 0) {
          continue;
        }
        const expected = needleTrimmed[k];
        if (expected !== undefined && candidateTrim === expected) {
          score += 24;
        } else if (
          expected !== undefined &&
          candidateTrim.length >= 4 &&
          expected.length >= 4 &&
          (candidateTrim.includes(expected) || expected.includes(candidateTrim))
        ) {
          score += 12;
        } else if (candidateTrim.length >= 3 && needleTrimmed.includes(candidateTrim)) {
          score += 8;
        }
      }

      const rawLine = fileLines[i] ?? '';
      if (rawLine.length > 0 && tokens.length > 0) {
        const lowerLine = rawLine.toLowerCase();
        for (let tIdx = 0; tIdx < tokens.length; tIdx += 1) {
          const tok = tokens[tIdx];
          const lowTok = lowerTokens[tIdx];
          if (tok !== undefined && rawLine.includes(tok)) {
            score += 3;
          } else if (lowTok !== undefined && lowerLine.includes(lowTok)) {
            score += 2;
          }
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestLineIdx = i;
      }
    }

    anchorStart = bestLineIdx + 1;
    const span = bestScore > 0 ? Math.max(0, Math.min(needleTrimmed.length - 1, 5)) : 0;
    anchorEnd = Math.min(totalLines, anchorStart + span);
  }

  const startLine = Math.max(1, anchorStart - FAILURE_CONTEXT_RADIUS_LINES);
  const endLine = Math.min(totalLines, anchorEnd + FAILURE_CONTEXT_RADIUS_LINES);
  const numbered: string[] = [];
  for (let lineNo = startLine; lineNo <= endLine; lineNo += 1) {
    numbered.push(`${lineNo}: ${fileLines[lineNo - 1] ?? ''}`);
  }

  const context = sliceUtf8Prefix(numbered.join('\n'), MAX_FAILURE_CONTEXT_BYTES);
  return {
    anchorLine: anchorStart,
    startLine,
    endLine,
    context,
  };
}

async function prepareSingleFileEdit(
  projectRoot: string,
  relPath: string,
  fileIndex: number,
  editOffset: number,
  edits: readonly z.infer<typeof BATCH_TEXT_EDIT_SCHEMA>[],
): Promise<PreparedFileWrite> {
  const resolved = await resolveProjectPath(projectRoot, relPath);
  const displayPath = formatRelativePath(resolved.relativePath);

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

  const beforeContent = buffer.toString('utf8');
  let appliedContent: string;
  let replacements: number;
  try {
    const applied = applyExactEdits(beforeContent, edits);
    appliedContent = applied.content;
    replacements = applied.replacements;
  } catch (err: unknown) {
    if (
      isWmcError(err) &&
      (err.code === 'EDIT_MATCH_NOT_FOUND' || err.code === 'EDIT_MATCH_AMBIGUOUS')
    ) {
      const failedHunkIndex =
        typeof err.details?.editIndex === 'number' ? err.details.editIndex : 0;
      const failedEditIndex = editOffset + failedHunkIndex;
      const intermediateContent =
        failedHunkIndex > 0
          ? applyExactEdits(beforeContent, edits.slice(0, failedHunkIndex)).content
          : beforeContent;
      const failedOldText = edits[failedHunkIndex]?.oldText ?? '';
      const nearby = extractNearbyEditContext(intermediateContent, failedOldText);
      const contextHeader = `Context (${displayPath}:${nearby.startLine}-${nearby.endLine}):`;
      const enrichedMessage =
        nearby.context.length > 0
          ? `${err.message} (path=${displayPath}, failedEditIndex=${failedEditIndex}, failedHunkIndex=${failedHunkIndex})\n${contextHeader}\n${nearby.context}`
          : `${err.message} (path=${displayPath}, failedEditIndex=${failedEditIndex}, failedHunkIndex=${failedHunkIndex})`;

      throw new WmcError(err.code, enrichedMessage, {
        cause: err,
        details: {
          ...err.details,
          failedPath: displayPath,
          failedFileIndex: fileIndex,
          failedEditIndex,
          failedHunkIndex,
          anchorLine: nearby.anchorLine,
          contextStartLine: nearby.startLine,
          contextEndLine: nearby.endLine,
          context: nearby.context,
        },
      });
    }
    throw err;
  }

  const diffText = buildUnifiedDiff(displayPath, beforeContent, appliedContent);
  return {
    displayPath,
    resolvedPath: resolved.resolvedPath,
    beforeContent,
    afterContent: appliedContent,
    replacements,
    diffText,
  };
}

/**
 * 构建批量跨文件精确编辑工具，支持写入注入以便测试中途写入故障时的 100% 原子回滚。
 */
export function createBatchEditFilesTool(deps?: BatchEditFilesDeps): CodingMcpToolDescriptor {
  const writeFileImpl = deps?.writeFileFn ?? atomicWriteFile;

  return {
    name: 'batch_edit_files',
    description: 'Atomic multi-file edits',
    inputSchema: WIRE_BATCH_EDIT_FILES_SCHEMA,
    async execute(rawArgs, ctx): Promise<BatchEditFilesResult> {
      const rawProject = readOptionalStringArg(rawArgs, 'project');

      return ctx.auditor.execute<BatchEditFilesResult>(
        {
          source: resolveToolSource(ctx),
          projectAlias: rawProject,
          toolName: 'batch_edit_files',
          targetSummary: rawProject ?? 'batch_edit_files',
          args: rawArgs,
        },
        async () => {
          const args = parseToolArgs(BATCH_EDIT_FILES_SCHEMA, rawArgs);
          const project = ctx.projectService.assertAccess(args.project, 'write');
          const dryRun = args.dryRun === true;
          const bestEffort = args.bestEffort === true;
          const includeDiff = args.includeDiff === true;

          if (!bestEffort) {
            const prepared: PreparedFileWrite[] = [];
            const seenPaths = new Set<string>();
            let editOffset = 0;

            for (let fileIdx = 0; fileIdx < args.files.length; fileIdx += 1) {
              const item = args.files[fileIdx];
              if (item === undefined) {
                continue;
              }
              const prep = await prepareSingleFileEdit(
                project.rootPath,
                item.path,
                fileIdx,
                editOffset,
                item.edits,
              );
              if (seenPaths.has(prep.displayPath)) {
                throw new WmcError(
                  'INVALID_ARGUMENT',
                  `同批存在重复文件 ${prep.displayPath}，请合并到同一项 edits 内`,
                );
              }
              seenPaths.add(prep.displayPath);
              prepared.push(prep);
              editOffset += item.edits.length;
            }

            if (!dryRun) {
              const written: PreparedFileWrite[] = [];
              for (const item of prepared) {
                try {
                  await writeFileImpl(item.resolvedPath, item.afterContent);
                  written.push(item);
                } catch (writeErr: unknown) {
                  const rollbackErrors: string[] = [];
                  for (let i = written.length - 1; i >= 0; i -= 1) {
                    const prev = written[i];
                    if (prev === undefined) {
                      continue;
                    }
                    try {
                      await atomicWriteFile(prev.resolvedPath, prev.beforeContent);
                    } catch (rbErr: unknown) {
                      const rbMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
                      rollbackErrors.push(`${prev.displayPath}: ${rbMsg}`);
                    }
                  }
                  const errMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
                  throw new WmcError(
                    'INTERNAL_ERROR',
                    `批量写入 ${item.displayPath} 失败（${errMsg}），已回滚前 ${written.length} 个文件${
                      rollbackErrors.length > 0 ? `；回滚异常: ${rollbackErrors.join('; ')}` : ''
                    }`,
                    {
                      cause: writeErr,
                      details: {
                        failedPath: item.displayPath,
                        rolledBackPaths: written.map((w) => w.displayPath),
                        rollbackErrors,
                      },
                    },
                  );
                }
              }
            }

            const results: BatchEditFileOutcome[] = prepared.map((item) => ({
              path: item.displayPath,
              status: dryRun ? 'dry_run' : 'applied',
              replacements: item.replacements,
              ...(includeDiff ? { diff: item.diffText } : {}),
            }));
            const totalReplacements = prepared.reduce((sum, item) => sum + item.replacements, 0);
            const combinedDiff = prepared
              .map((item) => item.diffText)
              .filter((d) => d.length > 0)
              .join('\n');

            return {
              value: {
                project: project.alias,
                dryRun,
                bestEffort: false,
                filesEdited: prepared.length,
                totalReplacements,
                results,
              },
              resultSummary: `${dryRun ? '预演' : '批量编辑'} ${prepared.length} 个文件，完成 ${totalReplacements} 处替换`,
              diffText: !dryRun && combinedDiff.length > 0 ? combinedDiff : null,
            };
          }

          // bestEffort 模式：逐文件独立校验锁、匹配并提交，失败项不中断有效文件
          const results: BatchEditFileOutcome[] = [];
          const diffs: string[] = [];
          let filesEdited = 0;
          let totalReplacements = 0;
          let editOffset = 0;

          for (let fileIdx = 0; fileIdx < args.files.length; fileIdx += 1) {
            const item = args.files[fileIdx];
            if (item === undefined) {
              continue;
            }
            try {
              const prep = await prepareSingleFileEdit(
                project.rootPath,
                item.path,
                fileIdx,
                editOffset,
                item.edits,
              );
              if (!dryRun) {
                await writeFileImpl(prep.resolvedPath, prep.afterContent);
              }
              filesEdited += 1;
              totalReplacements += prep.replacements;
              if (prep.diffText.length > 0) {
                diffs.push(prep.diffText);
              }
              results.push({
                path: prep.displayPath,
                status: dryRun ? 'dry_run' : 'applied',
                replacements: prep.replacements,
                ...(includeDiff ? { diff: prep.diffText } : {}),
              });
            } catch (err: unknown) {
              const msg = isWmcError(err)
                ? `${err.code}: ${err.message}`
                : err instanceof Error
                  ? err.message
                  : String(err);
              const failedEditIndex =
                isWmcError(err) && typeof err.details?.failedEditIndex === 'number'
                  ? err.details.failedEditIndex
                  : undefined;
              const failedHunkIndex =
                isWmcError(err) && typeof err.details?.failedHunkIndex === 'number'
                  ? err.details.failedHunkIndex
                  : undefined;
              const context =
                isWmcError(err) && typeof err.details?.context === 'string'
                  ? err.details.context
                  : undefined;
              results.push({
                path: item.path,
                status: 'error',
                replacements: 0,
                error: msg,
                ...(failedEditIndex !== undefined ? { failedEditIndex } : {}),
                ...(failedHunkIndex !== undefined ? { failedHunkIndex } : {}),
                ...(context !== undefined ? { context } : {}),
              });
            }
            editOffset += item.edits.length;
          }

          const combinedDiff = diffs.join('\n');
          return {
            value: {
              project: project.alias,
              dryRun,
              bestEffort: true,
              filesEdited,
              totalReplacements,
              results,
            },
            resultSummary: `尽力模式处理 ${args.files.length} 个文件，成功 ${filesEdited} 个 (${totalReplacements} 处替换)`,
            diffText: !dryRun && combinedDiff.length > 0 ? combinedDiff : null,
          };
        },
      );
    },
  };
}

export const batchEditFilesTool: CodingMcpToolDescriptor = createBatchEditFilesTool();
