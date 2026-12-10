import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CreateProjectInputSchema, UpdateProjectInputSchema, WmcError } from '@wmc/shared';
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
  DEFAULT_MAX_CHARS as RUN_CHECKS_DEFAULT_MAX_CHARS,
  MAX_ALLOWED_CHARS as RUN_CHECKS_MAX_ALLOWED_CHARS,
  type RunChecksResult,
  runChecksTool,
} from '../tools/exec/run-checks.js';
import { type RunCommandResult, runCommandTool } from '../tools/exec/run-command.js';
import {
  DEFAULT_MAX_CHARS as BATCH_SEARCH_DEFAULT_MAX_CHARS,
  MAX_ALLOWED_CHARS as BATCH_SEARCH_MAX_ALLOWED_CHARS,
  type BatchSearchResult,
  batchSearchTool,
  parseReadOnlyGitArgs,
} from '../tools/read/batch-search.js';
import {
  MAX_OUTLINE_SYMBOLS_PER_FILE,
  DEFAULT_MAX_CHARS as QUICK_OUTLINE_DEFAULT_MAX_CHARS,
  MAX_ALLOWED_CHARS as QUICK_OUTLINE_MAX_ALLOWED_CHARS,
  type QuickOutlineResult,
  quickOutlineTool,
} from '../tools/read/quick-outline.js';
import {
  DEFAULT_MAX_CHARS as READ_FILE_DEFAULT_MAX_CHARS,
  HARD_MAX_CHARS as READ_FILE_HARD_MAX_CHARS,
  type ReadFileResult,
  readFileTool,
} from '../tools/read/read-file.js';
import {
  type BatchEditFilesResult,
  MAX_FAILURE_CONTEXT_BYTES,
  createBatchEditFilesTool,
} from '../tools/write/batch-edit-files.js';
import type { CodingToolContext } from '../types.js';

describe('coding-mcp batched tools, schema budget and output truncation', () => {
  let tempDir = '';
  let repoDir = '';
  let db: DatabaseSync | null = null;
  let projectService: ProjectService;
  let auditor: ToolAuditor;
  let ctx: CodingToolContext;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-fast-'));
    repoDir = join(tempDir, 'repo');
    await mkdir(join(repoDir, 'src'), { recursive: true });

    const configStore = new ConfigStore(join(tempDir, 'config.json'));
    await configStore.load();
    db = openWmcDatabase(join(tempDir, 'data.sqlite'));
    const eventBus = new DaemonEventBus();
    projectService = new ProjectService(configStore, eventBus);
    await projectService.create({
      alias: 'demo',
      rootPath: repoDir,
      permissions: { read: true, write: true, deleteMove: true, exec: true },
    });

    auditor = new ToolAuditor(new ActivityLogStore(db), eventBus);
    ctx = { projectService, auditor };
  });

  afterEach(async () => {
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('4 个新增远端批处理工具的 MCP JSON Schema 总增量不超过 2.5KB (2560B)', async () => {
    const req = new Request('http://127.0.0.1:17881/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const res = await handleCodingMcpWebRequest(req, ctx);
    expect(res.status).toBe(200);
    const bodyText = await res.text();
    const dataLines = bodyText
      .split(/\r?\n/u)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter((l) => l.length > 0);
    const jsonLine = dataLines.at(-1) ?? bodyText;
    const rpc = JSON.parse(jsonLine) as {
      result?: { tools?: Array<{ name: string; [key: string]: unknown }> };
    };
    const tools = rpc.result?.tools ?? [];
    const targetNames = new Set([
      'batch_search',
      'quick_outline',
      'batch_edit_files',
      'run_checks',
    ]);
    const addedTools = tools.filter((t) => targetNames.has(t.name));
    expect(addedTools).toHaveLength(4);
    const totalSchemaBytes = Buffer.byteLength(JSON.stringify(addedTools), 'utf8');
    expect(totalSchemaBytes).toBeLessThanOrEqual(2_560);
  });

  it('read_file 默认 64KB 截断显式返回 totalLines 与 nextStartLine，并拒绝超过 256KB 硬上限', async () => {
    expect(READ_FILE_DEFAULT_MAX_CHARS).toBe(65_536);
    expect(READ_FILE_HARD_MAX_CHARS).toBe(262_144);

    const bigLines = Array.from(
      { length: 2_200 },
      (_, i) => `const line_${i} = "${'x'.repeat(40)}";`,
    );
    await writeFile(join(repoDir, 'src', 'big.ts'), bigLines.join('\n'), 'utf8');

    const res = (await readFileTool.execute(
      { project: 'demo', path: 'src/big.ts' },
      ctx,
    )) as ReadFileResult;
    expect(res.truncated).toBe(true);
    expect(res.totalLines).toBe(2_200);
    expect(res.nextStartLine).toBe(res.endLine + 1);
    expect(Buffer.byteLength(res.content, 'utf8')).toBeLessThanOrEqual(65_536);
    expect(res.hint).toContain(`startLine=${res.nextStartLine}`);

    // 使用 nextStartLine 续读剩余内容（大配额一次读完时不应再包含 nextStartLine）
    const rest = (await readFileTool.execute(
      {
        project: 'demo',
        path: 'src/big.ts',
        startLine: res.nextStartLine,
        maxBytes: 262_144,
      },
      ctx,
    )) as ReadFileResult;
    expect(rest.truncated).toBe(false);
    expect(rest.startLine).toBe(res.nextStartLine);
    expect(rest.endLine).toBe(2_200);
    expect(rest.nextStartLine).toBeUndefined();

    await expect(
      readFileTool.execute({ project: 'demo', path: 'src/big.ts', maxBytes: 262_144 + 1 }, ctx),
    ).rejects.toBeInstanceOf(WmcError);
  });

  it('run_command 强制剥离 ANSI 并对超 32KB 中文/多行输出执行前 8KB + 后 24KB 安全折叠', async () => {
    const scriptPath = join(repoDir, 'emit.mjs');
    await writeFile(
      scriptPath,
      [
        "process.stdout.write('\\x1b[32mHEAD_MARKER\\x1b[0m\\n');",
        "for (let i = 0; i < 1600; i += 1) process.stdout.write('中文填充行-' + i + '-' + 'a'.repeat(30) + '\\n');",
        "process.stdout.write('\\x1b[31mTAIL_ROOT_CAUSE\\x1b[0m\\n');",
      ].join('\n'),
      'utf8',
    );

    const out = (await runCommandTool.execute(
      { project: 'demo', command: `"${process.execPath}" emit.mjs` },
      ctx,
    )) as RunCommandResult;
    expect(out.exitCode).toBe(0);
    expect(out.truncated).toBe(true);
    expect(out.stdout).not.toContain('\x1b[');
    expect(out.stdout).toContain('HEAD_MARKER');
    expect(out.stdout).toContain('TAIL_ROOT_CAUSE');
    expect(out.stdout).toContain('已折叠中间');
    expect(out.stdout).not.toContain('\uFFFD');
  });

  it('batch_search 并发支持 text/regex/glob 并拦截危险 git 注入参数', async () => {
    await writeFile(join(repoDir, 'src', 'alpha.ts'), 'export function findAlpha() {}\n', 'utf8');
    await writeFile(join(repoDir, 'src', 'beta.py'), 'def find_beta():\n  pass\n', 'utf8');

    const res = (await batchSearchTool.execute(
      {
        project: 'demo',
        queries: [
          { type: 'text', pattern: 'findAlpha' },
          { type: 'regex', pattern: 'def\\s+find_beta' },
          { type: 'glob', pattern: '**/*.py', mode: 'files' },
        ],
      },
      ctx,
    )) as BatchSearchResult;

    expect(res.results).toHaveLength(3);
    expect(res.results[0]?.totalMatches).toBeGreaterThanOrEqual(1);
    expect(res.results[1]?.totalMatches).toBeGreaterThanOrEqual(1);
    expect(res.results[2]?.items).toEqual(['src/beta.py']);

    expect(parseReadOnlyGitArgs('log -n 5 --oneline')).toEqual(['log', '-n', '5', '--oneline']);
    expect(() => parseReadOnlyGitArgs('status; rm -rf /')).toThrowError(WmcError);
    expect(() => parseReadOnlyGitArgs('diff --ext-diff')).toThrowError(WmcError);
    expect(() => parseReadOnlyGitArgs('push origin main')).toThrowError(WmcError);
  });

  it('batch_search 两阶段水填充（5 有效查询零饥饿 + 零预算浪费）与单条坏路径 PATH_NOT_FOUND 容错', async () => {
    expect(BATCH_SEARCH_DEFAULT_MAX_CHARS).toBe(32_768);
    expect(BATCH_SEARCH_MAX_ALLOWED_CHARS).toBe(65_536);

    const heavyA = Array.from(
      { length: 200 },
      (_, i) => `export const HEAVY_Q0_${i} = "${'A'.repeat(90)}";`,
    ).join('\n');
    const heavyB = Array.from(
      { length: 200 },
      (_, i) => `export const HEAVY_Q4_${i} = "${'B'.repeat(90)}";`,
    ).join('\n');
    await writeFile(join(repoDir, 'src', 'heavy-a.ts'), heavyA, 'utf8');
    await writeFile(join(repoDir, 'src', 'heavy-b.ts'), heavyB, 'utf8');
    await writeFile(
      join(repoDir, 'src', 'shorts.ts'),
      [
        'export const SHORT_Q1 = "one";',
        'export const SHORT_Q2 = "two";',
        'export const SHORT_Q3 = "three";',
      ].join('\n'),
      'utf8',
    );

    const budgetCap = 20_000;
    const res = (await batchSearchTool.execute(
      {
        project: 'demo',
        maxChars: budgetCap,
        queries: [
          { type: 'text', pattern: 'HEAVY_Q0_', path: 'src/heavy-a.ts', maxResults: 200 },
          { type: 'text', pattern: 'SHORT_Q1', path: 'src/shorts.ts' },
          { type: 'text', pattern: 'SHORT_Q2', path: 'src/shorts.ts' },
          { type: 'text', pattern: 'SHORT_Q3', path: 'src/shorts.ts' },
          { type: 'text', pattern: 'HEAVY_Q4_', path: 'src/heavy-b.ts', maxResults: 200 },
          { type: 'text', pattern: 'ANY_TOKEN', path: 'src/non-existent-dir' },
        ],
      },
      ctx,
    )) as BatchSearchResult;

    expect(res.results).toHaveLength(6);
    expect(res.truncated).toBe(true);

    // 坏路径单条容错，不中断同批查询
    expect(res.results[5]?.error).toBe('PATH_NOT_FOUND');
    expect(res.results[5]?.items).toEqual([]);
    expect(res.results[5]?.totalMatches).toBe(0);

    // 3 条短查询在巨型 Q0 之后 100% 完整保留，绝不饥饿
    expect(res.results[1]?.items).toHaveLength(1);
    expect(res.results[1]?.truncated).toBe(false);
    expect(res.results[2]?.items).toHaveLength(1);
    expect(res.results[2]?.truncated).toBe(false);
    expect(res.results[3]?.items).toHaveLength(1);
    expect(res.results[3]?.truncated).toBe(false);

    // 2 条溢出大查询均获得充足配额，且吸收了短查询释放的公共池额度（显著高于单条平均份额 4000B）
    const q0Bytes = Buffer.byteLength((res.results[0]?.items ?? []).join('\n'), 'utf8');
    const q4Bytes = Buffer.byteLength((res.results[4]?.items ?? []).join('\n'), 'utf8');
    expect(q0Bytes).toBeGreaterThan(6_500);
    expect(q4Bytes).toBeGreaterThan(6_500);
    expect(Buffer.byteLength(JSON.stringify(res), 'utf8')).toBeLessThanOrEqual(budgetCap + 256);
  });

  it('quick_outline 支持单文件 >80 符号（120 符号不腰斩）且混合不存在路径时单路径 ENOENT 容错', async () => {
    expect(MAX_OUTLINE_SYMBOLS_PER_FILE).toBe(500);
    expect(QUICK_OUTLINE_DEFAULT_MAX_CHARS).toBe(32_768);
    expect(QUICK_OUTLINE_MAX_ALLOWED_CHARS).toBe(65_536);

    await writeFile(
      join(repoDir, 'src', 'mod.ts'),
      [
        'export interface Config { ok: boolean; }',
        'const unused = 1;',
        'export function bootApp() {',
        '  return true;',
        '}',
      ].join('\n'),
      'utf8',
    );
    const manySymbolsSource = Array.from(
      { length: 120 },
      (_, idx) => `export function handlerSymbol_${idx}(): number { return ${idx}; }`,
    ).join('\n');
    await writeFile(join(repoDir, 'src', 'many.ts'), manySymbolsSource, 'utf8');

    const out = (await quickOutlineTool.execute(
      {
        project: 'demo',
        paths: ['src/missing-first.ts', 'src/many.ts', 'src/mod.ts', 'src/missing-last.ts'],
        slices: ['src/mod.ts:3-5'],
      },
      ctx,
    )) as QuickOutlineResult;

    expect(out.outlines).toHaveLength(4);
    expect(out.outlines[0]).toEqual({
      path: 'src/missing-first.ts',
      ok: false,
      error: 'ENOENT',
      symbols: [],
    });
    expect(out.outlines[1]?.ok).toBe(true);
    expect(out.outlines[1]?.symbols).toHaveLength(120);
    expect(out.outlines[2]?.ok).toBe(true);
    expect(out.outlines[2]?.symbols.map((s) => s.line)).toEqual([1, 3]);
    expect(out.outlines[3]).toEqual({
      path: 'src/missing-last.ts',
      ok: false,
      error: 'ENOENT',
      symbols: [],
    });
    expect(out.slices[0]?.content).toContain('3: export function bootApp()');
  });

  it('batch_edit_files 支持第 N 个文件写入失败时前 N-1 个文件 100% 回滚并校验 PATH_LOCKED', async () => {
    const fileA = join(repoDir, 'src', 'a.ts');
    const fileB = join(repoDir, 'src', 'b.ts');
    await writeFile(fileA, 'export const a = 1;\n', 'utf8');
    await writeFile(fileB, 'export const b = 2;\n', 'utf8');

    // 1. 第 2 个文件匹配失败 -> 零写入
    const standardTool = createBatchEditFilesTool();
    await expect(
      standardTool.execute(
        {
          project: 'demo',
          files: [
            { path: 'src/a.ts', edits: [{ oldText: 'a = 1', newText: 'a = 10' }] },
            { path: 'src/b.ts', edits: [{ oldText: 'NON_EXISTENT', newText: 'b = 20' }] },
          ],
        },
        ctx,
      ),
    ).rejects.toBeInstanceOf(WmcError);
    expect(await readFile(fileA, 'utf8')).toBe('export const a = 1;\n');

    // 2. 模拟第 2 个文件落盘阶段写入异常 -> 前 N-1 (fileA) 必须 100% 原子回滚
    let callCount = 0;
    const faultTool = createBatchEditFilesTool({
      writeFileFn: async (targetPath, content) => {
        callCount += 1;
        if (callCount === 2) {
          throw new Error('simulated disk error on file #2');
        }
        await writeFile(targetPath, content, 'utf8');
      },
    });
    await expect(
      faultTool.execute(
        {
          project: 'demo',
          files: [
            { path: 'src/a.ts', edits: [{ oldText: 'a = 1', newText: 'a = 99' }] },
            { path: 'src/b.ts', edits: [{ oldText: 'b = 2', newText: 'b = 88' }] },
          ],
        },
        ctx,
      ),
    ).rejects.toThrowError(/已回滚前 1 个文件/u);
    expect(await readFile(fileA, 'utf8')).toBe('export const a = 1;\n');
    expect(await readFile(fileB, 'utf8')).toBe('export const b = 2;\n');
  });

  it('batch_edit_files 支持 >=20 文件 / >=50 处编辑紧凑回包，且匹配失败附带 failedEditIndex 与 ±5 行上下文(<=2KB)', async () => {
    const standardTool = createBatchEditFilesTool();

    // 1. 20 个文件 x 3 处编辑 = 60 处编辑单批通过，以及常规回包紧凑无 diff (<500B)
    const batchSpecs: Array<{
      path: string;
      edits: Array<{ oldText: string; newText: string }>;
    }> = [];
    for (let i = 0; i < 20; i += 1) {
      const rel = `src/f_${i}.ts`;
      await writeFile(
        join(repoDir, rel),
        `export const v1 = ${i};\nexport const v2 = ${i};\nexport const v3 = ${i};\n`,
        'utf8',
      );
      batchSpecs.push({
        path: rel,
        edits: [
          { oldText: `v1 = ${i}`, newText: `v1 = ${i + 100}` },
          { oldText: `v2 = ${i}`, newText: `v2 = ${i + 200}` },
          { oldText: `v3 = ${i}`, newText: `v3 = ${i + 300}` },
        ],
      });
    }
    const bigBatchRes = (await standardTool.execute(
      { project: 'demo', files: batchSpecs },
      ctx,
    )) as BatchEditFilesResult;
    expect(bigBatchRes.filesEdited).toBe(20);
    expect(bigBatchRes.totalReplacements).toBe(60);

    const compactRes = (await standardTool.execute(
      {
        project: 'demo',
        files: batchSpecs.slice(0, 3).map((item, idx) => ({
          path: item.path,
          edits: [{ oldText: `v1 = ${idx + 100}`, newText: `v1 = ${idx + 1000}` }],
        })),
      },
      ctx,
    )) as BatchEditFilesResult;
    expect(Buffer.byteLength(JSON.stringify(compactRes), 'utf8')).toBeLessThan(500);

    // 2. 匹配失败返回 failedEditIndex / failedHunkIndex 与目标行前后 ±5 行带行号上下文 (<=2KB)
    const targetLines = Array.from({ length: 25 }, (_, i) => `const row_${i + 1} = ${i + 1};`);
    targetLines[13] = 'const criticalTargetValue = 42;'; // 第 14 行
    await writeFile(join(repoDir, 'src', 'ctx-target.ts'), targetLines.join('\n'), 'utf8');

    let editErr: unknown;
    try {
      await standardTool.execute(
        {
          project: 'demo',
          files: [
            {
              path: 'src/ctx-target.ts',
              edits: [
                { oldText: 'const row_1 = 1;', newText: 'const row_1 = 101;' },
                {
                  oldText: 'const criticalTargetValue = 999;',
                  newText: 'const criticalTargetValue = 0;',
                },
              ],
            },
          ],
        },
        ctx,
      );
    } catch (err) {
      editErr = err;
    }

    expect(editErr).toBeInstanceOf(WmcError);
    const wmcErr = editErr as WmcError;
    expect(wmcErr.code).toBe('EDIT_MATCH_NOT_FOUND');
    expect(wmcErr.details?.failedEditIndex).toBe(1);
    expect(wmcErr.details?.failedHunkIndex).toBe(1);
    const contextText = String(wmcErr.details?.context ?? '');
    expect(Buffer.byteLength(contextText, 'utf8')).toBeLessThanOrEqual(MAX_FAILURE_CONTEXT_BYTES);
    expect(contextText).toContain('9: const row_9 = 9;');
    expect(contextText).toContain('14: const criticalTargetValue = 42;');
    expect(contextText).toContain('19: const row_19 = 19;');
    expect(contextText).not.toContain('8: const row_8 = 8;');
    expect(contextText).not.toContain('20: const row_20 = 20;');
  });

  it('run_checks 通过态极简(<=256B 零警告)，失败态按 Head 70% + Tail 30% 保留头部报错根因并支持 300s timeout 上限', async () => {
    expect(RUN_CHECKS_DEFAULT_MAX_CHARS).toBe(16_384);
    expect(RUN_CHECKS_MAX_ALLOWED_CHARS).toBe(32_768);
    expect(
      CreateProjectInputSchema.safeParse({
        alias: 'p1',
        rootPath: '/tmp/p1',
        commandTimeoutMs: 300_000,
      }).success,
    ).toBe(true);
    expect(
      UpdateProjectInputSchema.safeParse({
        commandTimeoutMs: 300_001,
      }).success,
    ).toBe(false);

    // 1. compact 通过态：零警告回传且整包 JSON <= 256B（同时验证 timeoutMs=300_000 单次覆盖合法）
    const passOnly = (await runChecksTool.execute(
      {
        project: 'demo',
        timeoutMs: 300_000,
        commands: [
          {
            name: 'lint',
            command: `"${process.execPath}" -e "console.warn('WARN_NOISE_SHOULD_NOT_RETURN')"`,
          },
        ],
      },
      ctx,
    )) as RunChecksResult;
    expect(passOnly.passedCount).toBe(1);
    expect(passOnly.failedCount).toBe(0);
    expect(passOnly.results[0]?.output).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(passOnly), 'utf8')).toBeLessThanOrEqual(256);

    // 2. 失败态：Head 70% + Tail 30%，保留顶部 Rust error[E0308] 根因与尾部编译摘要，中间插入 \n...[truncated N bytes]...\n
    const rustFailScript = join(repoDir, 'rust-fail.mjs');
    await writeFile(
      rustFailScript,
      [
        "process.stderr.write('\\x1b[31merror[E0308]\\x1b[0m: mismatched types at src/lib.rs:12:5\\n');",
        "for (let i = 0; i < 600; i += 1) process.stderr.write('   | note_filler_line_' + i + '_' + 'z'.repeat(45) + '\\n');",
        "process.stderr.write('error: could not compile `demo-app` (lib) due to 1 previous error\\n');",
        'process.exit(101);',
      ].join('\n'),
      'utf8',
    );

    const failOut = (await runChecksTool.execute(
      {
        project: 'demo',
        maxChars: 4_000,
        commands: [{ name: 'cargo', command: `"${process.execPath}" rust-fail.mjs` }],
      },
      ctx,
    )) as RunChecksResult;

    expect(failOut.passedCount).toBe(0);
    expect(failOut.failedCount).toBe(1);
    expect(failOut.truncated).toBe(true);
    const outText = failOut.results[0]?.output ?? '';
    expect(outText).not.toContain('\x1b[');
    expect(outText).toContain('error[E0308]: mismatched types at src/lib.rs:12:5');
    expect(outText).toContain('error: could not compile `demo-app` (lib) due to 1 previous error');
    expect(outText).toMatch(/\n\.\.\.\[truncated \d+ bytes\]\.\.\.\n/u);

    const [headPart = '', tailPart = ''] = outText.split(
      /\n\.\.\.\[truncated \d+ bytes\]\.\.\.\n/u,
    );
    const headBytes = Buffer.byteLength(headPart, 'utf8');
    const tailBytes = Buffer.byteLength(tailPart, 'utf8');
    const ratio = headBytes / (headBytes + tailBytes);
    expect(ratio).toBeGreaterThan(0.65);
    expect(ratio).toBeLessThan(0.75);
  });
});
