import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { AppConfigSchema, WmcError } from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolAuditor } from '../../logging/index.js';
import { ProjectService } from '../../projects/index.js';
import {
  ActivityLogStore,
  ConfigStore,
  DaemonEventBus,
  openWmcDatabase,
} from '../../storage/index.js';
import { handleCodingMcpWebRequest } from '../server-factory.js';
import {
  DEFAULT_READ_SKILL_MAX_CHARS,
  MAX_READ_SKILL_CHARS,
  type ReadSkillResult,
  discoverAvailableSkills,
  readSkillTool,
} from '../tools/read/read-skill.js';
import {
  DEFAULT_BOOTSTRAP_MAX_CHARS,
  MAX_BOOTSTRAP_CHARS,
  MAX_RECENT_MEMORY_BYTES,
  type WorkspaceBootstrapResult,
  workspaceBootstrapTool,
} from '../tools/read/workspace-bootstrap.js';
import type { CodingToolContext } from '../types.js';

describe('workspace_bootstrap convention discovery and read_skill whitelisted reader', () => {
  let tempDir = '';
  let repoDir = '';
  let fakeHomeDir = '';
  let configuredSkillDir = '';
  let outsideDir = '';
  let db: DatabaseSync | null = null;
  let configStore: ConfigStore;
  let projectService: ProjectService;
  let auditor: ToolAuditor;
  let ctx: CodingToolContext;

  async function writeText(fullPath: string, content: string): Promise<void> {
    const lastSep = Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\'));
    if (lastSep > 0) {
      await mkdir(fullPath.slice(0, lastSep), { recursive: true });
    }
    await writeFile(fullPath, content, 'utf8');
  }

  function assertNoHostPathLeak(payload: unknown): void {
    const serialized = JSON.stringify(payload);
    const candidates = [tempDir, repoDir, fakeHomeDir, configuredSkillDir, outsideDir].filter(
      (p) => p.length > 0,
    );
    for (const hostPath of candidates) {
      expect(serialized).not.toContain(hostPath);
      expect(serialized).not.toContain(hostPath.replaceAll('\\', '/'));
    }
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-bootstrap-'));
    repoDir = join(tempDir, 'oss-monorepo');
    fakeHomeDir = join(tempDir, 'fake-home');
    configuredSkillDir = join(tempDir, 'configured-skills');
    outsideDir = join(tempDir, 'outside-secrets');

    await mkdir(repoDir, { recursive: true });
    await mkdir(fakeHomeDir, { recursive: true });
    await mkdir(configuredSkillDir, { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await writeText(join(outsideDir, 'top-secret.md'), 'SECRET_PAYLOAD_DO_NOT_LEAK\n');

    configStore = new ConfigStore(join(tempDir, 'config.json'));
    await configStore.load();
    await configStore.update((draft) => {
      draft.skillRoots = [configuredSkillDir];
    });

    db = openWmcDatabase(join(tempDir, 'data.sqlite'));
    const eventBus = new DaemonEventBus();
    projectService = new ProjectService(configStore, eventBus);
    await projectService.create({
      alias: 'oss-repo',
      rootPath: repoDir,
      permissions: { read: true, write: true, deleteMove: true, exec: true },
    });

    auditor = new ToolAuditor(new ActivityLogStore(db), eventBus);
    ctx = {
      projectService,
      auditor,
      getSkillRoots: () => configStore.get().skillRoots,
      homeDir: fakeHomeDir,
    };
  });

  afterEach(async () => {
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('keeps AppConfigSchema backward compatible when skillRoots is omitted', () => {
    const legacyParsed = AppConfigSchema.parse({});
    expect(legacyParsed.skillRoots).toEqual([]);
    expect(configStore.get().skillRoots).toEqual([configuredSkillDir]);
  });

  it('discovers charter, architecture/docs/knowledge index, scoped docs, and manifest/script checks in an OSS monorepo', async () => {
    await writeText(
      join(repoDir, 'AGENTS.md'),
      '# Repository Charter\n- Verify against primary source code and run tests before committing.\n',
    );
    await writeText(join(repoDir, 'CONTRIBUTING.md'), '# Contributing Guidelines\n');
    await writeText(
      join(repoDir, 'docs', 'ARCHITECTURE.md'),
      [
        '# Monorepo Architecture',
        '### Web App (packages/web-app)',
        '- React frontend SPA.',
        '### API Service (services/api)',
        '- Rust HTTP backend.',
        '### Legacy Importer (tools/legacy-importer)',
        '- Archived utility.',
      ].join('\n'),
    );
    await writeText(join(repoDir, 'docs', 'INDEX.md'), '# Documentation Index\n');
    await writeText(join(repoDir, 'docs', 'RELEASE_RUNBOOK.md'), '# Release Runbook\n');
    await writeText(
      join(repoDir, 'docs', 'SECURITY.md'),
      '### Security & Build Gates\n- All PRs must pass lint, typecheck, and unit tests.\n',
    );
    await writeText(join(repoDir, 'docs', 'adr', '0001-event-bus.md'), '# ADR 0001\n');
    await writeText(join(repoDir, 'knowledge', 'domain-glossary.md'), '# Domain Glossary\n');

    // Generic repository scripts
    await writeText(join(repoDir, 'scripts', 'check-repo-health.py'), 'print("healthy")\n');
    await writeText(join(repoDir, 'scripts', 'lint-docs.mjs'), 'console.log("docs ok");\n');
    await writeText(join(repoDir, 'scripts', 'release_guard.py'), 'print("guard")\n');

    // Sub-project 1: TypeScript web app
    await writeText(join(repoDir, 'packages/web-app/AGENTS.md'), '# Web App Guidelines\n');
    await writeText(join(repoDir, 'packages/web-app/PRODUCT.md'), '# Web App Product Spec\n');
    await writeText(
      join(repoDir, 'packages/web-app/DESIGN.md'),
      '## 1. Design Principles\nClean layout.\n\n## 2. Contract Invariants\nNever expose internal stack traces in toasts.\n',
    );
    await writeText(join(repoDir, 'packages/web-app/pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    await writeText(
      join(repoDir, 'packages/web-app/package.json'),
      JSON.stringify({
        name: '@acme/web-app',
        scripts: {
          gate: 'node scripts/gate.mjs',
          typecheck: 'tsc --noEmit',
          lint: 'biome check .',
          test: 'vitest run',
          build: 'vite build',
        },
      }),
    );
    await writeText(
      join(repoDir, 'packages/web-app/scripts/ux_a11y_audit.mjs'),
      'console.log("a11y ok");\n',
    );
    await writeText(
      join(repoDir, 'packages/web-app/docs/ARCHITECTURE_INVARIANTS.md'),
      '# Web App Invariants\n',
    );

    // Sub-project 2: Rust API service with Makefile
    await writeText(join(repoDir, 'services/api/CLAUDE.md'), '# API Service Contract\n');
    await writeText(
      join(repoDir, 'services/api/Cargo.toml'),
      '[package]\nname = "acme-api"\nversion = "0.1.0"\n',
    );
    await writeText(
      join(repoDir, 'services/api/Makefile'),
      'lint:\n\tcargo clippy\n\nverify:\n\tcargo test --all-targets\n',
    );
    await writeText(
      join(repoDir, 'services/api/docs/API_RUNBOOK.md'),
      '# API Operations Runbook\n',
    );

    // Sub-project 3: Python worker with pyproject.toml
    await writeText(
      join(repoDir, 'services/worker/pyproject.toml'),
      '[project]\nname = "acme-worker"\n\n[tool.ruff]\nline-length = 100\n\n[tool.pytest.ini_options]\ntestpaths = ["tests"]\n',
    );

    const res = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app', 'services/api', 'services/worker'],
      },
      ctx,
    )) as WorkspaceBootstrapResult;

    assertNoHostPathLeak(res);
    expect(res.role).toBe('implementer');
    expect(res.scopePaths).toEqual(['packages/web-app', 'services/api', 'services/worker']);
    expect(res.rootCharter).toBe('AGENTS.md');
    expect(res.canonicalDocs).toEqual(
      expect.arrayContaining([
        'CONTRIBUTING.md',
        'docs/ARCHITECTURE.md',
        'docs/INDEX.md',
        'docs/RELEASE_RUNBOOK.md',
        'docs/SECURITY.md',
        'docs/adr/0001-event-bus.md',
        'knowledge/domain-glossary.md',
      ]),
    );

    const webScope = res.scopeDocs.find((g) => g.scopePath === 'packages/web-app');
    expect(webScope?.docs).toEqual(
      expect.arrayContaining([
        'packages/web-app/AGENTS.md',
        'packages/web-app/PRODUCT.md',
        'packages/web-app/DESIGN.md',
        'packages/web-app/docs/ARCHITECTURE_INVARIANTS.md',
      ]),
    );

    const apiScope = res.scopeDocs.find((g) => g.scopePath === 'services/api');
    expect(apiScope?.docs).toEqual(
      expect.arrayContaining(['services/api/CLAUDE.md', 'services/api/docs/API_RUNBOOK.md']),
    );

    expect(res.workspaceTools).toEqual(
      expect.arrayContaining([
        'scripts/check-repo-health.py',
        'scripts/lint-docs.mjs',
        'scripts/release_guard.py',
        'packages/web-app/scripts/ux_a11y_audit.mjs',
      ]),
    );
    expect(res.recommendedChecks).toEqual(
      expect.arrayContaining([
        'python scripts/check-repo-health.py',
        'node scripts/lint-docs.mjs',
        'pnpm --dir packages/web-app run gate',
        'pnpm --dir packages/web-app run typecheck',
        'pnpm --dir packages/web-app run lint',
        'pnpm --dir packages/web-app run test',
        'pnpm --dir packages/web-app run build',
        'cargo check --manifest-path services/api/Cargo.toml',
        'cargo test --manifest-path services/api/Cargo.toml',
        'make -C services/api lint',
        'make -C services/api verify',
        'ruff check services/worker',
        'pytest services/worker',
        'node packages/web-app/scripts/ux_a11y_audit.mjs',
      ]),
    );
  });

  it('aggregates 72h handoff & frontmatter notes across docs/handoff, .notes, and knowledge/inbox while returning [] when absent', async () => {
    const emptyRes = (await workspaceBootstrapTool.execute(
      { project: 'oss-repo', scopePaths: ['packages/web-app'] },
      ctx,
    )) as WorkspaceBootstrapResult;
    expect(emptyRes.recentMemory).toEqual([]);

    const now = Date.now();
    const freshIso = new Date(now - 6 * 3600 * 1000).toISOString();
    const yesterdayDate = new Date(now - 24 * 3600 * 1000).toISOString().slice(0, 10);
    const staleDate = new Date(now - 120 * 3600 * 1000).toISOString().slice(0, 10);

    // 1. Retained: matches target scope and within 72h, supersedes older note
    await writeText(
      join(repoDir, 'docs/handoff/2026-12-10-web-app-router.md'),
      [
        '---',
        `date: ${freshIso}`,
        'scope: packages/web-app',
        'type: handoff',
        'supersedes: 2026-12-09-web-app-old.md',
        '---',
        '## Claim',
        'Migrated packages/web-app to data router with lazy route chunks.',
      ].join('\n'),
    );

    // 2. Excluded: superseded by the newer note above
    await writeText(
      join(repoDir, 'docs/handoff/2026-12-09-web-app-old.md'),
      [
        '---',
        `date: ${yesterdayDate}`,
        'scope: packages/web-app',
        'type: handoff',
        '---',
        '## Claim',
        'Legacy hash router setup (superseded).',
      ].join('\n'),
    );

    // 3. Excluded: unrelated sub-project scope
    await writeText(
      join(repoDir, '.notes/2026-12-10-billing-worker.md'),
      [
        '---',
        `date: ${freshIso}`,
        'scope: services/billing',
        'claim: Updated Stripe webhook retry backoff.',
        '---',
      ].join('\n'),
    );

    // 4. Excluded: older than 72h
    await writeText(
      join(repoDir, '.notes/2026-12-01-web-app-stale.md'),
      [
        '---',
        `date: ${staleDate}`,
        'scope: packages/web-app',
        'claim: Five-day-old note outside the 72h window.',
        '---',
      ].join('\n'),
    );

    // 5. Retained: global workspace note via frontmatter claim
    await writeText(
      join(repoDir, '.notes/2026-12-10-global-ci.md'),
      [
        '---',
        `date: ${yesterdayDate}`,
        'scope: workspace',
        'type: policy',
        'claim: Node 22 LTS is required across all workspace packages.',
        '---',
      ].join('\n'),
    );

    // 6. Retained: note without explicit frontmatter date (falls back to mtime) with long claim truncation <= 220 chars
    await writeText(
      join(repoDir, 'knowledge/handoff/web-app.md'),
      `---\nscope: packages/web-app\n---\n## Claim\n${'Detailed handoff summary text '.repeat(15)}\n`,
    );

    // 7. Ignored: README.md and plain markdown without frontmatter
    await writeText(join(repoDir, 'docs/handoff/README.md'), '# Handoff folder guide\n');
    await writeText(join(repoDir, '.notes/scratch.md'), 'Plain scratch text without frontmatter\n');

    const res = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app'],
      },
      ctx,
    )) as WorkspaceBootstrapResult;

    const paths = res.recentMemory.map((m) => m.path);
    expect(paths).toContain('docs/handoff/2026-12-10-web-app-router.md');
    expect(paths).toContain('knowledge/handoff/web-app.md');
    expect(paths).toContain('.notes/2026-12-10-global-ci.md');
    expect(paths).not.toContain('docs/handoff/2026-12-09-web-app-old.md');
    expect(paths).not.toContain('.notes/2026-12-10-billing-worker.md');
    expect(paths).not.toContain('.notes/2026-12-01-web-app-stale.md');
    expect(paths).not.toContain('docs/handoff/README.md');
    expect(paths).not.toContain('.notes/scratch.md');

    expect(res.recentMemory[0]?.path).not.toBe('.notes/2026-12-10-global-ci.md');
    for (const item of res.recentMemory) {
      expect(item.claim.length).toBeLessThanOrEqual(220);
    }

    // Flood with 12 dense notes to verify Top 8 & <= 2560B cap
    for (let i = 0; i < 12; i += 1) {
      await writeText(
        join(repoDir, `.notes/2026-12-10-flood-${i}.md`),
        [
          '---',
          `date: ${freshIso}`,
          'scope: packages/web-app',
          'type: note',
          '---',
          '## Claim',
          `High-density note #${i}: ${'Testing memory byte budget enforcement '.repeat(8)}`,
        ].join('\n'),
      );
    }

    const flooded = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app'],
      },
      ctx,
    )) as WorkspaceBootstrapResult;
    expect(flooded.recentMemory.length).toBeLessThanOrEqual(8);
    expect(Buffer.byteLength(JSON.stringify(flooded.recentMemory), 'utf8')).toBeLessThanOrEqual(
      MAX_RECENT_MEMORY_BYTES,
    );
  });

  it('tailors inline docs by neutral role × specialist (implementer / planner / reviewer) and enforces <= 12KB UTF-8 budget', async () => {
    await writeText(
      join(repoDir, 'AGENTS.md'),
      '# Root Charter\nKeep changes minimal and tested.\n',
    );
    await writeText(
      join(repoDir, 'docs/ARCHITECTURE.md'),
      '### Web Console (packages/web-app)\n- Primary browser dashboard.\n\n### Billing Engine (services/billing)\n- Invoice processor.\n',
    );
    await writeText(
      join(repoDir, 'docs/RULES.md'),
      '### Build & Security Gate\n- Run typecheck, lint, and unit tests before every commit.\n',
    );
    await writeText(join(repoDir, 'packages/web-app/CLAUDE.md'), '# Web App Component Rules\n');
    await writeText(join(repoDir, 'packages/web-app/PRODUCT.md'), '# Web App User Journeys\n');
    await writeText(
      join(repoDir, 'packages/web-app/DESIGN.md'),
      [
        '# DESIGN · Web App',
        '## 1. Visual Overview',
        'High-contrast editorial palette with clear hierarchy.',
        '## 2. Color Tokens',
        '| token | hex |',
        '| --surface | #faf9f5 |',
        '## 3. Contract & Invariant Rules',
        '1. Maximum one primary CTA per view; 2. Keyboard focus ring must remain visible.',
      ].join('\n'),
    );
    await writeText(
      join(repoDir, 'packages/web-app/package.json'),
      JSON.stringify({ scripts: { test: 'vitest run', build: 'vite build' } }),
    );
    await writeText(
      join(repoDir, 'packages/web-app/scripts/ux_visual_audit.mjs'),
      'console.log("ux check");\n',
    );

    await writeText(
      join(fakeHomeDir, '.agents/skills/backend-sql/SKILL.md'),
      '---\nname: backend-sql\ndescription: PostgreSQL migration helper\n---\n# SQL\n',
    );
    await writeText(
      join(fakeHomeDir, '.gemini/config/plugins/stitch/skills/impeccable-ui/SKILL.md'),
      '---\nname: impeccable-ui\ndescription: Frontend design & UI/UX polish standards\n---\n# UI\n',
    );
    await writeText(
      join(repoDir, '.agents/skills/ui-design-standards/SKILL.md'),
      '---\nname: ui-design-standards\ndescription: Component layout and accessibility design rules\n---\n# Design UI\n',
    );

    // 1. implementer (default): inlines root charter + scoped charter only
    const implementerRes = (await workspaceBootstrapTool.execute(
      { project: 'oss-repo', scopePaths: ['packages/web-app'] },
      ctx,
    )) as WorkspaceBootstrapResult;
    expect(implementerRes.role).toBe('implementer');
    expect(implementerRes.inlineDocs.map((d) => d.path)).toEqual([
      'AGENTS.md',
      'packages/web-app/CLAUDE.md',
    ]);
    expect(implementerRes.scopeDocs[0]?.docs).toEqual(
      expect.arrayContaining(['packages/web-app/PRODUCT.md', 'packages/web-app/DESIGN.md']),
    );

    // 2. planner: inlines root charter + scoped overview from ARCHITECTURE.md + scoped charter/PRODUCT/DESIGN summary
    const plannerRes = (await workspaceBootstrapTool.execute(
      { project: 'oss-repo', scopePaths: ['packages/web-app'], role: 'planner' },
      ctx,
    )) as WorkspaceBootstrapResult;
    expect(plannerRes.role).toBe('planner');
    expect(plannerRes.inlineDocs.map((d) => d.path)).toEqual(
      expect.arrayContaining([
        'AGENTS.md',
        'docs/ARCHITECTURE.md',
        'packages/web-app/CLAUDE.md',
        'packages/web-app/PRODUCT.md',
        'packages/web-app/DESIGN.md',
      ]),
    );
    const archInline = plannerRes.inlineDocs.find((d) => d.path === 'docs/ARCHITECTURE.md');
    expect(archInline?.content).toContain('Web Console');
    expect(archInline?.content).not.toContain('Billing Engine');

    // 3. reviewer + ux: full DESIGN.md inline, UX check first, UX skills prioritized and highlighted
    const uxRes = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app'],
        role: 'reviewer',
        specialist: 'ux',
      },
      ctx,
    )) as WorkspaceBootstrapResult;
    expect(uxRes.role).toBe('reviewer');
    const uxDesign = uxRes.inlineDocs.find((d) => d.path === 'packages/web-app/DESIGN.md');
    expect(uxDesign?.section).toBe('design-full');
    expect(uxDesign?.content).toContain('Color Tokens');
    expect(uxDesign?.content).toContain('Maximum one primary CTA per view');
    expect(uxRes.recommendedChecks[0]).toBe('node packages/web-app/scripts/ux_visual_audit.mjs');
    expect(uxRes.availableSkills.slice(0, 2).map((s) => s.name)).toEqual([
      'ui-design-standards',
      'impeccable-ui',
    ]);
    expect(uxRes.highlightedSkills).toEqual(['ui-design-standards', 'impeccable-ui']);

    // 4. reviewer + core and reviewer + contract (plus silent backward-compatible alias mapping)
    const coreRes = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app'],
        role: 'reviewer',
        specialist: 'core',
      },
      ctx,
    )) as WorkspaceBootstrapResult;
    expect(coreRes.inlineDocs.map((d) => d.path)).toContain('docs/RULES.md');

    const contractRes = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app'],
        role: 'reviewer',
        specialist: 'contract',
      },
      ctx,
    )) as WorkspaceBootstrapResult;
    const contractDesign = contractRes.inlineDocs.find(
      (d) => d.path === 'packages/web-app/DESIGN.md',
    );
    expect(contractDesign?.section).toBe('design-contract-redlines');
    expect(contractDesign?.content).toContain('Maximum one primary CTA per view');

    // 5. Large multi-byte document stress test: strict <= 12288B default budget
    expect(DEFAULT_BOOTSTRAP_MAX_CHARS).toBe(12_288);
    expect(MAX_BOOTSTRAP_CHARS).toBe(24_576);
    await writeText(
      join(repoDir, 'packages/web-app/DESIGN.md'),
      `# DESIGN Extended Specification\n${'Detailed typography, spacing, and interaction accessibility guidelines.\n'.repeat(350)}`,
    );
    await writeText(
      join(repoDir, 'packages/web-app/PRODUCT.md'),
      `# PRODUCT Extended Specification\n${'End-to-end user flows, state transitions, and permission boundaries.\n'.repeat(250)}`,
    );

    const cappedRes = (await workspaceBootstrapTool.execute(
      {
        project: 'oss-repo',
        scopePaths: ['packages/web-app'],
        role: 'reviewer',
        specialist: 'ux',
      },
      ctx,
    )) as WorkspaceBootstrapResult;
    const cappedBytes = Buffer.byteLength(JSON.stringify(cappedRes), 'utf8');
    expect(cappedBytes).toBeLessThanOrEqual(DEFAULT_BOOTSTRAP_MAX_CHARS);
    expect(cappedRes.truncated).toBe(true);
    assertNoHostPathLeak(cappedRes);
  });

  it('enforces read_skill layered priority, blocks traversal/symlink escapes without host path leaks, and exposes neutral MCP schema', async () => {
    expect(DEFAULT_READ_SKILL_MAX_CHARS).toBe(32_768);
    expect(MAX_READ_SKILL_CHARS).toBe(65_536);

    await writeText(
      join(fakeHomeDir, '.gemini/config/plugins/demolab/skills/layered-skill/SKILL.md'),
      '---\nname: layered-skill\ndescription: from plugin demolab\n---\nPLUGIN_LAYER_BODY\n',
    );
    await writeText(
      join(fakeHomeDir, '.gemini/config/plugins/cloudflare/skills/cf-workers/SKILL.md'),
      '---\nname: cf-workers\ndescription: >-\n  Cloudflare Workers & Pages deployment\n  reference skill for edge apps.\n---\n# CF Workers\nDeploy guide.\n',
    );
    await writeText(
      join(fakeHomeDir, '.agents/skills/layered-skill/SKILL.md'),
      '---\nname: layered-skill\ndescription: from global agents\n---\nGLOBAL_LAYER_BODY\n',
    );
    await writeText(
      join(fakeHomeDir, '.agents/skills/plain-fallback/SKILL.md'),
      `# Plain Skill Heading\n\n${'Automatic first-paragraph summary extraction when YAML frontmatter is omitted. '.repeat(6)}\n`,
    );
    await writeText(
      join(configuredSkillDir, 'layered-skill/SKILL.md'),
      '---\nname: layered-skill\ndescription: from configured root\n---\nCONFIGURED_LAYER_BODY\n',
    );
    await writeText(
      join(repoDir, '.agents/skills/layered-skill/SKILL.md'),
      '---\nname: layered-skill\ndescription: from project root\n---\nPROJECT_LAYER_BODY\n',
    );
    await writeText(
      join(repoDir, '.agents/skills/layered-skill/references/checklist.md'),
      '# Checklist\n1. Run gates\n2. Verify zero leaks\n',
    );

    // 1. project > configured > global > plugin priority
    const skillsWithProject = await discoverAvailableSkills(repoDir, configStore.get().skillRoots, {
      homeDir: fakeHomeDir,
    });
    const layeredProject = skillsWithProject.find((s) => s.name === 'layered-skill');
    expect(layeredProject).toEqual({
      name: 'layered-skill',
      source: 'project',
      description: 'from project root',
    });
    const cfPlugin = skillsWithProject.find((s) => s.name === 'cf-workers');
    expect(cfPlugin?.source).toBe('plugin');
    expect(cfPlugin?.description).toContain('Cloudflare Workers & Pages deployment');
    const plainSkill = skillsWithProject.find((s) => s.name === 'plain-fallback');
    expect(plainSkill?.source).toBe('global');
    expect(plainSkill?.description.length).toBeLessThanOrEqual(140);

    const readProj = (await readSkillTool.execute(
      { name: 'layered-skill', project: 'oss-repo' },
      ctx,
    )) as ReadSkillResult;
    expect(readProj.source).toBe('project');
    expect(readProj.content).toContain('PROJECT_LAYER_BODY');
    expect(readProj.relativePath).toBe('SKILL.md');
    assertNoHostPathLeak(readProj);

    const readRef = (await readSkillTool.execute(
      { name: 'layered-skill', project: 'oss-repo', relativePath: 'references/checklist.md' },
      ctx,
    )) as ReadSkillResult;
    expect(readRef.relativePath).toBe('references/checklist.md');
    expect(readRef.content).toContain('Verify zero leaks');
    assertNoHostPathLeak(readRef);

    // 2. Fallback order without project: configured > global > plugin
    const readConfigured = (await readSkillTool.execute(
      { name: 'layered-skill' },
      ctx,
    )) as ReadSkillResult;
    expect(readConfigured.source).toBe('configured');
    expect(readConfigured.content).toContain('CONFIGURED_LAYER_BODY');

    await configStore.update((draft) => {
      draft.skillRoots = [];
    });
    const readGlobal = (await readSkillTool.execute(
      { name: 'layered-skill' },
      ctx,
    )) as ReadSkillResult;
    expect(readGlobal.source).toBe('global');
    expect(readGlobal.content).toContain('GLOBAL_LAYER_BODY');

    await rm(join(fakeHomeDir, '.agents/skills/layered-skill'), { recursive: true, force: true });
    const readPlugin = (await readSkillTool.execute(
      { name: 'layered-skill' },
      ctx,
    )) as ReadSkillResult;
    expect(readPlugin.source).toBe('plugin');
    expect(readPlugin.content).toContain('PLUGIN_LAYER_BODY');

    // 3. maxChars pagination and nextStartLine
    await writeText(
      join(repoDir, '.agents/skills/layered-skill/references/large.md'),
      Array.from({ length: 120 }, (_, idx) => `Line ${idx + 1}: ${'A'.repeat(40)}`).join('\n'),
    );
    const truncatedRead = (await readSkillTool.execute(
      {
        name: 'layered-skill',
        project: 'oss-repo',
        relativePath: 'references/large.md',
        maxChars: 500,
      },
      ctx,
    )) as ReadSkillResult;
    expect(truncatedRead.truncated).toBe(true);
    expect(truncatedRead.totalLines).toBe(120);
    expect(truncatedRead.nextStartLine).toBeGreaterThan(1);
    expect(Buffer.byteLength(truncatedRead.content, 'utf8')).toBeLessThanOrEqual(500);

    // 4. Reject traversal, invalid skill names, and absolute paths with zero host-path leak
    const badInputs: Array<Record<string, unknown>> = [
      { name: '../outside-secrets', project: 'oss-repo' },
      { name: 'layered/skill', project: 'oss-repo' },
      { name: 'layered\\skill', project: 'oss-repo' },
      { name: 'layered-skill', project: 'oss-repo', relativePath: '../SKILL.md' },
      { name: 'layered-skill', project: 'oss-repo', relativePath: 'references/../../SKILL.md' },
      { name: 'layered-skill', project: 'oss-repo', relativePath: '/etc/passwd' },
      { name: 'layered-skill', project: 'oss-repo', relativePath: 'C:\\Windows\\win.ini' },
      { name: 'non-existent-skill-xyz', project: 'oss-repo' },
      { name: 'layered-skill', project: 'oss-repo', relativePath: 'references/missing.md' },
    ];

    for (const badArg of badInputs) {
      let caught: unknown = null;
      try {
        await readSkillTool.execute(badArg, ctx);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(WmcError);
      assertNoHostPathLeak({
        code: (caught as WmcError).code,
        message: (caught as WmcError).message,
        details: (caught as WmcError).details,
      });
    }

    // 5. Symlink / Windows junction escape guard
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    const escapeRefsLink = join(repoDir, '.agents/skills/layered-skill/escape-refs');
    let symlinkReady = false;
    try {
      await symlink(outsideDir, escapeRefsLink, linkType);
      symlinkReady = true;
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code !== 'EPERM' && code !== 'EACCES') {
        throw err;
      }
    }

    if (symlinkReady) {
      let escapeErr: unknown = null;
      try {
        await readSkillTool.execute(
          {
            name: 'layered-skill',
            project: 'oss-repo',
            relativePath: 'escape-refs/top-secret.md',
          },
          ctx,
        );
      } catch (err: unknown) {
        escapeErr = err;
      }
      expect(escapeErr).toBeInstanceOf(WmcError);
      expect((escapeErr as WmcError).code).toBe('SYMLINK_ESCAPE');
      assertNoHostPathLeak({
        code: (escapeErr as WmcError).code,
        message: (escapeErr as WmcError).message,
        details: (escapeErr as WmcError).details,
      });
    }

    // 6. Verify HTTP MCP tools/list exposes neutral role schema and tools/call works end-to-end
    const sendMcpRpc = async (method: string, params: Record<string, unknown>) => {
      const req = new Request('http://127.0.0.1:17881/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method,
          params,
        }),
      });
      const res = await handleCodingMcpWebRequest(req, ctx);
      expect(res.status).toBe(200);
      const rawBody = await res.text();
      const dataLines = rawBody
        .split(/\r?\n/u)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .filter((line) => line.length > 0);
      return JSON.parse(dataLines.at(-1) ?? rawBody) as {
        result?: {
          tools?: Array<{
            name: string;
            inputSchema?: { properties?: Record<string, Record<string, unknown>> };
          }>;
          isError?: boolean;
          content?: Array<{ text: string }>;
        };
      };
    };

    const listRpc = await sendMcpRpc('tools/list', {});
    const bootstrapSchema = listRpc.result?.tools?.find((t) => t.name === 'workspace_bootstrap');
    expect(bootstrapSchema?.inputSchema?.properties?.role?.enum).toEqual([
      'planner',
      'implementer',
      'reviewer',
    ]);
    expect(bootstrapSchema?.inputSchema?.properties?.specialist?.description).toBe(
      'Review focus area (core / ux / contract)',
    );

    const callMcpTool = async (name: string, args: Record<string, unknown>) => {
      const rpc = await sendMcpRpc('tools/call', { name, arguments: args });
      expect(rpc.result?.isError).not.toBe(true);
      const payload = JSON.parse(rpc.result?.content?.[0]?.text ?? '{}') as Record<string, unknown>;
      assertNoHostPathLeak(payload);
      return payload;
    };

    const mcpBoot = await callMcpTool('workspace_bootstrap', {
      project: 'oss-repo',
      role: 'reviewer',
      specialist: 'ux',
    });
    expect(mcpBoot.role).toBe('reviewer');
    expect(mcpBoot.specialist).toBe('ux');

    const mcpSkill = await callMcpTool('read_skill', {
      name: 'cf-workers',
      project: 'oss-repo',
    });
    expect(mcpSkill.name).toBe('cf-workers');
    expect(mcpSkill.source).toBe('plugin');
  });
});
