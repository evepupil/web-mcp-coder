import { posix, resolve } from 'node:path';
import { type BoardTask, type BoardTaskStatus, WmcError } from '@wmc/shared';

const ACTIVE_LOCK_STATUSES: ReadonlySet<BoardTaskStatus> = new Set([
  'pending',
  'in_progress',
  'review',
  'blocked',
]);

const MENTION_PATTERN = /(?:^|[\s(（[【,;，；])@([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})/gu;

export interface PathLockConflict {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly assignee: string | null;
  readonly lockedPath: string;
  readonly requestedPath: string;
}

export interface GlobalBoardLockEntry {
  readonly boardId: string;
  readonly projectAlias: string;
  readonly projectRootPath: string | null;
  readonly tasks: readonly BoardTask[];
}

export interface GlobalPathLockConflict extends PathLockConflict {
  readonly boardId: string;
  readonly projectAlias: string;
}

/**
 * Normalizes a relative lock path to POSIX format; rejects empty strings, null bytes,
 * absolute paths, Windows drive prefixes, root `.`, and `..` directory traversal.
 */
export function normalizeRelativeLockPath(rawPath: string): string {
  const replaced = rawPath.trim().replaceAll('\\', '/');
  if (replaced.length === 0 || replaced.includes('\0')) {
    throw new WmcError('BOARD_ERROR', 'Exclusive lock path must not be empty');
  }
  if (replaced.startsWith('/') || /^[a-zA-Z]:/u.test(replaced)) {
    throw new WmcError(
      'BOARD_ERROR',
      `Exclusive lock path must be relative to the project root: ${rawPath}`,
    );
  }

  const trimmedEdges = replaced.replace(/^\/+|\/+$/gu, '');
  const normalized = posix.normalize(trimmedEdges);
  if (
    normalized.length === 0 ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../')
  ) {
    throw new WmcError(
      'BOARD_ERROR',
      `Exclusive lock path cannot target the project root or escape the sandbox: ${rawPath}`,
    );
  }

  return normalized;
}

export function normalizeExclusivePaths(rawPaths: readonly string[] | undefined): string[] {
  if (rawPaths === undefined || rawPaths.length === 0) {
    return [];
  }
  const normalized = rawPaths.map((item) => normalizeRelativeLockPath(item));
  return [...new Set(normalized)];
}

/**
 * Normalizes board scope paths (allowing empty or `.` to indicate the full repository).
 */
export function normalizeScopePaths(rawPaths: readonly string[] | undefined): string[] {
  if (rawPaths === undefined || rawPaths.length === 0) {
    return [];
  }
  const result: string[] = [];
  for (const item of rawPaths) {
    const trimmed = item.trim();
    if (trimmed.length === 0 || trimmed === '.' || trimmed === './') {
      continue;
    }
    result.push(normalizeRelativeLockPath(trimmed));
  }
  return [...new Set(result)];
}

/**
 * Resolves a project root and normalized relative path into an in-memory canonical physical key
 * (preserving case-insensitive Windows drive/UNC comparisons).
 * Never include the returned physical path in external error payloads or tool responses.
 */
export function toCanonicalPhysicalLockPath(
  projectRootPath: string,
  normalizedRelPath = '',
): string {
  const cleanRoot = projectRootPath.trim().replaceAll('\\', '/').replace(/\/+$/u, '');
  const cleanRel = normalizedRelPath
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/gu, '');
  const isWindowsRoot = /^[a-zA-Z]:(?:\/|$)/u.test(cleanRoot) || cleanRoot.startsWith('//');

  if (isWindowsRoot) {
    const joined =
      cleanRel.length > 0
        ? posix.normalize(`${cleanRoot}/${cleanRel}`)
        : posix.normalize(cleanRoot);
    const trimmed = joined.length > 2 ? joined.replace(/\/+$/u, '') : joined;
    return trimmed.toLowerCase();
  }

  const resolved = resolve(projectRootPath, cleanRel).replaceAll('\\', '/');
  const trimmed = resolved.length > 1 ? resolved.replace(/\/+$/u, '') : resolved;
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/**
 * Checks whether two normalized paths are identical or have an ancestor-descendant prefix relationship
 * (`src/a` and `src/ab` do not overlap).
 */
export function doLockPathsOverlap(a: string, b: string): boolean {
  if (a === b) {
    return true;
  }
  if (a === '/' || b === '/') {
    return true;
  }
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function isTaskLockActive(status: BoardTaskStatus): boolean {
  return ACTIVE_LOCK_STATUSES.has(status);
}

/**
 * Finds the first overlapping exclusive path conflict within a single board's tasks.
 * Tasks assigned to the same non-empty `actor` do not self-conflict.
 */
export function findPathLockConflicts(
  requestedPaths: readonly string[],
  tasks: readonly BoardTask[],
  actor: string | null,
  excludeTaskId?: string,
): PathLockConflict | null {
  if (requestedPaths.length === 0) {
    return null;
  }

  const normalizedActor = actor !== null && actor.trim().length > 0 ? actor.trim() : null;

  for (const task of tasks) {
    if (excludeTaskId !== undefined && task.id === excludeTaskId) {
      continue;
    }
    if (!isTaskLockActive(task.status) || task.exclusivePaths.length === 0) {
      continue;
    }
    if (normalizedActor !== null && task.assignee === normalizedActor) {
      continue;
    }

    for (const lockedPath of task.exclusivePaths) {
      for (const requestedPath of requestedPaths) {
        if (doLockPathsOverlap(requestedPath, lockedPath)) {
          return {
            taskId: task.id,
            taskTitle: task.title,
            assignee: task.assignee,
            lockedPath,
            requestedPath,
          };
        }
      }
    }
  }

  return null;
}

/**
 * Checks exclusive path overlap across all active boards on the host using canonical physical paths:
 * - Within the same board (`entry.boardId === currentBoardId`), the same non-empty `actor` and `excludeTaskId` are exempted;
 * - Across different boards (`entry.boardId !== currentBoardId`), locks are strictly mutually exclusive even if actor handles match;
 * - Returned conflict metadata exposes only relative paths and board/task identifiers (zero host absolute path leakage).
 */
export function findGlobalPathLockConflicts(
  targetProjectAlias: string,
  targetProjectRootPath: string | null,
  requestedPaths: readonly string[],
  activeBoards: readonly GlobalBoardLockEntry[],
  options?: {
    readonly currentBoardId?: string | null | undefined;
    readonly actor?: string | null | undefined;
    readonly excludeTaskId?: string | undefined;
  },
): GlobalPathLockConflict | null {
  if (requestedPaths.length === 0 || activeBoards.length === 0) {
    return null;
  }

  const normalizedActor =
    options?.actor !== undefined && options.actor !== null && options.actor.trim().length > 0
      ? options.actor.trim()
      : null;
  const currentBoardId = options?.currentBoardId ?? null;

  const requestedPhysical = requestedPaths.map((relPath) =>
    targetProjectRootPath !== null
      ? toCanonicalPhysicalLockPath(targetProjectRootPath, relPath)
      : null,
  );

  for (const entry of activeBoards) {
    const isSameBoard = currentBoardId !== null && entry.boardId === currentBoardId;

    for (const task of entry.tasks) {
      if (
        isSameBoard &&
        options?.excludeTaskId !== undefined &&
        task.id === options.excludeTaskId
      ) {
        continue;
      }
      if (!isTaskLockActive(task.status) || task.exclusivePaths.length === 0) {
        continue;
      }
      if (isSameBoard && normalizedActor !== null && task.assignee === normalizedActor) {
        continue;
      }

      for (const lockedPath of task.exclusivePaths) {
        const lockedPhysical =
          entry.projectRootPath !== null
            ? toCanonicalPhysicalLockPath(entry.projectRootPath, lockedPath)
            : null;

        for (let idx = 0; idx < requestedPaths.length; idx += 1) {
          const requestedPath = requestedPaths[idx];
          if (requestedPath === undefined) {
            continue;
          }
          const reqPhys = requestedPhysical[idx] ?? null;

          let overlaps = false;
          if (reqPhys !== null && lockedPhysical !== null) {
            overlaps = doLockPathsOverlap(reqPhys, lockedPhysical);
          } else if (entry.projectAlias === targetProjectAlias) {
            overlaps = doLockPathsOverlap(requestedPath, lockedPath);
          }

          if (overlaps) {
            return {
              boardId: entry.boardId,
              projectAlias: entry.projectAlias,
              taskId: task.id,
              taskTitle: task.title,
              assignee: task.assignee,
              lockedPath,
              requestedPath,
            };
          }
        }
      }
    }
  }

  return null;
}

/**
 * Extracts `@actor` mentions from message text and merges them with explicit mentions.
 */
export function extractMentions(body: string, explicitMentions?: readonly string[]): string[] {
  const result = new Set<string>();
  for (const item of explicitMentions ?? []) {
    const trimmed = item.trim().replace(/^@+/u, '');
    if (trimmed.length > 0) {
      result.add(trimmed);
    }
  }

  MENTION_PATTERN.lastIndex = 0;
  let match = MENTION_PATTERN.exec(body);
  while (match !== null) {
    const handle = match[1]?.trim();
    if (handle && handle.length > 0) {
      result.add(handle);
    }
    match = MENTION_PATTERN.exec(body);
  }

  return [...result];
}
