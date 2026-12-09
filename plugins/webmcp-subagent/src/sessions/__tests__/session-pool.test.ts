import type { ActivityLogEntry, ProjectConfig } from '@wmc/shared';
import { describe, expect, it, vi } from 'vitest';
import { extractToolChangesFromLogs } from '../helpers.js';
import { buildSessionTitle, buildSubagentPrompt } from '../prompt-builder.js';
import { IdleEvictionTracker, SessionTaskQueue } from '../session-pool.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => undefined;
  let rejectFn: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: resolveFn,
    reject: rejectFn,
  };
}

function createSampleProject(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  const now = '2026-12-07T10:00:00.000Z';
  return {
    alias: 'web-mcp-coder',
    rootPath: '/workspace/web-mcp-coder',
    description: '本地多项目编程 MCP 与子代理平台',
    enabled: true,
    permissions: {
      read: true,
      write: true,
      deleteMove: false,
      exec: true,
    },
    commandTimeoutMs: 30_000,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('SessionTaskQueue', () => {
  it('同一 sessionId 严格按 FIFO 顺序串行执行，后序任务必须等待前序完成', async () => {
    const queue = new SessionTaskQueue();
    const events: string[] = [];
    const gate1 = createDeferred<void>();
    const gate2 = createDeferred<void>();

    const first = queue.enqueue('sess-alpha', async () => {
      events.push('start:1');
      await gate1.promise;
      events.push('end:1');
      return 'result-1';
    });

    const second = queue.enqueue('sess-alpha', async () => {
      events.push('start:2');
      await gate2.promise;
      events.push('end:2');
      return 'result-2';
    });

    const third = queue.enqueue('sess-alpha', async () => {
      events.push('start:3');
      events.push('end:3');
      return 'result-3';
    });

    expect(queue.getPendingCount('sess-alpha')).toBe(3);
    expect(queue.isSessionBusy('sess-alpha')).toBe(true);
    expect(queue.getTotalPendingCount()).toBe(3);

    await Promise.resolve();
    expect(events).toEqual(['start:1']);

    gate1.resolve();
    expect(await first).toBe('result-1');
    await Promise.resolve();
    expect(events).toEqual(['start:1', 'end:1', 'start:2']);

    gate2.resolve();
    expect(await second).toBe('result-2');
    expect(await third).toBe('result-3');
    expect(events).toEqual(['start:1', 'end:1', 'start:2', 'end:2', 'start:3', 'end:3']);

    await Promise.resolve();
    expect(queue.getPendingCount('sess-alpha')).toBe(0);
    expect(queue.isSessionBusy('sess-alpha')).toBe(false);
    expect(queue.getActiveSessionIds()).toEqual([]);
  });

  it('不同 sessionId 彼此独立，可在多标签页下真正并行执行', async () => {
    const queue = new SessionTaskQueue();
    const events: string[] = [];
    const gateA = createDeferred<void>();

    const taskA = queue.enqueue('sess-a', async () => {
      events.push('start:a');
      await gateA.promise;
      events.push('end:a');
      return 'A';
    });

    const taskB = queue.enqueue('sess-b', async () => {
      events.push('start:b');
      events.push('end:b');
      return 'B';
    });

    expect(queue.getActiveSessionIds().sort()).toEqual(['sess-a', 'sess-b']);
    expect(await taskB).toBe('B');
    expect(events).toEqual(['start:a', 'start:b', 'end:b']);

    gateA.resolve();
    expect(await taskA).toBe('A');
    expect(events).toEqual(['start:a', 'start:b', 'end:b', 'end:a']);
  });

  it('前序任务抛错不会导致同会话队列死锁，后续任务继续执行并正确清理计数', async () => {
    const queue = new SessionTaskQueue();
    const executed: string[] = [];

    const failedTask = queue.enqueue('sess-err', async () => {
      executed.push('first');
      throw new Error('simulated failure');
    });

    const recoveredTask = queue.enqueue('sess-err', async () => {
      executed.push('second');
      return 'recovered';
    });

    await expect(failedTask).rejects.toThrow('simulated failure');
    expect(await recoveredTask).toBe('recovered');
    expect(executed).toEqual(['first', 'second']);

    await Promise.resolve();
    expect(queue.getPendingCount('sess-err')).toBe(0);
    expect(queue.getTotalPendingCount()).toBe(0);
  });
});

describe('IdleEvictionTracker', () => {
  it('实例忙碌（activeTasks > 0）时绝不触发回收，空闲并达到超时阈值后安全回收', async () => {
    let nowMs = 10_000;
    const evictedKeys: string[] = [];
    const tracker = new IdleEvictionTracker({
      idleTimeoutMs: 60_000,
      now: () => nowMs,
      onEvict: (key) => {
        evictedKeys.push(key);
      },
    });

    tracker.markBusy('gemini-web');
    tracker.markBusy('gemini-web');

    // 即使经过 10 倍超时时长，只要仍有活跃任务就绝不能回收
    nowMs += 600_000;
    expect(tracker.findExpiredKeys()).toEqual([]);
    expect(await tracker.evictExpired()).toEqual([]);
    expect(evictedKeys).toEqual([]);

    // 结束其中一个任务后依然忙碌（activeTasks === 1）
    tracker.markIdle('gemini-web');
    nowMs += 120_000;
    expect(await tracker.evictExpired()).toEqual([]);

    // 全部任务结束，从当前时间点开始计算空闲时长
    tracker.markIdle('gemini-web');
    expect(tracker.getEntry('gemini-web')?.activeTasks).toBe(0);

    // 未满 60s 不回收
    nowMs += 59_999;
    expect(await tracker.evictExpired()).toEqual([]);

    // touch 重置空闲计时
    tracker.touch('gemini-web');
    nowMs += 50_000;
    expect(await tracker.evictExpired()).toEqual([]);

    // 达到 60s 阈值后触发回收
    nowMs += 10_000;
    expect(await tracker.evictExpired()).toEqual(['gemini-web']);
    expect(evictedKeys).toEqual(['gemini-web']);
    expect(tracker.getEntry('gemini-web')).toBeNull();
  });

  it('onEvict 回调抛错时不会永久卡死该键，下次回收可正常重试', async () => {
    let nowMs = 1_000;
    let shouldFail = true;
    const onEvict = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('close failed');
      }
    });

    const tracker = new IdleEvictionTracker({
      idleTimeoutMs: 5_000,
      now: () => nowMs,
      onEvict,
    });

    tracker.register('gemini-web');
    nowMs += 5_000;

    await expect(tracker.evictExpired()).rejects.toThrow('close failed');
    expect(tracker.getEntry('gemini-web')).not.toBeNull();

    shouldFail = false;
    expect(await tracker.evictExpired()).toEqual(['gemini-web']);
    expect(onEvict).toHaveBeenCalledTimes(2);
    expect(tracker.getEntry('gemini-web')).toBeNull();
  });
});

describe('buildSubagentPrompt & helpers', () => {
  it('新会话提示词包含项目别名、已开放/未开放权限档位、公网 MCP 地址与约束说明', () => {
    const project = createSampleProject();
    const prompt = buildSubagentPrompt({
      project,
      userPrompt: '  请重构 src/auth.ts 并运行测试  ',
      isNewSession: true,
      publicMcpUrl: 'https://demo.trycloudflare.com/mcp',
    });

    expect(prompt).toContain('目标项目别名: web-mcp-coder');
    expect(prompt).toContain('项目说明: 本地多项目编程 MCP 与子代理平台');
    expect(prompt).toContain('read（读取/列目录/搜索/Git 只读）');
    expect(prompt).toContain('write（新建/覆盖/局部编辑文件）');
    expect(prompt).toContain('exec（项目目录内执行命令）');
    expect(prompt).toContain('未开放权限: deleteMove');
    expect(prompt).toContain('编程 MCP 地址: https://demo.trycloudflare.com/mcp');
    expect(prompt).toContain('请重构 src/auth.ts 并运行测试');
  });

  it('复用会话提示词采用精简续接格式，不重复铺陈新会话初始化块', () => {
    const project = createSampleProject({
      permissions: { read: true, write: false, deleteMove: false, exec: false },
    });
    const prompt = buildSubagentPrompt({
      project,
      userPrompt: '补充边界条件单测',
      isNewSession: false,
      publicMcpUrl: null,
    });

    expect(prompt).toContain('[会话续接 · 目标项目: web-mcp-coder]');
    expect(prompt).toContain('补充边界条件单测');
    expect(prompt).not.toContain('[Web MCP Coder 子代理任务指令]');
    expect(prompt).not.toContain('编程 MCP 地址');
  });

  it('纯净模式（pure=true）无论新会话还是续接均原样透传正文，不注入任何 MCP 或项目约束头', () => {
    const project = createSampleProject();
    const rawTask = '直接在云端沙箱 /tmp/hw40_v200_track 运行竞赛基准并同步到 Google Drive';

    const newTurnPrompt = buildSubagentPrompt({
      project,
      userPrompt: `  ${rawTask}  `,
      isNewSession: true,
      publicMcpUrl: 'https://demo.trycloudflare.com/mcp',
      mode: 'task',
      pure: true,
    });
    expect(newTurnPrompt).toBe(rawTask);
    expect(newTurnPrompt).not.toContain('MCP');
    expect(newTurnPrompt).not.toContain('[Web MCP Coder');

    const followUpPrompt = buildSubagentPrompt({
      project,
      userPrompt: '继续推进第二阶段优化',
      isNewSession: false,
      publicMcpUrl: null,
      mode: 'task',
      pure: true,
    });
    expect(followUpPrompt).toBe('继续推进第二阶段优化');
    expect(followUpPrompt).not.toContain('[会话续接');
  });

  it('buildSessionTitle 提取首条非空行并按上限截断', () => {
    expect(buildSessionTitle('\n  \n修复 OAuth 刷新轮换逻辑\n第二行详情')).toBe(
      '修复 OAuth 刷新轮换逻辑',
    );
    expect(buildSessionTitle('1234567890', 6)).toBe('12345…');
  });

  it('extractToolChangesFromLogs 按时间正序归集改动工具记录', () => {
    const base: ActivityLogEntry = {
      id: 'log-1',
      timestamp: '2026-12-07T10:00:05.000Z',
      source: 'remote-coding-mcp',
      projectAlias: 'web-mcp-coder',
      toolName: 'run_command',
      targetSummary: 'pnpm test',
      argsJson: '{}',
      resultSummary: 'exit 0',
      diffText: null,
      commandOutput: null,
      exitCode: 0,
      durationMs: 420,
      status: 'success',
      errorCode: null,
      sessionId: null,
    };

    const earlier: ActivityLogEntry = {
      ...base,
      id: 'log-0',
      timestamp: '2026-12-07T10:00:01.000Z',
      toolName: 'edit_file',
      targetSummary: 'src/index.ts',
      durationMs: 18,
    };

    const changes = extractToolChangesFromLogs([base, earlier]);
    expect(changes).toEqual([
      {
        toolName: 'edit_file',
        targetSummary: 'src/index.ts',
        status: 'success',
        durationMs: 18,
      },
      {
        toolName: 'run_command',
        targetSummary: 'pnpm test',
        status: 'success',
        durationMs: 420,
      },
    ]);
  });
});
