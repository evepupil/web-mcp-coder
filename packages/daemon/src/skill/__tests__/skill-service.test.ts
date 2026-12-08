import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_SKILL_NAME, WEB_MCP_CODER_SKILL_MD } from '@wmc/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { getSkillStatus, installSkillToTargets } from '../skill-service.js';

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
  it('detects available targets and reports uninstalled state initially', async () => {
    const homeDir = await createTempUserHome();
    await mkdir(join(homeDir, '.codex'), { recursive: true });

    const status = await getSkillStatus(homeDir);
    expect(status.name).toBe(AGENT_SKILL_NAME);
    expect(status.content).toBe(WEB_MCP_CODER_SKILL_MD);

    const agentsTarget = status.targets.find((item) => item.id === 'agents');
    const codexTarget = status.targets.find((item) => item.id === 'codex');
    const claudeTarget = status.targets.find((item) => item.id === 'claude');

    expect(agentsTarget?.detected).toBe(true);
    expect(agentsTarget?.installed).toBe(false);
    expect(agentsTarget?.needsUpdate).toBe(false);

    expect(codexTarget?.detected).toBe(true);
    expect(codexTarget?.installed).toBe(false);

    expect(claudeTarget?.detected).toBe(false);
    expect(claudeTarget?.installed).toBe(false);
  });

  it('installs SKILL.md atomically and detects outdated content for updates', async () => {
    const homeDir = await createTempUserHome();
    const installed = await installSkillToTargets(['agents', 'codex'], homeDir);

    expect(installed.installedPaths).toHaveLength(2);
    const expectedPath = join(homeDir, '.agents', 'skills', AGENT_SKILL_NAME, 'SKILL.md');
    expect(installed.installedPaths).toContain(expectedPath);

    const written = await readFile(expectedPath, 'utf8');
    expect(written).toBe(WEB_MCP_CODER_SKILL_MD);

    const agentsAfterInstall = installed.targets.find((item) => item.id === 'agents');
    expect(agentsAfterInstall?.installed).toBe(true);
    expect(agentsAfterInstall?.needsUpdate).toBe(false);

    await writeFile(expectedPath, '# stale skill\n', 'utf8');
    const staleStatus = await getSkillStatus(homeDir);
    const staleAgents = staleStatus.targets.find((item) => item.id === 'agents');
    expect(staleAgents?.installed).toBe(false);
    expect(staleAgents?.needsUpdate).toBe(true);

    const refreshed = await installSkillToTargets(['agents'], homeDir);
    expect(refreshed.targets.find((item) => item.id === 'agents')?.installed).toBe(true);
    expect(refreshed.targets.find((item) => item.id === 'agents')?.needsUpdate).toBe(false);
  });
});
