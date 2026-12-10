import type { CodingMcpToolDescriptor } from '../types.js';
import { runCommandTool } from './exec/run-command.js';
import { gitStatusDiffTool } from './git/git-status-diff.js';
import { deletePathTool } from './path/delete-path.js';
import { movePathTool } from './path/move-path.js';
import { listDirectoryTool } from './read/list-directory.js';
import { listProjectsTool } from './read/list-projects.js';
import { readFileTool } from './read/read-file.js';
import { readSkillTool } from './read/read-skill.js';
import { searchFilesTool } from './read/search-files.js';
import { workspaceBootstrapTool } from './read/workspace-bootstrap.js';
import { editFileTool } from './write/edit-file.js';
import { writeFileTool } from './write/write-file.js';

export const CODING_MCP_TOOLS: readonly CodingMcpToolDescriptor[] = [
  listProjectsTool,
  workspaceBootstrapTool,
  readSkillTool,
  listDirectoryTool,
  readFileTool,
  searchFilesTool,
  gitStatusDiffTool,
  writeFileTool,
  editFileTool,
  movePathTool,
  deletePathTool,
  runCommandTool,
];

export { type RunCommandResult, runCommandTool } from './exec/run-command.js';
export { type GitStatusDiffResult, gitStatusDiffTool } from './git/git-status-diff.js';
export { type DeletePathResult, deletePathTool } from './path/delete-path.js';
export { type MovePathResult, movePathTool } from './path/move-path.js';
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
export { type ReadFileResult, readFileTool } from './read/read-file.js';
export {
  type AvailableSkillSummary,
  type ReadSkillResult,
  discoverAvailableSkills,
  readSkillTool,
} from './read/read-skill.js';
export {
  type SearchFilesResult,
  type SearchMatchItem,
  searchFilesTool,
} from './read/search-files.js';
export {
  type WorkspaceBootstrapResult,
  workspaceBootstrapTool,
} from './read/workspace-bootstrap.js';
export { type EditFileResult, editFileTool } from './write/edit-file.js';
export {
  type ApplyEditsResult,
  type TextEdit,
  applyExactEdits,
  buildUnifiedDiff,
} from './write/patch.js';
export { type WriteFileResult, writeFileTool } from './write/write-file.js';
