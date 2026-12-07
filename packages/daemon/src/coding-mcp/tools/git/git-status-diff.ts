import { execFile } from 'node:child_process';
import { WmcError } from '@wmc/shared';
import { z } from 'zod';
import { resolveProjectPath } from '../../../projects/index.js';
import { parseToolArgs, readOptionalStringArg } from '../../helpers/args.js';
import { formatRelativePath } from '../../helpers/fs-utils.js';
import { type CodingMcpToolDescriptor, resolveToolSource } from '../../types.js';

const GIT_TIMEOUT_MS = 15_000;
const GIT_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const MAX_DIFF_RETURN_BYTES = 128 * 1024;

const GIT_STATUS_DIFF_SCHEMA = {
  project: z.string().min(1).describe('项目别名'),
  path: z.string().optional().describe('限定查看的项目内相对路径，默认整个项目'),
  staged: z.boolean().optional().describe('是否查看暂存区 diff，默认 false'),
};

export interface GitStatusDiffResult {
  readonly branch: string;
  readonly statusLines: readonly string[];
  readonly diff: string;
  readonly truncated: boolean;
}

function execGit(args: readonly string[], cwd: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'git',
      [...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error !== null) {
          const detail = stderr.trim() || error.message;
          reject(new WmcError('COMMAND_FAILED', `执行 git 命令失败: ${detail}`, { cause: error }));
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function parseGitStatus(output: string): {
  readonly branch: string;
  readonly statusLines: readonly string[];
} {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);

  let branch = 'HEAD';
  const statusLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      branch = line.slice(3).trim();
    } else {
      statusLines.push(line);
    }
  }

  return { branch, statusLines };
}

function truncateDiff(diff: string): { readonly diff: string; readonly truncated: boolean } {
  if (Buffer.byteLength(diff, 'utf8') <= MAX_DIFF_RETURN_BYTES) {
    return { diff, truncated: false };
  }
  const clipped = Buffer.from(diff, 'utf8').subarray(0, MAX_DIFF_RETURN_BYTES).toString('utf8');
  return {
    diff: `${clipped}\n... [diff truncated]`,
    truncated: true,
  };
}

export const gitStatusDiffTool: CodingMcpToolDescriptor = {
  name: 'git_status_diff',
  description: '查看项目 Git 当前分支、工作区状态与变更 diff（不经由 Shell 执行）',
  inputSchema: GIT_STATUS_DIFF_SCHEMA,
  async execute(rawArgs, ctx): Promise<GitStatusDiffResult> {
    const rawProject = readOptionalStringArg(rawArgs, 'project');
    const rawPath = readOptionalStringArg(rawArgs, 'path') ?? '.';
    const stagedFlag = rawArgs.staged === true;
    const targetSummary = stagedFlag ? `${rawPath} (staged)` : rawPath;

    return ctx.auditor.execute(
      {
        source: resolveToolSource(ctx),
        projectAlias: rawProject,
        toolName: 'git_status_diff',
        targetSummary,
        args: rawArgs,
      },
      async () => {
        const args = parseToolArgs(GIT_STATUS_DIFF_SCHEMA, rawArgs);
        const project = ctx.projectService.assertAccess(args.project, 'read');
        const resolved = await resolveProjectPath(project.rootPath, args.path);
        const relPath = formatRelativePath(resolved.relativePath);
        const pathArgs = relPath !== '.' ? ['--', relPath] : [];

        // 使用 execFile 直接传参并在路径前加 --，防止路径被误解析为 git 选项或命令注入
        const statusStdout = await execGit(
          ['status', '--short', '--branch', ...pathArgs],
          resolved.projectRealRoot,
        );
        const parsedStatus = parseGitStatus(statusStdout);

        const diffArgs =
          args.staged === true ? ['diff', '--cached', ...pathArgs] : ['diff', ...pathArgs];
        const rawDiff = await execGit(diffArgs, resolved.projectRealRoot);
        const { diff, truncated } = truncateDiff(rawDiff);

        const truncateNote = truncated ? ' (diff 已截断)' : '';
        const summary = `分支 ${parsedStatus.branch}，变更 ${parsedStatus.statusLines.length} 项${truncateNote}`;
        return {
          value: {
            branch: parsedStatus.branch,
            statusLines: parsedStatus.statusLines,
            diff,
            truncated,
          },
          resultSummary: summary,
        };
      },
    );
  },
};
