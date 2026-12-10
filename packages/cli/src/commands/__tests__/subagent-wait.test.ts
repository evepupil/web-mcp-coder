import type { SubagentPollResult } from '@wmc/shared';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WAIT_COMPACT_MAX_CHARS,
  DEFAULT_WAIT_INTERVAL_MS,
  DEFAULT_WAIT_TIMEOUT_SECONDS,
  parseCompactOption,
  truncateCliWaitReply,
  waitForSubagentSessions,
} from '../subagent.js';

function makePollSnapshot(
  sessionId: string,
  status: SubagentPollResult['status'],
  reply: string | null,
): SubagentPollResult {
  return {
    sessionId,
    provider: 'gemini-web',
    project: 'demo',
    mode: 'task',
    model: 'carbon',
    status,
    turnCount: status === 'running' ? 0 : 1,
    title: sessionId,
    conversationUrl: `https://gemini.google.com/app/${sessionId}`,
    progressText: status === 'running' ? 'running...' : null,
    reply,
    lastError: status === 'error' ? 'boom' : null,
    durationMs: 1_200,
    toolChanges: [],
    lastActiveAt: '2026-12-10T04:25:00.000Z',
  };
}

describe('CLI wmc subagent wait aggregator', () => {
  it('enforces default timeout, interval and compact reply bounds', () => {
    expect(DEFAULT_WAIT_TIMEOUT_SECONDS).toBe(600);
    expect(DEFAULT_WAIT_INTERVAL_MS).toBe(2_000);
    expect(DEFAULT_WAIT_COMPACT_MAX_CHARS).toBe(1_200);
    expect(parseCompactOption(undefined)).toBe(true);
    expect(parseCompactOption(true)).toBe(true);
    expect(parseCompactOption('false')).toBe(false);
    expect(parseCompactOption(false)).toBe(false);

    const clipped = truncateCliWaitReply('A'.repeat(1_800), true);
    expect(clipped.replyTruncated).toBe(true);
    expect(clipped.replyChars).toBe(1_800);
    expect(clipped.reply?.length).toBeLessThanOrEqual(1_200);

    const full = truncateCliWaitReply('A'.repeat(1_800), false);
    expect(full.replyTruncated).toBe(false);
    expect(full.reply?.length).toBe(1_800);
  });

  it('polls concurrently until all sessions settle without re-polling completed sessions', async () => {
    const pollCounts = new Map<string, number>();
    let tick = 0;

    const result = await waitForSubagentSessions({
      sessionIds: ['sess_mock_01', 'sess_mock_02'],
      timeoutSeconds: 10,
      intervalMs: 10,
      sleepFn: async () => {
        tick += 1;
      },
      pollSession: async (id) => {
        pollCounts.set(id, (pollCounts.get(id) ?? 0) + 1);
        if (id === 'sess_mock_01') {
          return makePollSnapshot('sess_mock_01', 'idle', 'A'.repeat(1_500));
        }
        return tick >= 2
          ? makePollSnapshot('sess_mock_02', 'idle', 'STATUS: PASS')
          : makePollSnapshot('sess_mock_02', 'running', null);
      },
    });

    expect(result.allCompleted).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(result.completedCount).toBe(2);
    expect(result.runningCount).toBe(0);
    expect(pollCounts.get('sess_mock_01')).toBe(1);
    expect(pollCounts.get('sess_mock_02')).toBe(3);
    expect(result.sessions[0]?.reply?.length).toBeLessThanOrEqual(1_200);
    expect(result.sessions[0]?.replyTruncated).toBe(true);
    expect(result.sessions[1]?.reply).toBe('STATUS: PASS');
  });
});
