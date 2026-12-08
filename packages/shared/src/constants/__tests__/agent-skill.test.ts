import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_SKILL_NAME, WEB_MCP_CODER_SKILL_MD } from '../agent-skill.js';

const REPO_SKILL_PATH = resolve(
  import.meta.dirname,
  '../../../../../skills/web-mcp-coder/SKILL.md',
);

describe('agent-skill constant', () => {
  it('contains valid YAML frontmatter and stays synced with skills/web-mcp-coder/SKILL.md', () => {
    expect(WEB_MCP_CODER_SKILL_MD.startsWith(`---\nname: ${AGENT_SKILL_NAME}\n`)).toBe(true);
    expect(WEB_MCP_CODER_SKILL_MD).toContain('description:');

    const fileContent = readFileSync(REPO_SKILL_PATH, 'utf8').replaceAll('\r\n', '\n');
    expect(fileContent).toBe(WEB_MCP_CODER_SKILL_MD);
  });
});
