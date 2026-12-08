import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AGENT_SKILL_NAME,
  type InstallSkillResponse,
  type MountedSubSkill,
  type SkillStatusResponse,
  type SkillTargetId,
  type SkillTargetInfo,
  WEB_MCP_CODER_SKILL_MD,
} from '@wmc/shared';
import type { RegisteredPluginSubSkill } from '../plugins/index.js';

export interface SkillServiceOptions {
  readonly subSkills?: readonly RegisteredPluginSubSkill[] | undefined;
  readonly overrideUserHomeDir?: string | undefined;
}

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

async function readExistingText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function atomicWriteTextFile(targetPath: string, content: string): Promise<void> {
  const targetDir = dirname(targetPath);
  await mkdir(targetDir, { recursive: true });
  const tempPath = join(targetDir, `.skill.tmp.${process.pid}.${randomUUID()}`);
  try {
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, targetPath);
  } catch (error: unknown) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function buildTargetDir(userHomeDir: string, descriptor: SkillTargetDescriptor): string {
  return join(userHomeDir, descriptor.rootDirName, 'skills', AGENT_SKILL_NAME);
}

function buildMountedSubSkills(
  registeredSubSkills: readonly RegisteredPluginSubSkill[] | undefined,
): MountedSubSkill[] {
  return (registeredSubSkills ?? []).map(({ pluginId, subSkill }) => ({
    id: subSkill.id,
    pluginId,
    title: subSkill.title,
    summary: subSkill.summary,
    relPath: `references/${subSkill.id}.md`,
    content: subSkill.content,
  }));
}

function renderEffectiveMainSkill(subSkills: readonly MountedSubSkill[]): string {
  const extraEntries = subSkills.filter(
    (item) => !WEB_MCP_CODER_SKILL_MD.includes(`./${item.relPath}`),
  );
  if (extraEntries.length === 0) {
    return WEB_MCP_CODER_SKILL_MD;
  }

  const extraLines = extraEntries.map((item) => {
    const summary = item.summary.trim();
    return summary.length > 0
      ? `- [${item.title}](./${item.relPath}) — ${summary}`
      : `- [${item.title}](./${item.relPath})`;
  });

  if (WEB_MCP_CODER_SKILL_MD.includes('## Mounted Plugin Sub-Skills')) {
    return `${WEB_MCP_CODER_SKILL_MD.trimEnd()}\n${extraLines.join('\n')}\n`;
  }

  return `${WEB_MCP_CODER_SKILL_MD.trimEnd()}\n\n## Mounted Plugin Sub-Skills\n\n${extraLines.join('\n')}\n`;
}

async function inspectTarget(
  userHomeDir: string,
  descriptor: SkillTargetDescriptor,
  expectedMainContent: string,
  subSkills: readonly MountedSubSkill[],
): Promise<SkillTargetInfo> {
  const rootDir = join(userHomeDir, descriptor.rootDirName);
  const skillDir = buildTargetDir(userHomeDir, descriptor);
  const mainFilePath = join(skillDir, 'SKILL.md');
  const existingMain = await readExistingText(mainFilePath);
  const detected = descriptor.alwaysDetected || existsSync(rootDir) || existingMain !== null;

  if (existingMain === null) {
    return {
      id: descriptor.id,
      label: descriptor.label,
      path: mainFilePath,
      detected,
      installed: false,
      needsUpdate: false,
    };
  }

  let allMatched = normalizeLineEndings(existingMain) === normalizeLineEndings(expectedMainContent);

  if (allMatched) {
    for (const subSkill of subSkills) {
      const subPath = join(skillDir, 'references', `${subSkill.id}.md`);
      const existingSub = await readExistingText(subPath);
      if (
        existingSub === null ||
        normalizeLineEndings(existingSub) !== normalizeLineEndings(subSkill.content)
      ) {
        allMatched = false;
        break;
      }
    }
  }

  return {
    id: descriptor.id,
    label: descriptor.label,
    path: mainFilePath,
    detected,
    installed: allMatched,
    needsUpdate: !allMatched,
  };
}

/**
 * 检查本机各 AI Agent 全局技能目录中 web-mcp-coder 主 Skill 及已挂载插件子 Skill 的安装状态。
 */
export async function getSkillStatus(options?: SkillServiceOptions): Promise<SkillStatusResponse> {
  const userHomeDir = options?.overrideUserHomeDir ?? homedir();
  const subSkills = buildMountedSubSkills(options?.subSkills);
  const mainContent = renderEffectiveMainSkill(subSkills);
  const targets = await Promise.all(
    SKILL_TARGETS.map((descriptor) =>
      inspectTarget(userHomeDir, descriptor, mainContent, subSkills),
    ),
  );

  return {
    name: AGENT_SKILL_NAME,
    content: mainContent,
    subSkills,
    targets,
  };
}

/**
 * 将主 SKILL.md 与所有已启用插件挂载的 references/*.md 子 Skill 原子写入本机全局技能目录。
 */
export async function installSkillToTargets(
  requestedTargets?: readonly SkillTargetId[],
  options?: SkillServiceOptions,
): Promise<InstallSkillResponse> {
  const userHomeDir = options?.overrideUserHomeDir ?? homedir();
  const subSkills = buildMountedSubSkills(options?.subSkills);
  const mainContent = renderEffectiveMainSkill(subSkills);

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
    const skillDir = buildTargetDir(userHomeDir, descriptor);
    const mainFilePath = join(skillDir, 'SKILL.md');
    await atomicWriteTextFile(mainFilePath, mainContent);
    installedPaths.push(mainFilePath);

    for (const subSkill of subSkills) {
      const subFilePath = join(skillDir, 'references', `${subSkill.id}.md`);
      await atomicWriteTextFile(subFilePath, subSkill.content);
    }
  }

  const status = await getSkillStatus(options);
  return {
    ...status,
    installedPaths,
  };
}
