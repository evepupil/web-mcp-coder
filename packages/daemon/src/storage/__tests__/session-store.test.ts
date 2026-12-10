import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWmcDatabase } from '../database.js';
import { SessionStore } from '../session-store.js';

describe('SessionStore', () => {
  let tempDir = '';
  let db: DatabaseSync | null = null;
  let store: SessionStore;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-session-store-'));
    db = openWmcDatabase(join(tempDir, 'data.sqlite'));
    store = new SessionStore(db);
  });

  afterEach(async () => {
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('支持创建、读取及按 Provider/项目/状态筛选列表', async () => {
    const s1 = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
      title: '首轮排查',
      status: 'idle',
      createdAt: '2026-12-07T08:00:00.000Z',
      lastActiveAt: '2026-12-07T08:05:00.000Z',
    });

    const s2 = await store.create({
      sessionId: 'sess_custom_02',
      provider: 'gemini-web',
      projectAlias: 'other-app',
      conversationUrl: 'https://gemini.google.com/app/abc123',
      title: '重构任务',
      status: 'running',
      turnCount: 2,
      createdAt: '2026-12-07T09:00:00.000Z',
      lastActiveAt: '2026-12-07T09:10:00.000Z',
      lastError: null,
    });

    const s3 = await store.create({
      provider: 'claude-web',
      projectAlias: 'web-mcp',
      status: 'closed',
      createdAt: '2026-12-07T07:00:00.000Z',
      lastActiveAt: '2026-12-07T07:30:00.000Z',
    });

    expect(await store.get(s1.sessionId)).toEqual(s1);
    expect(await store.get('missing-session')).toBeNull();

    const all = await store.list();
    expect(all.map((item) => item.sessionId)).toEqual([s2.sessionId, s1.sessionId, s3.sessionId]);

    const geminiOnly = await store.list({ provider: 'gemini-web' });
    expect(geminiOnly.map((item) => item.sessionId)).toEqual([s2.sessionId, s1.sessionId]);

    const webMcpGemini = await store.list({ provider: 'gemini-web', projectAlias: 'web-mcp' });
    expect(webMcpGemini.map((item) => item.sessionId)).toEqual([s1.sessionId]);

    const runningOnly = await store.list({ status: 'running' });
    expect(runningOnly.map((item) => item.sessionId)).toEqual([s2.sessionId]);
  });

  it('支持更新对话 URL、递增轮次、状态流转与启动异常会话兜底修复', async () => {
    const created = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
      status: 'running',
      turnCount: 0,
      createdAt: '2026-12-07T10:00:00.000Z',
      lastActiveAt: '2026-12-07T10:00:00.000Z',
    });

    const updated = await store.update(created.sessionId, {
      conversationUrl: 'https://gemini.google.com/app/xyz789',
      title: '添加单测',
      status: 'idle',
      incrementTurnCount: 1,
      lastActiveAt: '2026-12-07T10:02:00.000Z',
    });

    expect(updated).not.toBeNull();
    expect(updated?.conversationUrl).toBe('https://gemini.google.com/app/xyz789');
    expect(updated?.title).toBe('添加单测');
    expect(updated?.status).toBe('idle');
    expect(updated?.turnCount).toBe(1);

    const secondTurn = await store.update(created.sessionId, {
      status: 'running',
      incrementTurnCount: 1,
      lastActiveAt: '2026-12-07T10:05:00.000Z',
    });
    expect(secondTurn?.turnCount).toBe(2);
    expect(secondTurn?.status).toBe('running');

    expect(await store.update('missing-id', { status: 'closed' })).toBeNull();

    // 模拟守护进程异常重启，仅将 running 会话标记为 error
    const idleSession = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
      status: 'idle',
    });
    const marked = await store.markStaleRunningAsError('进程异常退出');
    expect(marked).toBe(1);

    const recovered = await store.get(created.sessionId);
    expect(recovered?.status).toBe('error');
    expect(recovered?.lastError).toBe('进程异常退出');

    const unaffected = await store.get(idleSession.sessionId);
    expect(unaffected?.status).toBe('idle');
  });

  it('支持删除会话并准确返回删除结果', async () => {
    const session = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
    });

    expect(await store.delete(session.sessionId)).toBe(true);
    expect(await store.delete(session.sessionId)).toBe(false);
    expect(await store.get(session.sessionId)).toBeNull();
  });

  it('支持持久化任务模式、模型偏好、纯净模式、实时进度与最新回复内容', async () => {
    const created = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
      mode: 'task',
      model: 'carbon',
      pure: true,
      status: 'running',
      progressText: '正在沙箱中执行测试',
    });

    expect(created.mode).toBe('task');
    expect(created.model).toBe('carbon');
    expect(created.pure).toBe(true);
    expect(created.progressText).toBe('正在沙箱中执行测试');
    expect(created.lastReply).toBeNull();

    const completed = await store.update(created.sessionId, {
      status: 'idle',
      progressText: null,
      lastReply: '已完成模块重构并通过全部测试',
      incrementTurnCount: 1,
    });
    expect(completed?.mode).toBe('task');
    expect(completed?.pure).toBe(true);
    expect(completed?.progressText).toBeNull();
    expect(completed?.lastReply).toBe('已完成模块重构并通过全部测试');
    expect(completed?.turnCount).toBe(1);

    const toggled = await store.update(created.sessionId, { pure: false });
    expect(toggled?.pure).toBe(false);
  });

  it('persists priority, ephemeral, and weight alongside pure mode and filters by priority', async () => {
    const standardSession = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
      mode: 'task',
      weight: 4,
    });
    const reservedSession = await store.create({
      provider: 'gemini-web',
      projectAlias: 'web-mcp',
      mode: 'task',
      pure: true,
      priority: 'reserved',
      ephemeral: true,
      weight: 4,
    });

    expect(await store.get(reservedSession.sessionId)).toEqual(reservedSession);
    expect(reservedSession.priority).toBe('reserved');
    expect(reservedSession.ephemeral).toBe(true);
    expect(reservedSession.weight).toBe(4);
    expect(reservedSession.pure).toBe(true);

    const reservedList = await store.list({ priority: 'reserved' });
    expect(reservedList.map((s) => s.sessionId)).toEqual([reservedSession.sessionId]);

    const standardList = await store.list({ priority: 'standard' });
    expect(standardList.map((s) => s.sessionId)).toEqual([standardSession.sessionId]);
  });
});
