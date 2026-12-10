import { WmcError } from '@wmc/shared';
import type { Page } from 'playwright-core';
import { describe, expect, it, vi } from 'vitest';
import {
  type ModePairSnapshot,
  didModePairFlipToTarget,
  isModeControlStateActive,
  matchExecutionModeLabel,
  selectModelPreference,
} from '../mode-controls.js';
import { GeminiWebProvider } from '../provider.js';
import {
  GEMINI_MODEL_MENU_BUTTON_SELECTORS,
  GEMINI_MODEL_OPTION_MODE_IDS,
  GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR,
  GEMINI_PERIODIC_PICKER_TILE_SELECTOR,
  GEMINI_THINKING_LEVEL_TRIGGER_SELECTORS,
} from '../selectors.js';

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

describe('selectModelPreference data-mode-id 抗译文切换、<compact-periodic-picker> 与 thinkingLevel 闭环', () => {
  it('当按钮文本被翻译污染时优先以 data-mode-id 选中目标模型并悬停应用 thinkingLevel', async () => {
    const carbonId = GEMINI_MODEL_OPTION_MODE_IDS.carbon;
    let menuOpen = false;
    let selectedModel = 'Hydrogen';
    let selectedThinking = 'Medium';
    let submenuOpen = false;

    const carbonOptionClick = vi.fn(async () => {
      selectedModel = 'Carbon';
      menuOpen = false;
    });
    const thinkingTriggerHover = vi.fn(async () => {
      submenuOpen = true;
    });
    const highChoiceClick = vi.fn(async () => {
      selectedThinking = 'High';
      submenuOpen = false;
      menuOpen = false;
    });

    const emptyLoc = {
      isVisible: async () => false,
      isDisabled: async () => false,
      getAttribute: async () => null,
      innerText: async () => '',
      click: async () => undefined,
      hover: async () => undefined,
      count: async () => 0,
      first: () => emptyLoc,
      nth: () => emptyLoc,
    };

    const menuBtnLoc = {
      ...emptyLoc,
      isVisible: async () => true,
      isDisabled: async () => false,
      // innerText 被翻译成无关词，但 aria-label 保留真实状态
      innerText: async () => '碳酸盐',
      getAttribute: async (attr: string) => {
        if (attr === 'aria-label') {
          return `Open mode picker, currently ${selectedModel} ${selectedThinking}`;
        }
        if (attr === 'aria-expanded') {
          return menuOpen ? 'true' : 'false';
        }
        return null;
      },
      click: async () => {
        menuOpen = !menuOpen;
      },
      first: () => menuBtnLoc,
    };

    const mockPage = {
      waitForTimeout: vi.fn(async () => undefined),
      keyboard: {
        press: vi.fn(async (key: string) => {
          if (key === 'Escape') {
            menuOpen = false;
            submenuOpen = false;
          }
        }),
      },
      mouse: { move: vi.fn(async () => undefined) },
      locator: (selector: string) => {
        if (selector === GEMINI_MODEL_MENU_BUTTON_SELECTORS[0]) {
          return menuBtnLoc;
        }
        if (
          selector.includes('[role="menuitemradio"]') &&
          selector.includes(':not([data-mode-id])')
        ) {
          const highChoice = {
            ...emptyLoc,
            isVisible: async () => menuOpen && submenuOpen,
            innerText: async () => 'High\nMaximum reasoning depth',
            getAttribute: async (attr: string) =>
              attr === 'aria-checked' ? (selectedThinking === 'High' ? 'true' : 'false') : null,
            click: highChoiceClick,
          };
          return {
            ...emptyLoc,
            count: async () => (menuOpen && submenuOpen ? 1 : 0),
            nth: () => highChoice,
          };
        }
        if (selector.includes('bard-mode-switcher [role="menuitemradio"]')) {
          return {
            ...emptyLoc,
            first: () => ({
              ...emptyLoc,
              isVisible: async () => menuOpen,
            }),
          };
        }
        if (selector === `[data-mode-id="${carbonId}"]`) {
          const opt = {
            ...emptyLoc,
            isVisible: async () => menuOpen,
            getAttribute: async (attr: string) =>
              attr === 'aria-checked' ? (selectedModel === 'Carbon' ? 'true' : 'false') : null,
            click: carbonOptionClick,
          };
          return { ...opt, first: () => opt };
        }
        if (
          selector.includes(`[data-mode-id="${carbonId}"]`) &&
          selector.includes('bard-mode-option')
        ) {
          const opt = {
            ...emptyLoc,
            isVisible: async () => menuOpen,
            getAttribute: async (attr: string) =>
              attr === 'aria-checked' ? (selectedModel === 'Carbon' ? 'true' : 'false') : null,
          };
          return { ...opt, first: () => opt };
        }
        if (selector === GEMINI_THINKING_LEVEL_TRIGGER_SELECTORS[0]) {
          const trig = {
            ...emptyLoc,
            isVisible: async () => menuOpen,
            hover: thinkingTriggerHover,
          };
          return { ...trig, first: () => trig };
        }
        return emptyLoc;
      },
    } as unknown as Page;

    const ok = await selectModelPreference(mockPage, 'carbon', 'high');
    expect(ok).toBe(true);
    expect(carbonOptionClick).toHaveBeenCalledTimes(1);
    expect(thinkingTriggerHover).toHaveBeenCalledTimes(1);
    expect(highChoiceClick).toHaveBeenCalledTimes(1);
  });

  it('遇到新版 <compact-periodic-picker> 视图时自动点击 .list-view-button 切回列表并以 data-mode-id 选中模型', async () => {
    const neonId = GEMINI_MODEL_OPTION_MODE_IDS.neon;
    let menuOpen = false;
    let inListView = false;
    let selectedModel = 'Hydrogen';

    const switchToListViewClick = vi.fn(async () => {
      inListView = true;
    });
    const neonOptionClick = vi.fn(async () => {
      selectedModel = 'Neon';
      menuOpen = false;
    });

    const emptyLoc = {
      isVisible: async () => false,
      isDisabled: async () => false,
      getAttribute: async () => null,
      innerText: async () => '',
      click: async () => undefined,
      hover: async () => undefined,
      count: async () => 0,
      first: () => emptyLoc,
      nth: () => emptyLoc,
    };

    const menuBtnLoc = {
      ...emptyLoc,
      isVisible: async () => true,
      innerText: async () => selectedModel,
      getAttribute: async (attr: string) => {
        if (attr === 'aria-label') {
          return `Open mode picker, currently ${selectedModel}`;
        }
        if (attr === 'aria-expanded') {
          return menuOpen ? 'true' : 'false';
        }
        return null;
      },
      click: async () => {
        menuOpen = !menuOpen;
      },
      first: () => menuBtnLoc,
    };

    const mockPage = {
      waitForTimeout: vi.fn(async () => undefined),
      keyboard: {
        press: vi.fn(async () => {
          menuOpen = false;
        }),
      },
      mouse: { move: vi.fn(async () => undefined) },
      locator: (selector: string) => {
        if (selector === GEMINI_MODEL_MENU_BUTTON_SELECTORS[0]) {
          return menuBtnLoc;
        }
        if (selector.includes('bard-mode-switcher [role="menuitemradio"]')) {
          return {
            ...emptyLoc,
            first: () => ({
              ...emptyLoc,
              isVisible: async () => menuOpen && inListView,
            }),
          };
        }
        if (
          selector.includes(GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR) &&
          selector.includes(GEMINI_PERIODIC_PICKER_TILE_SELECTOR)
        ) {
          return {
            ...emptyLoc,
            first: () => ({
              ...emptyLoc,
              isVisible: async () => menuOpen && !inListView,
            }),
          };
        }
        if (selector === GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR) {
          const btn = {
            ...emptyLoc,
            isVisible: async () => menuOpen && !inListView,
            click: switchToListViewClick,
          };
          return { ...btn, first: () => btn };
        }
        if (selector === `[data-mode-id="${neonId}"]`) {
          const opt = {
            ...emptyLoc,
            isVisible: async () => menuOpen && inListView,
            click: neonOptionClick,
          };
          return { ...opt, first: () => opt };
        }
        return emptyLoc;
      },
    } as unknown as Page;

    const ok = await selectModelPreference(mockPage, 'neon');
    expect(ok).toBe(true);
    expect(switchToListViewClick).toHaveBeenCalledTimes(1);
    expect(neonOptionClick).toHaveBeenCalledTimes(1);
  });
});
