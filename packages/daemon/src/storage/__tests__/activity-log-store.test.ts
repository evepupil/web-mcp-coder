import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActivityLogStore } from '../activity-log-store.js';
import { openWmcDatabase } from '../database.js';

describe('ActivityLogStore', () => {
  let tempDir = '';
  let db: DatabaseSync | null = null;
  let store: ActivityLogStore;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-log-store-'));
    db = openWmcDatabase(join(tempDir, 'data.sqlite'));
    store = new ActivityLogStore(db);
  });

  afterEach(async () => {
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('支持写入、按 ID 查询及多维度条件组合筛选与分页', () => {
    const first = store.insert({
      timestamp: '2026-12-07T08:00:00.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'web-mcp',
      toolName: 'read_file',
      targetSummary: 'src/app.ts',
      argsJson: '{"path":"src/app.ts"}',
      resultSummary: '读取 120 行',
      durationMs: 12,
      status: 'success',
    });

    store.insert({
      timestamp: '2026-12-07T08:01:00.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'web-mcp',
      toolName: 'run_command',
      targetSummary: 'pnpm test 100%',
      argsJson: '{"command":"pnpm test 100%"}',
      resultSummary: '权限未开启',
      durationMs: 3,
      status: 'denied',
      errorCode: 'PERMISSION_DENIED',
    });

    store.insert({
      timestamp: '2026-12-07T08:02:00.000Z',
      source: 'local-control-mcp',
      projectAlias: 'other-app',
      toolName: 'subagent_run',
      targetSummary: '修复登录逻辑',
      argsJson: '{"project":"other-app"}',
      resultSummary: '完成 1 轮',
      durationMs: 4200,
      status: 'success',
      sessionId: 'sess_1',
    });

    const fetched = store.getById(first.id);
    expect(fetched).toEqual(first);
    expect(store.getById('non-existent')).toBeNull();

    const byProject = store.query({ projectAlias: 'web-mcp' });
    expect(byProject.total).toBe(2);
    expect(byProject.items[0]?.toolName).toBe('run_command');
    expect(byProject.items[1]?.toolName).toBe('read_file');

    const byStatusAndTool = store.query({ status: 'denied', toolName: 'run_command' });
    expect(byStatusAndTool.total).toBe(1);
    expect(byStatusAndTool.items[0]?.errorCode).toBe('PERMISSION_DENIED');

    // 搜索关键词包含 % 时应作为字面字符匹配
    const bySearch = store.query({ search: '100%' });
    expect(bySearch.total).toBe(1);
    expect(bySearch.items[0]?.toolName).toBe('run_command');

    const paged = store.query({ limit: 1, offset: 1 });
    expect(paged.total).toBe(3);
    expect(paged.items).toHaveLength(1);
    expect(paged.items[0]?.toolName).toBe('run_command');
  });

  it('queryProjectWindow 精确按项目与时间窗口升序归集变更日志', () => {
    store.insert({
      timestamp: '2026-12-07T09:59:59.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'proj-a',
      toolName: 'read_file',
      targetSummary: 'before.ts',
      argsJson: '{}',
      resultSummary: 'ok',
      durationMs: 10,
      status: 'success',
    });
    store.insert({
      timestamp: '2026-12-07T10:00:05.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'proj-a',
      toolName: 'edit_file',
      targetSummary: 'src/a.ts',
      argsJson: '{}',
      resultSummary: 'updated',
      diffText: '--- a\n+++ b',
      durationMs: 25,
      status: 'success',
    });
    store.insert({
      timestamp: '2026-12-07T10:00:10.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'proj-b',
      toolName: 'write_file',
      targetSummary: 'src/b.ts',
      argsJson: '{}',
      resultSummary: 'created',
      durationMs: 18,
      status: 'success',
    });
    store.insert({
      timestamp: '2026-12-07T10:00:20.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'proj-a',
      toolName: 'run_command',
      targetSummary: 'pnpm lint',
      argsJson: '{}',
      resultSummary: 'exit 0',
      exitCode: 0,
      durationMs: 320,
      status: 'success',
    });

    const entries = store.queryProjectWindow(
      'proj-a',
      '2026-12-07T10:00:00.000Z',
      '2026-12-07T10:01:00.000Z',
    );
    expect(entries.map((entry) => entry.toolName)).toEqual(['edit_file', 'run_command']);
  });

  it('getOverviewStats 准确计算 KPI、P95 耗时、成功率、分时桶、项目分布与工具排行', () => {
    const now = new Date('2026-12-07T15:00:00.000Z');

    // 7 天之外的历史记录，在 24h 窗口中应被排除
    store.insert({
      timestamp: '2026-11-20T05:00:00.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'old-proj',
      toolName: 'read_file',
      targetSummary: 'old.ts',
      argsJson: '{}',
      resultSummary: 'ok',
      durationMs: 5000,
      status: 'success',
    });

    const samples = [
      {
        timestamp: '2026-12-07T10:10:00.000Z',
        source: 'remote-coding-mcp' as const,
        projectAlias: 'alpha',
        toolName: 'read_file',
        durationMs: 10,
        status: 'success' as const,
      },
      {
        timestamp: '2026-12-07T10:20:00.000Z',
        source: 'remote-coding-mcp' as const,
        projectAlias: 'alpha',
        toolName: 'edit_file',
        durationMs: 20,
        status: 'success' as const,
      },
      {
        timestamp: '2026-12-07T10:30:00.000Z',
        source: 'remote-coding-mcp' as const,
        projectAlias: 'alpha',
        toolName: 'run_command',
        durationMs: 100,
        status: 'success' as const,
      },
      {
        timestamp: '2026-12-07T11:05:00.000Z',
        source: 'remote-coding-mcp' as const,
        projectAlias: 'beta',
        toolName: 'delete_path',
        durationMs: 5,
        status: 'denied' as const,
      },
      {
        timestamp: '2026-12-07T11:15:00.000Z',
        source: 'remote-coding-mcp' as const,
        projectAlias: 'beta',
        toolName: 'read_file',
        durationMs: 15,
        status: 'out_of_bounds' as const,
      },
      {
        timestamp: '2026-12-07T11:25:00.000Z',
        source: 'remote-coding-mcp' as const,
        projectAlias: 'alpha',
        toolName: 'run_command',
        durationMs: 400,
        status: 'error' as const,
      },
      {
        timestamp: '2026-12-07T12:00:00.000Z',
        source: 'subagent' as const,
        projectAlias: 'alpha',
        toolName: 'subagent_run',
        durationMs: 1000,
        status: 'success' as const,
      },
    ];

    for (const sample of samples) {
      store.insert({
        timestamp: sample.timestamp,
        source: sample.source,
        projectAlias: sample.projectAlias,
        toolName: sample.toolName,
        targetSummary: 'target',
        argsJson: '{}',
        resultSummary: 'summary',
        durationMs: sample.durationMs,
        status: sample.status,
      });
    }

    const stats = store.getOverviewStats('24h', undefined, now);
    expect(stats.totalCalls).toBe(7);
    expect(stats.readCalls).toBe(2);
    expect(stats.writeCalls).toBe(2);
    expect(stats.execCalls).toBe(2);
    expect(stats.deniedCount).toBe(2);
    expect(stats.errorCount).toBe(1);
    expect(stats.activeProjects).toBe(2);
    expect(stats.subagentTurns).toBe(1);
    expect(stats.avgDurationMs).toBe(221.43);
    expect(stats.p95DurationMs).toBe(1000);
    expect(stats.successRate).toBe(57.14);

    expect(stats.hourlyBuckets).toHaveLength(24);
    const hour10 = stats.hourlyBuckets[10];
    expect(hour10).toEqual({
      hour: '10:00',
      successCount: 2,
      execCount: 1,
      errorOrDeniedCount: 0,
      avgDurationMs: 43.33,
    });

    const hour11 = stats.hourlyBuckets[11];
    expect(hour11).toEqual({
      hour: '11:00',
      successCount: 0,
      execCount: 0,
      errorOrDeniedCount: 3,
      avgDurationMs: 140,
    });

    expect(stats.projectBreakdown[0]).toEqual({
      projectAlias: 'alpha',
      calls: 5,
      avgDurationMs: 306,
      errorOrDeniedCount: 1,
    });
    expect(stats.projectBreakdown[1]).toEqual({
      projectAlias: 'beta',
      calls: 2,
      avgDurationMs: 10,
      errorOrDeniedCount: 2,
    });

    const runCommandRank = stats.toolRanking.find((item) => item.toolName === 'run_command');
    expect(runCommandRank).toEqual({
      toolName: 'run_command',
      calls: 2,
      avgDurationMs: 250,
      maxDurationMs: 400,
      failedCount: 1,
    });

    const betaOnly = store.getOverviewStats('24h', 'beta', now);
    expect(betaOnly.totalCalls).toBe(2);
    expect(betaOnly.activeProjects).toBe(1);
  });

  it('prune 按保留天数与最大行数双重清理历史日志', () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const timestamps = [
      '2026-10-01T00:00:00.000Z',
      '2026-12-05T10:00:00.000Z',
      '2026-12-06T10:00:00.000Z',
      '2026-12-07T10:00:00.000Z',
      '2026-12-07T11:00:00.000Z',
    ];

    for (const timestamp of timestamps) {
      store.insert({
        timestamp,
        source: 'remote-coding-mcp',
        projectAlias: 'alpha',
        toolName: 'read_file',
        targetSummary: 'a.ts',
        argsJson: '{}',
        resultSummary: 'ok',
        durationMs: 10,
        status: 'success',
      });
    }

    // 保留最近 30 天且最多保留 2 条 -> 删掉 10-01 + 12-05 + 12-06 共 3 条
    const removed = store.prune(30, 2, now);
    expect(removed).toBe(3);

    const remaining = store.query();
    expect(remaining.total).toBe(2);
    expect(remaining.items.map((item) => item.timestamp)).toEqual([
      '2026-12-07T11:00:00.000Z',
      '2026-12-07T10:00:00.000Z',
    ]);

    expect(store.clear()).toBe(2);
    expect(store.query().total).toBe(0);
  });
});
