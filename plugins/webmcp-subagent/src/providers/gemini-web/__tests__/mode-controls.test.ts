import { WmcError } from '@wmc/shared';
import type { Page } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import {
  type ModePairSnapshot,
  didModePairFlipToTarget,
  isModeControlStateActive,
  matchExecutionModeLabel,
} from '../mode-controls.js';
import { GeminiWebProvider } from '../provider.js';

function createPairSnapshot(overrides?: {
  readonly targetActive?: boolean;
  readonly siblingActive?: boolean;
  readonly targetClass?: string;
  readonly siblingClass?: string;
  readonly targetBg?: string;
  readonly siblingBg?: string;
  readonly targetAria?: string;
  readonly siblingAria?: string;
  readonly placeholder?: string;
}): ModePairSnapshot {
  return {
    target: {
      label: '任务',
      active: overrides?.targetActive ?? false,
      ariaState: overrides?.targetAria ?? '||||',
      classSignature: overrides?.targetClass ?? 'btn::wrap',
      bgColor: overrides?.targetBg ?? 'rgba(0, 0, 0, 0)|rgb(31, 31, 31)',
    },
    sibling: {
      label: '对话',
      active: overrides?.siblingActive ?? true,
      ariaState: overrides?.siblingAria ?? 'true||||',
      classSignature: overrides?.siblingClass ?? 'btn selected::wrap',
      bgColor: overrides?.siblingBg ?? 'rgb(211, 227, 253)|rgb(4, 30, 73)',
    },
    method: 'pair',
    editorPlaceholder: overrides?.placeholder ?? '问问 Gemini',
    observedControls: ['对话', '任务'],
  };
}

describe('matchExecutionModeLabel', () => {
  it('准确识别中英文对话与任务/Work 标签及常见角标后缀', () => {
    expect(matchExecutionModeLabel('任务')).toBe('task');
    expect(matchExecutionModeLabel('工作')).toBe('task');
    expect(matchExecutionModeLabel('Work')).toBe('task');
    expect(matchExecutionModeLabel('Task')).toBe('task');
    expect(matchExecutionModeLabel('任务 新')).toBe('task');
    expect(matchExecutionModeLabel('Work (Beta)')).toBe('task');
    expect(matchExecutionModeLabel('任务模式')).toBe('task');

    expect(matchExecutionModeLabel('对话')).toBe('chat');
    expect(matchExecutionModeLabel('聊天')).toBe('chat');
    expect(matchExecutionModeLabel('Chat')).toBe('chat');
  });

  it('拒绝无关侧边栏或操作按钮文本，避免误点', () => {
    expect(matchExecutionModeLabel('新建对话')).toBeNull();
    expect(matchExecutionModeLabel('删除任务')).toBeNull();
    expect(matchExecutionModeLabel('发送')).toBeNull();
    expect(matchExecutionModeLabel('')).toBeNull();
  });
});

describe('isModeControlStateActive & didModePairFlipToTarget', () => {
  it('识别 ARIA 属性与常见选中类名', () => {
    expect(isModeControlStateActive({ ariaPressed: 'true' })).toBe(true);
    expect(isModeControlStateActive({ ariaSelected: 'true' })).toBe(true);
    expect(isModeControlStateActive({ ariaChecked: 'true' })).toBe(true);
    expect(isModeControlStateActive({ dataSelected: 'true' })).toBe(true);
    expect(
      isModeControlStateActive({ classNames: ['gem-segmented-button-action is-selected'] }),
    ).toBe(true);
    expect(isModeControlStateActive({ classNames: ['mat-button-toggle-checked'] })).toBe(true);
    expect(isModeControlStateActive({ classNames: ['gem-segmented-button-action'] })).toBe(false);
  });

  it('验证点击后显式激活、混淆类名对端翻转与未生效拦截', () => {
    const before = createPairSnapshot();
    const afterExplicit = createPairSnapshot({
      targetActive: true,
      siblingActive: false,
      targetAria: 'true||||',
      siblingAria: 'false||||',
    });
    expect(didModePairFlipToTarget(before, afterExplicit)).toBe(true);

    // 即使页面使用混淆类名且无 ARIA 标记，目标与对端样式同时翻转也视为切换成功
    const beforeObfuscated = createPairSnapshot({
      targetActive: false,
      siblingActive: false,
      targetAria: '||||',
      siblingAria: '||||',
      targetClass: 'gds-a::p1',
      siblingClass: 'gds-b::p2',
    });
    const afterObfuscated = createPairSnapshot({
      targetActive: false,
      siblingActive: false,
      targetAria: '||||',
      siblingAria: '||||',
      targetClass: 'gds-b::p1',
      siblingClass: 'gds-a::p2',
    });
    expect(didModePairFlipToTarget(beforeObfuscated, afterObfuscated)).toBe(true);

    // 点击后状态纹丝不动，必须判定为未生效
    expect(didModePairFlipToTarget(before, before)).toBe(false);
  });
});

describe('GeminiWebProvider.submitPrompt strict task mode guard', () => {
  it('新建 task（Work）会话但未能确认切换生效时直接报错中止，绝不静默退回普通聊天发送', async () => {
    const provider = new GeminiWebProvider();
    const fillSpy = vi.fn(async () => undefined);
    const unchangedPair = createPairSnapshot();

    const mockPage = {
      url: () => 'https://gemini.google.com/app',
      waitForTimeout: vi.fn(async () => undefined),
      evaluate: vi.fn(async () => ({
        pair: unchangedPair,
        observedControls: ['对话', '任务'],
      })),
      locator: () => ({
        first: () => ({
          scrollIntoViewIfNeeded: async () => undefined,
          click: async () => undefined,
          isVisible: async () => true,
          fill: fillSpy,
          innerText: async () => '',
        }),
        count: async () => 0,
      }),
    } as unknown as Page;

    await expect(
      provider.submitPrompt(mockPage, {
        prompt: '纯云端沙箱竞赛任务',
        mode: 'task',
        model: 'default',
        isNewSession: true,
      }),
    ).rejects.toThrow(WmcError);

    expect(fillSpy).not.toHaveBeenCalled();
  });
});
