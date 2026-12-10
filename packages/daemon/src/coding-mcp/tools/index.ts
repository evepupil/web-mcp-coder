import type { CodingMcpToolDescriptor } from '../types.js';
import { runChecksTool } from './exec/run-checks.js';
import { runCommandTool } from './exec/run-command.js';
import { gitStatusDiffTool } from './git/git-status-diff.js';
import { deletePathTool } from './path/delete-path.js';
import { movePathTool } from './path/move-path.js';
import { batchSearchTool } from './read/batch-search.js';
import { listDirectoryTool } from './read/list-directory.js';
import { listProjectsTool } from './read/list-projects.js';
import { quickOutlineTool } from './read/quick-outline.js';
import { readFileTool } from './read/read-file.js';
import { searchFilesTool } from './read/search-files.js';
import { batchEditFilesTool } from './write/batch-edit-files.js';
import { editFileTool } from './write/edit-file.js';
import { writeFileTool } from './write/write-file.js';

export const CODING_MCP_TOOLS: readonly CodingMcpToolDescriptor[] = [
  listProjectsTool,
  listDirectoryTool,
  readFileTool,
  searchFilesTool,
  batchSearchTool,
  quickOutlineTool,
  gitStatusDiffTool,
  writeFileTool,
  editFileTool,
  batchEditFilesTool,
  movePathTool,
  deletePathTool,
  runCommandTool,
  runChecksTool,
];

export {
  type CheckCommandOutcome,
  type RunChecksResult,
  runChecksTool,
} from './exec/run-checks.js';
export { type RunCommandResult, runCommandTool } from './exec/run-command.js';
export { type GitStatusDiffResult, gitStatusDiffTool } from './git/git-status-diff.js';
export { type DeletePathResult, deletePathTool } from './path/delete-path.js';
export { type MovePathResult, movePathTool } from './path/move-path.js';
export {
  type BatchQueryOutcome,
  type BatchSearchResult,
  batchSearchTool,
} from './read/batch-search.js';
export {
  type DirectoryEntryItem,
  type ListDirectoryResult,
  listDirectoryTool,
} from './read/list-directory.js';
export {
  type ListProjectsResult,
  type PublicProjectSummary,
  listProjectsTool,
} from './read/list-projects.js';
export {
  type QuickOutlineResult,
  quickOutlineTool,
} from './read/quick-outline.js';
export { type ReadFileResult, readFileTool } from './read/read-file.js';
export {
  type SearchFilesResult,
  type SearchMatchItem,
  searchFilesTool,
} from './read/search-files.js';
export {
  type BatchEditFileOutcome,
  type BatchEditFilesResult,
  batchEditFilesTool,
  createBatchEditFilesTool,
} from './write/batch-edit-files.js';
export { type EditFileResult, editFileTool } from './write/edit-file.js';
export {
  type ApplyEditsResult,
  type TextEdit,
  applyExactEdits,
  buildUnifiedDiff,
} from './write/patch.js';
export { type WriteFileResult, writeFileTool } from './write/write-file.js';
