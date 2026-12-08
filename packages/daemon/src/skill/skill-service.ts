import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AGENT_SKILL_NAME,
  type InstallSkillResponse,
  type SkillStatusResponse,
  type SkillTargetId,
  type SkillTargetInfo,
  WEB_MCP_CODER_SKILL_MD,
} from '@wmc/shared';

interface SkillTargetDescriptor {
  readonly id: SkillTargetId;
  readonly label: string;
  readonly rootDirName: string;
  readonly alwaysDetected: boolean;
}

const SKILL_TARGETS: readonly SkillTargetDescriptor[] = [
  {
    id: 'agents',
    label: '通用全局目录 (~/.agents/skills)',
    rootDirName: '.agents',
    alwaysDetected: true,
  },
  {
    id: 'codex',
    label: 'Codex 目录 (~/.codex/skills)',
    rootDirName: '.codex',
    alwaysDetected: false,
  },
  {
    id: 'claude',
    label: 'Claude Code 目录 (~/.claude/skills)',
    rootDirName: '.claude',
    alwaysDetected: false,
  },
];

function normalizeLineEndings(text: string): string {
  return text.replaceAll('\r\n', '\n');
}

async function readExistingSkill(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function atomicWriteSkillFile(targetPath: string, content: string): Promise<void> {
  const targetDir = dirname(targetPath);
  await mkdir(targetDir, { recursive: true });
  const tempPath = join(targetDir, `.SKILL.md.tmp.${process.pid}.${randomUUID()}`);
  try {
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, targetPath);
  } catch (error: unknown) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function buildTargetPath(userHomeDir: string, descriptor: SkillTargetDescriptor): string {
  return join(userHomeDir, descriptor.rootDirName, 'skills', AGENT_SKILL_NAME, 'SKILL.md');
}

async function inspectTarget(
  userHomeDir: string,
  descriptor: SkillTargetDescriptor,
  expectedContent: string,
): Promise<SkillTargetInfo> {
  const rootDir = join(userHomeDir, descriptor.rootDirName);
  const filePath = buildTargetPath(userHomeDir, descriptor);
  const existing = await readExistingSkill(filePath);
  const detected = descriptor.alwaysDetected || existsSync(rootDir) || existing !== null;
  const normalizedExpected = normalizeLineEndings(expectedContent);

  if (existing === null) {
    return {
      id: descriptor.id,
      label: descriptor.label,
      path: filePath,
      detected,
      installed: false,
      needsUpdate: false,
    };
  }

  const matches = normalizeLineEndings(existing) === normalizedExpected;
  return {
    id: descriptor.id,
    label: descriptor.label,
    path: filePath,
    detected,
    installed: matches,
    needsUpdate: !matches,
  };
}

/**
 * 检查本机各 AI Agent 全局技能目录中 web-mcp-coder SKILL.md 的安装状态。
 */
export async function getSkillStatus(overrideUserHomeDir?: string): Promise<SkillStatusResponse> {
  const userHomeDir = overrideUserHomeDir ?? homedir();
  const targets = await Promise.all(
    SKILL_TARGETS.map((descriptor) =>
      inspectTarget(userHomeDir, descriptor, WEB_MCP_CODER_SKILL_MD),
    ),
  );

  return {
    name: AGENT_SKILL_NAME,
    content: WEB_MCP_CODER_SKILL_MD,
    targets,
  };
}

/**
 * 将 web-mcp-coder SKILL.md 原子安装到指定的本机全局技能目录（默认 ~/.agents/skills）。
 */
export async function installSkillToTargets(
  requestedTargets?: readonly SkillTargetId[],
  overrideUserHomeDir?: string,
): Promise<InstallSkillResponse> {
  const userHomeDir = overrideUserHomeDir ?? homedir();
  const uniqueTargetIds: readonly SkillTargetId[] =
    requestedTargets !== undefined && requestedTargets.length > 0
      ? [...new Set(requestedTargets)]
      : ['agents'];

  const descriptorById = new Map<SkillTargetId, SkillTargetDescriptor>(
    SKILL_TARGETS.map((item) => [item.id, item]),
  );

  const installedPaths: string[] = [];
  for (const targetId of uniqueTargetIds) {
    const descriptor = descriptorById.get(targetId);
    if (descriptor === undefined) {
      continue;
    }
    const targetPath = buildTargetPath(userHomeDir, descriptor);
    await atomicWriteSkillFile(targetPath, WEB_MCP_CODER_SKILL_MD);
    installedPaths.push(targetPath);
  }

  const status = await getSkillStatus(userHomeDir);
  return {
    ...status,
    installedPaths,
  };
}
