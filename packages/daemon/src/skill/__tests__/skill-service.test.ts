import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WEBMCP_SUBAGENT_SUB_SKILL_MD, createSubagentSubSkill } from '@wmc/plugin-webmcp-subagent';
import { AGENT_SKILL_NAME, WEB_MCP_CODER_SKILL_MD } from '@wmc/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { RegisteredPluginSubSkill } from '../../plugins/index.js';
import { getSkillStatus, installSkillToTargets } from '../skill-service.js';

const REPO_SUB_SKILL_PATH = resolve(
  import.meta.dirname,
  '../../../../../skills/web-mcp-coder/references/webmcp-subagent.md',
);

const tempDirs: string[] = [];

async function createTempUserHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'wmc-skill-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('skill-service', () => {
  const builtInSubSkills: readonly RegisteredPluginSubSkill[] = [
    {
      pluginId: 'webmcp-subagent',
      subSkill: createSubagentSubSkill(),
    },
  ];

  it('keeps plugins/webmcp-subagent sub-skill synced with skills/web-mcp-coder/references/webmcp-subagent.md', () => {
    const fileContent = readFileSync(REPO_SUB_SKILL_PATH, 'utf8').replaceAll('\r\n', '\n');
    expect(fileContent).toBe(WEBMCP_SUBAGENT_SUB_SKILL_MD);
  });

  it('detects available targets and mounts plugin sub-skills cleanly', async () => {
    const homeDir = await createTempUserHome();
    await mkdir(join(homeDir, '.codex'), { recursive: true });

    const status = await getSkillStatus({
      overrideUserHomeDir: homeDir,
      subSkills: builtInSubSkills,
    });

    expect(status.name).toBe(AGENT_SKILL_NAME);
    expect(status.content).toBe(WEB_MCP_CODER_SKILL_MD);
    expect(status.subSkills).toHaveLength(1);
    expect(status.subSkills[0]?.relPath).toBe('references/webmcp-subagent.md');

    const agentsTarget = status.targets.find((item) => item.id === 'agents');
    const codexTarget = status.targets.find((item) => item.id === 'codex');
    const claudeTarget = status.targets.find((item) => item.id === 'claude');

    expect(agentsTarget?.detected).toBe(true);
    expect(agentsTarget?.installed).toBe(false);
    expect(codexTarget?.detected).toBe(true);
    expect(claudeTarget?.detected).toBe(false);
  });

  it('installs SKILL.md plus references/*.md atomically and flags missing/outdated sub-skills', async () => {
    const homeDir = await createTempUserHome();
    const installed = await installSkillToTargets(['agents', 'codex'], {
      overrideUserHomeDir: homeDir,
      subSkills: builtInSubSkills,
    });

    expect(installed.installedPaths).toHaveLength(2);
    const skillDir = join(homeDir, '.agents', 'skills', AGENT_SKILL_NAME);
    const mainPath = join(skillDir, 'SKILL.md');
    const subPath = join(skillDir, 'references', 'webmcp-subagent.md');

    expect(await readFile(mainPath, 'utf8')).toBe(WEB_MCP_CODER_SKILL_MD);
    expect(await readFile(subPath, 'utf8')).toBe(WEBMCP_SUBAGENT_SUB_SKILL_MD);
    expect(installed.targets.find((item) => item.id === 'agents')?.installed).toBe(true);

    // 若缺少或过期子 Skill 文件，状态应提示待更新
    await rm(subPath, { force: true });
    const missingSubStatus = await getSkillStatus({
      overrideUserHomeDir: homeDir,
      subSkills: builtInSubSkills,
    });
    expect(missingSubStatus.targets.find((item) => item.id === 'agents')?.installed).toBe(false);
    expect(missingSubStatus.targets.find((item) => item.id === 'agents')?.needsUpdate).toBe(true);

    // 额外动态插件子 Skill 应自动追加到渲染后的主 Skill 索引并同步落盘
    const extendedSubSkills: readonly RegisteredPluginSubSkill[] = [
      ...builtInSubSkills,
      {
        pluginId: 'extra-plugin',
        subSkill: {
          id: 'extra-guide',
          title: 'Extra Guide',
          summary: 'Extra plugin behaviors.',
          content: '# Extra Guide\n',
        },
      },
    ];
    const upgraded = await installSkillToTargets(['agents'], {
      overrideUserHomeDir: homeDir,
      subSkills: extendedSubSkills,
    });
    expect(upgraded.content).toContain('./references/extra-guide.md');
    expect(await readFile(join(skillDir, 'references', 'extra-guide.md'), 'utf8')).toBe(
      '# Extra Guide\n',
    );

    // 主文件陈旧时也应正确标出 needsUpdate
    await writeFile(mainPath, '# stale\n', 'utf8');
    const staleStatus = await getSkillStatus({
      overrideUserHomeDir: homeDir,
      subSkills: builtInSubSkills,
    });
    expect(staleStatus.targets.find((item) => item.id === 'agents')?.needsUpdate).toBe(true);
  });
});
