export {
  BoardService,
  type BoardServiceOptions,
  type RemoteBoardSnapshotResult,
} from './board-service.js';
export {
  type GlobalBoardLockEntry,
  type GlobalPathLockConflict,
  type PathLockConflict,
  doLockPathsOverlap,
  extractMentions,
  findGlobalPathLockConflicts,
  findPathLockConflicts,
  isTaskLockActive,
  normalizeExclusivePaths,
  normalizeRelativeLockPath,
  normalizeScopePaths,
  toCanonicalPhysicalLockPath,
} from './path-lock.js';
