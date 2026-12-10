import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { sanitizeHeadlessUserAgent } from '../../../browser/browser-session.js';
import { DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS } from '../../../constants.js';
import {
  CONFIRM_CLICK_COUNT_ATTR,
  MAX_CONFIRM_CLICKS_PER_BUTTON,
  clickPendingToolConfirmButtons,
  hasGenuineSubmissionSignal,
  hasPendingToolConfirmDialog,
  readGeminiLiveTickSnapshot,
  readLatestResponseSnapshot,
  waitForSubmissionConfirmed,
} from '../dom-actions.js';
import {
  buildModelOptionCandidateSelectors,
  matchesModelButtonIndicator,
} from '../mode-controls.js';
import {
  GeminiWebProvider,
  hasNewConversationResponse,
  isToolPermissionPromptText,
} from '../provider.js';
import {
  GEMINI_ACTIVE_BUSY_SELECTORS,
  GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
  GEMINI_INLINE_CONFIRM_EXACT_LABELS,
  GEMINI_MODEL_MENU_CONTAINER_SELECTORS,
  GEMINI_MODEL_OPTION_LABELS,
  GEMINI_MODEL_OPTION_MODE_IDS,
  GEMINI_OVERLAY_BACKDROP_SELECTOR,
  GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR,
  GEMINI_SEND_BUTTON_SELECTORS,
} from '../selectors.js';

interface FakeStyle {
  display: string;
  visibility: string;
  opacity: string;
}

interface FakeRect {
  width: number;
  height: number;
}

class FakeTextNode {
  public readonly nodeType = 3;
  public readonly textContent: string;

  public constructor(text: string) {
    this.textContent = text;
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public parentElement: FakeElement | null = null;
  public readonly childNodes: (FakeElement | FakeTextNode)[] = [];
  public style: FakeStyle = { display: 'block', visibility: 'visible', opacity: '1' };
  public rect: FakeRect = { width: 120, height: 28 };
  private readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private directText = '';

  public constructor(
    tagName: string,
    init?: {
      readonly attrs?: Readonly<Record<string, string>>;
      readonly classes?: readonly string[];
      readonly text?: string;
      readonly style?: Partial<FakeStyle>;
      readonly rect?: Partial<FakeRect>;
      readonly children?: readonly (FakeElement | FakeTextNode)[];
    },
  ) {
    this.tagName = tagName;
    if (init?.attrs !== undefined) {
      for (const [k, v] of Object.entries(init.attrs)) {
        this.attrs.set(k, v);
        if (k === 'class') {
          for (const token of v.split(/\s+/u)) {
            if (token.length > 0) this.classes.add(token);
          }
        }
      }
    }
    if (init?.classes !== undefined) {
      for (const cls of init.classes) {
        if (cls.length > 0) this.classes.add(cls);
      }
    }
    if (init?.style !== undefined) {
      this.style = { ...this.style, ...init.style };
    }
    if (init?.rect !== undefined) {
      this.rect = { ...this.rect, ...init.rect };
    }
    if (init?.text !== undefined) {
      this.directText = init.text;
      this.childNodes.push(new FakeTextNode(init.text));
    }
    if (init?.children !== undefined) {
      for (const child of init.children) {
        this.appendChild(child);
      }
    }
  }

  public readonly classList = {
    contains: (token: string): boolean => this.classes.has(token),
    add: (token: string): void => {
      this.classes.add(token);
    },
    remove: (token: string): void => {
      this.classes.delete(token);
    },
  };

  public appendChild(child: FakeElement | FakeTextNode): void {
    if (child instanceof FakeElement) {
      child.parentElement = this;
    }
    this.childNodes.push(child);
  }

  public get textContent(): string {
    if (this.childNodes.length === 0) return this.directText;
    return this.childNodes.map((n) => n.textContent).join('');
  }

  public hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public getBoundingClientRect(): FakeRect {
    return this.rect;
  }

  public closest(selectorList: string): FakeElement | null {
    for (let cur: FakeElement | null = this; cur !== null; cur = cur.parentElement) {
      if (matchesSelectorList(cur, selectorList)) return cur;
    }
    return null;
  }

  public querySelectorAll(selectorList: string): FakeElement[] {
    const found: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (matchesSelectorList(child, selectorList)) found.push(child);
          visit(child);
        }
      }
    };
    visit(this);
    return found;
  }

  public querySelector(selectorList: string): FakeElement | null {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }
}

class FakeHtmlElement extends FakeElement {
  public clickCount = 0;

  public get innerText(): string {
    return this.textContent;
  }

  public click(): void {
    this.clickCount += 1;
  }
}

class FakeSvgElement extends FakeElement {}

function matchesSimpleCompound(el: FakeElement, compound: string): boolean {
  const attrPattern = /\[([^\]=*]+)(\*=|=)?(?:"([^"]*)"|'([^']*)')?\]/gu;
  for (const match of compound.matchAll(attrPattern)) {
    const attrName = (match[1] ?? '').trim();
    const op = match[2];
    const expected = match[3] ?? match[4] ?? '';
    if (!op) {
      if (!el.hasAttribute(attrName)) return false;
    } else {
      const actual = el.getAttribute(attrName);
      if (actual === null) return false;
      if (op === '=' && actual !== expected) return false;
      if (op === '*=' && !actual.includes(expected)) return false;
    }
  }
  const stripped = compound.replace(attrPattern, '').trim();
  if (stripped.length === 0) return true;
  let withoutId = stripped;
  const idMatch = /#([a-zA-Z0-9_-]+)/u.exec(withoutId);
  if (idMatch !== null) {
    if (el.getAttribute('id') !== idMatch[1]) return false;
    withoutId = withoutId.replace(/#[a-zA-Z0-9_-]+/gu, '').trim();
  }
  if (withoutId.length === 0) return true;
  const parts = withoutId.split('.');
  const tagPart = (parts[0] ?? '').trim();
  if (tagPart.length > 0 && el.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
  for (let i = 1; i < parts.length; i += 1) {
    const cls = (parts[i] ?? '').trim();
    if (cls.length > 0 && !el.classList.contains(cls)) return false;
  }
  return true;
}

function matchesSingleChain(el: FakeElement, chainSelector: string): boolean {
  const tokens = chainSelector
    .trim()
    .split(/\s+/u)
    .filter((t) => t.length > 0);
  const lastToken = tokens[tokens.length - 1];
  if (lastToken === undefined || !matchesSimpleCompound(el, lastToken)) return false;
  let ancestor: FakeElement | null = el.parentElement;
  for (let idx = tokens.length - 2; idx >= 0; idx -= 1) {
    const wanted = tokens[idx];
    if (wanted === undefined) return false;
    let matchedAncestor: FakeElement | null = null;
    while (ancestor !== null) {
      if (matchesSimpleCompound(ancestor, wanted)) {
        matchedAncestor = ancestor;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    if (matchedAncestor === null) return false;
    ancestor = matchedAncestor.parentElement;
  }
  return true;
}

function matchesSelectorList(el: FakeElement, selectorList: string): boolean {
  return selectorList
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .some((branch) => matchesSingleChain(el, branch));
}

async function withFakeDom<T>(
  rootChildren: readonly FakeElement[],
  runner: (ctx: { readonly root: FakeHtmlElement; readonly page: Page }) => Promise<T>,
  options?: {
    readonly url?: string;
    readonly onWaitForTimeout?: (ms: number) => Promise<void> | void;
  },
): Promise<T> {
  const root = new FakeHtmlElement('body', { children: rootChildren });
  const prevDoc = Reflect.get(globalThis, 'document');
  const prevWin = Reflect.get(globalThis, 'window');
  const prevHtml = Reflect.get(globalThis, 'HTMLElement');
  const prevSvg = Reflect.get(globalThis, 'SVGElement');

  Reflect.set(globalThis, 'HTMLElement', FakeHtmlElement);
  Reflect.set(globalThis, 'SVGElement', FakeSvgElement);
  Reflect.set(globalThis, 'document', {
    title: 'Gemini',
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    querySelector: (sel: string) => root.querySelector(sel),
  });
  Reflect.set(globalThis, 'window', {
    getComputedStyle: (el: FakeElement): FakeStyle => el.style,
  });

  const currentUrl = options?.url ?? 'https://gemini.google.com/app/conv_test_1';
  const page = {
    url: () => currentUrl,
    waitForTimeout: async (ms: number) => {
      await options?.onWaitForTimeout?.(ms);
    },
    evaluate: async <R, A>(pageFn: (arg: A) => R, arg: A): Promise<R> => pageFn(arg),
    locator: () => ({
      count: async () => 0,
      first: () => ({ isVisible: async () => false }),
    }),
  } as unknown as Page;

  try {
    return await runner({ root, page });
  } finally {
    const restore = (key: string, val: unknown): void => {
      if (val === undefined) Reflect.deleteProperty(globalThis, key);
      else Reflect.set(globalThis, key, val);
    };
    restore('document', prevDoc);
    restore('window', prevWin);
    restore('HTMLElement', prevHtml);
    restore('SVGElement', prevSvg);
  }
}

describe('Gemini Web headless stability, periodic-picker switcher and Turn-2 echo guard', () => {
  it('sanitizeHeadlessUserAgent strips HeadlessChrome/ token cleanly', () => {
    const rawHeadless =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0.0.0 Safari/537.36';
    expect(sanitizeHeadlessUserAgent(rawHeadless)).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    );
  });

  it('hasGenuineSubmissionSignal blocks empty-editor false positive on new conversations', () => {
    const baseSignals = {
      queryCount: 0,
      baselineQueryCount: 0,
      responseCount: 0,
      baselineResponseCount: 0,
      isStopVisible: false,
      isBusyVisible: false,
      urlBecameSpecific: false,
      editorAttachedAndEmpty: true,
      sendButtonStillEnabled: false,
      isNewConversation: true,
    };

    expect(hasGenuineSubmissionSignal(baseSignals)).toBe(false);
    expect(hasGenuineSubmissionSignal({ ...baseSignals, queryCount: 1 })).toBe(true);
    expect(hasGenuineSubmissionSignal({ ...baseSignals, isStopVisible: true })).toBe(true);
    expect(hasGenuineSubmissionSignal({ ...baseSignals, urlBecameSpecific: true })).toBe(true);
    expect(
      hasGenuineSubmissionSignal({
        ...baseSignals,
        isNewConversation: false,
        editorAttachedAndEmpty: true,
        sendButtonStillEnabled: false,
      }),
    ).toBe(true);
    expect(
      hasGenuineSubmissionSignal({
        ...baseSignals,
        isNewConversation: false,
        editorAttachedAndEmpty: true,
        sendButtonStillEnabled: true,
      }),
    ).toBe(false);
  });

  it('selectors support data-mode-id, aria-label precedence, periodic picker and Always allow priority', () => {
    expect(GEMINI_MODEL_MENU_CONTAINER_SELECTORS[0]).toContain('bard-mode-switcher');
    expect(
      buildModelOptionCandidateSelectors(
        GEMINI_MODEL_OPTION_LABELS.carbon,
        GEMINI_MODEL_OPTION_MODE_IDS.carbon,
      ),
    ).toContain(`[data-mode-id="${GEMINI_MODEL_OPTION_MODE_IDS.carbon}"]`);

    // Stale Chrome-translated innerText must not override live aria-label
    expect(
      matchesModelButtonIndicator(
        '霓虹灯',
        'Open mode picker, currently Hydrogen',
        GEMINI_MODEL_OPTION_LABELS.neon,
      ),
    ).toBe(false);
    expect(
      matchesModelButtonIndicator(
        '霓虹灯\nHigh',
        'Open mode picker, currently Carbon High',
        GEMINI_MODEL_OPTION_LABELS.carbon,
        'high',
      ),
    ).toBe(true);

    expect(GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR).toContain('compact-periodic-picker');
    expect(GEMINI_OVERLAY_BACKDROP_SELECTOR).toContain('.cdk-overlay-backdrop');
    expect(GEMINI_SEND_BUTTON_SELECTORS.length).toBeGreaterThanOrEqual(2);
    expect(DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS).toBeGreaterThanOrEqual(10_000);

    expect(GEMINI_DIALOG_CONFIRM_SUBSTRINGS.indexOf('always allow')).toBeLessThan(
      GEMINI_DIALOG_CONFIRM_SUBSTRINGS.indexOf('allow'),
    );
    expect(GEMINI_DIALOG_CONFIRM_SUBSTRINGS.indexOf('始终允许')).toBeLessThan(
      GEMINI_DIALOG_CONFIRM_SUBSTRINGS.indexOf('允许一次'),
    );
    expect(GEMINI_INLINE_CONFIRM_EXACT_LABELS.indexOf('始终允许')).toBeLessThan(
      GEMINI_INLINE_CONFIRM_EXACT_LABELS.indexOf('允许一次'),
    );
    expect(GEMINI_INLINE_CONFIRM_EXACT_LABELS.indexOf('always allow')).toBeLessThan(
      GEMINI_INLINE_CONFIRM_EXACT_LABELS.indexOf('allow once'),
    );
    expect(GEMINI_ACTIVE_BUSY_SELECTORS).not.toContain('thinking-overlay');
  });

  it('hasNewConversationResponse rejects stale Turn-1 text drift on Turn-2+ continuations', () => {
    expect(
      hasNewConversationResponse({
        isNewSession: false,
        responseCount: 1,
        baselineCount: 1,
        latestText: 'Turn 1 reply (slightly mutated)',
        baselineText: 'Turn 1 reply',
      }),
    ).toBe(false);

    expect(
      hasNewConversationResponse({
        isNewSession: false,
        responseCount: 2,
        baselineCount: 1,
        latestText: 'Turn 2 fresh reply',
        baselineText: 'Turn 1 reply',
      }),
    ).toBe(true);
  });

  it('hidden ancestor containers around SVG stop-icon never trigger false busy state', async () => {
    const svgStop = new FakeSvgElement('svg', {
      classes: ['stop-icon'],
      rect: { width: 20, height: 20 },
    });
    const wrapper = new FakeHtmlElement('div', {
      style: { display: 'none', visibility: 'visible', opacity: '1' },
      children: [svgStop],
    });
    const response = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('message-content', {
          children: [new FakeHtmlElement('div', { classes: ['markdown'], text: 'Done' })],
        }),
      ],
    });

    await withFakeDom([wrapper, response], async ({ page }) => {
      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(false);

      wrapper.style = { display: 'flex', visibility: 'visible', opacity: '0' };
      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(false);

      wrapper.style = { display: 'flex', visibility: 'hidden', opacity: '1' };
      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(false);

      wrapper.style = { display: 'flex', visibility: 'visible', opacity: '1' };
      wrapper.setAttribute('hidden', '');
      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(false);
      wrapper.removeAttribute('hidden');

      wrapper.setAttribute('aria-hidden', 'true');
      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(false);
      wrapper.removeAttribute('aria-hidden');

      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(true);

      svgStop.rect = { width: 0, height: 0 };
      expect((await readGeminiLiveTickSnapshot(page)).isStopVisible).toBe(false);
    });
  });

  it('ignores persistent thinking-overlay and 100% determinate mat-progress-bar in awaitReply and Turn-2 submit', async () => {
    const turn1 = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('spark-thinking-steps', {
          children: [new FakeHtmlElement('mat-progress-spinner')],
        }),
        new FakeHtmlElement('message-content', {
          children: [new FakeHtmlElement('div', { classes: ['markdown'], text: 'Turn 1 reply' })],
        }),
      ],
    });
    const determinateBar = new FakeHtmlElement('mat-progress-bar', {
      attrs: { mode: 'determinate', value: '45', 'aria-valuenow': '45', 'aria-valuemax': '100' },
    });
    const turn2 = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('thinking-overlay', { text: 'Running verification\nComplete' }),
        new FakeHtmlElement('spark-thinking-steps', { children: [determinateBar] }),
        new FakeHtmlElement('message-content', {
          children: [
            new FakeHtmlElement('div', {
              classes: ['markdown'],
              text: 'STATUS: PASS\nCHANGED_FILES: NONE',
            }),
          ],
        }),
      ],
    });

    await withFakeDom([turn1, turn2], async ({ page, root }) => {
      expect((await readGeminiLiveTickSnapshot(page)).isBusyVisible).toBe(true);

      determinateBar.setAttribute('value', '100');
      determinateBar.setAttribute('aria-valuenow', '100');
      const doneTick = await readGeminiLiveTickSnapshot(page);
      expect(doneTick.isBusyVisible).toBe(false);
      expect(doneTick.responseCount).toBe(2);

      const provider = new GeminiWebProvider();
      const reply = await provider.awaitReply(
        page,
        {
          conversationUrl: 'https://gemini.google.com/app/conv_test_1',
          baselineCount: 1,
          baselineText: 'Turn 1 reply',
          isNewSession: false,
        },
        { autoConfirmToolDialog: false, timeoutMs: 5_000, mode: 'task' },
      );
      expect(reply.reply).toBe('STATUS: PASS\nCHANGED_FILES: NONE');

      // Turn-3 submission check ignores completed determinate progress bar from prior turn
      root.appendChild(new FakeHtmlElement('user-query', { text: 'Turn 1' }));
      root.appendChild(new FakeHtmlElement('user-query', { text: 'Turn 2' }));
      const fakeEditor = {
        isVisible: async () => true,
        innerText: async () => 'Unsent Turn 3 prompt',
      } as unknown as Parameters<typeof waitForSubmissionConfirmed>[1];
      expect(await waitForSubmissionConfirmed(page, fakeEditor, 2, 2, false, 250)).toBe(false);
    });
  });

  it('counts top-level model-response containers accurately on Turn 2+ non-markdown cards', async () => {
    const turn1 = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('message-content', {
          children: [
            new FakeHtmlElement('div', { classes: ['markdown'], text: 'Turn 1 markdown reply' }),
          ],
        }),
      ],
    });
    const turn2 = new FakeHtmlElement('model-response', {
      children: [new FakeHtmlElement('thinking-overlay', { text: 'Analyzing diff · Complete' })],
    });

    await withFakeDom([turn1, turn2], async ({ page }) => {
      const preCard = await readGeminiLiveTickSnapshot(page);
      expect(preCard.responseCount).toBe(2);
      expect(preCard.latestResponseText).toBe('');

      turn2.appendChild(
        new FakeHtmlElement('response-card', {
          text: 'VERDICT: PASS\nFINDINGS: NONE',
        }),
      );

      const postCard = await readGeminiLiveTickSnapshot(page);
      const latestSnap = await readLatestResponseSnapshot(page);
      expect(postCard.responseCount).toBe(2);
      expect(latestSnap.count).toBe(2);
      expect(postCard.latestResponseText).toBe('VERDICT: PASS\nFINDINGS: NONE');
      expect(latestSnap.latestText).toBe('VERDICT: PASS\nFINDINGS: NONE');

      const provider = new GeminiWebProvider();
      const res = await provider.awaitReply(
        page,
        {
          conversationUrl: 'https://gemini.google.com/app/conv_turn2_card',
          baselineCount: 1,
          baselineText: 'Turn 1 markdown reply',
          isNewSession: false,
        },
        { autoConfirmToolDialog: true, timeoutMs: 5_000, mode: 'task' },
      );
      expect(res.reply).toBe('VERDICT: PASS\nFINDINGS: NONE');
    });
  });

  it('guards against inline MCP permission prompt cards, clicks only top-priority button with 1.2s settle, and caps persistent confirm clicks', async () => {
    const zhCard =
      'Web Mcp Coder Coding 要允许 Gemini 使用“board get active”吗？\n选择允许 Gemini 在此应用上执行操作，无需再询问。查看权限\n 不允许  允许一次  始终允许';
    expect(isToolPermissionPromptText(zhCard)).toBe(true);
    expect(
      isToolPermissionPromptText(
        'Allow Gemini to use "board_read"? Don\'t allow Allow once Always allow',
      ),
    ).toBe(true);
    expect(isToolPermissionPromptText('VERDICT: PASS\nFINDINGS: NONE')).toBe(false);

    const allowOnceBtn = new FakeHtmlElement('button', { text: '允许一次' });
    const alwaysAllowBtn = new FakeHtmlElement('button', { text: '始终允许' });
    const promptCard = new FakeHtmlElement('div', {
      text: zhCard,
      children: [allowOnceBtn, alwaysAllowBtn],
    });
    const modelResp = new FakeHtmlElement('model-response', { children: [promptCard] });
    const chatWindow = new FakeHtmlElement('chat-window', { children: [modelResp] });

    const waitIntervals: number[] = [];
    await withFakeDom(
      [chatWindow],
      async ({ page }) => {
        const provider = new GeminiWebProvider();
        const result = await provider.awaitReply(
          page,
          {
            conversationUrl: 'https://gemini.google.com/app/conv_perm_card',
            baselineCount: 0,
            baselineText: '',
            isNewSession: true,
          },
          { autoConfirmToolDialog: true, timeoutMs: 10_000, mode: 'task' },
        );
        expect(alwaysAllowBtn.clickCount).toBe(1);
        expect(allowOnceBtn.clickCount).toBe(0);
        expect(waitIntervals).toContain(1_200);
        expect(result.reply).toBe('VERDICT: PASS');
      },
      {
        onWaitForTimeout: (ms) => {
          waitIntervals.push(ms);
          if (ms === 1_200) {
            const answerNode = new FakeHtmlElement('message-content', {
              children: [
                new FakeHtmlElement('div', { classes: ['markdown'], text: 'VERDICT: PASS' }),
              ],
            });
            answerNode.parentElement = modelResp;
            modelResp.childNodes.splice(0, modelResp.childNodes.length, answerNode);
          }
        },
      },
    );

    // Persistent dialog button must be capped at MAX_CONFIRM_CLICKS_PER_BUTTON (2)
    const persistentBtn = new FakeHtmlElement('button', { text: 'Continue' });
    const dialog = new FakeHtmlElement('div', {
      attrs: { role: 'dialog' },
      children: [persistentBtn],
    });
    const doneResp = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('message-content', {
          children: [new FakeHtmlElement('div', { classes: ['markdown'], text: 'FINAL_OK' })],
        }),
      ],
    });
    await withFakeDom([dialog, doneResp], async ({ page }) => {
      const provider = new GeminiWebProvider();
      const reply = await provider.awaitReply(
        page,
        {
          conversationUrl: 'https://gemini.google.com/app/conv_confirm_cap',
          baselineCount: 0,
          baselineText: '',
          isNewSession: true,
        },
        { autoConfirmToolDialog: true, timeoutMs: 5_000, mode: 'task' },
      );
      expect(persistentBtn.clickCount).toBe(MAX_CONFIRM_CLICKS_PER_BUTTON);
      expect(persistentBtn.getAttribute(CONFIRM_CLICK_COUNT_ATTR)).toBe('2');
      expect(await hasPendingToolConfirmDialog(page)).toBe(false);
      expect(await clickPendingToolConfirmButtons(page)).toBe(0);
      expect(reply.autoConfirmedCount).toBe(2);
      expect(reply.reply).toBe('FINAL_OK');
    });
  });

  it('inspectConversation ignores 100% determinate mat-progress-bar & hidden stop-icon and recognizes inline MCP permission cards', async () => {
    const hiddenStopWrapper = new FakeHtmlElement('div', {
      style: { display: 'flex', visibility: 'visible', opacity: '0' },
      children: [
        new FakeSvgElement('svg', { classes: ['stop-icon'], rect: { width: 18, height: 18 } }),
      ],
    });
    const userQ1 = new FakeHtmlElement('user-query', { text: 'Run task 1' });
    const turn1 = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('spark-thinking-steps', {
          children: [new FakeHtmlElement('mat-progress-spinner')],
        }),
        new FakeHtmlElement('message-content', {
          children: [new FakeHtmlElement('div', { classes: ['markdown'], text: 'Turn 1 reply' })],
        }),
      ],
    });
    const completedBar = new FakeHtmlElement('mat-progress-bar', {
      attrs: { mode: 'determinate', value: '100', 'aria-valuenow': '100', 'aria-valuemax': '100' },
    });
    const userQ2 = new FakeHtmlElement('user-query', { text: 'Run task 2' });
    const turn2 = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('thinking-overlay', {
          text: 'Running checks\nAll gates green\nComplete',
        }),
        new FakeHtmlElement('spark-thinking-steps', { children: [completedBar] }),
        new FakeHtmlElement('message-content', {
          children: [
            new FakeHtmlElement('div', {
              classes: ['markdown'],
              text: 'STATUS: PASS\nCHANGED_FILES: NONE',
            }),
          ],
        }),
      ],
    });

    await withFakeDom([hiddenStopWrapper, userQ1, turn1, userQ2, turn2], async ({ page }) => {
      const provider = new GeminiWebProvider();
      const completedSnap = await provider.inspectConversation(page);
      expect(completedSnap.isGenerating).toBe(false);
      expect(completedSnap.hasPendingConfirm).toBe(false);
      expect(completedSnap.progressText).toBe('All gates green · Complete');
      expect(completedSnap.latestReply).toBe('STATUS: PASS\nCHANGED_FILES: NONE');
    });

    // Inline MCP permission card: read-only inspect marks hasPendingConfirm=true without polluting latestReply,
    // and autoConfirm=true clicks top button once with 1.2s RPC settle window
    const zhCard =
      'Web Mcp Coder Coding 要允许 Gemini 使用“board get active”吗？\n选择允许 Gemini 在此应用上执行操作，无需再询问。查看权限\n 不允许  允许一次  始终允许';
    const allowOnceBtn = new FakeHtmlElement('button', { text: '允许一次' });
    const alwaysAllowBtn = new FakeHtmlElement('button', { text: '始终允许' });
    const permResp = new FakeHtmlElement('model-response', {
      children: [
        new FakeHtmlElement('div', {
          text: zhCard,
          children: [allowOnceBtn, alwaysAllowBtn],
        }),
      ],
    });
    // Even without chat-window wrapper, isToolPermissionPromptText protects hasPendingConfirm
    await withFakeDom([userQ1, turn1, userQ2, permResp], async ({ page }) => {
      const provider = new GeminiWebProvider();
      const roSnap = await provider.inspectConversation(page, { autoConfirm: false });
      expect(roSnap.isGenerating).toBe(false);
      expect(roSnap.hasPendingConfirm).toBe(true);
      expect(roSnap.latestReply).toBe('Turn 1 reply');
      expect(alwaysAllowBtn.clickCount).toBe(0);
    });

    const chatWindow = new FakeHtmlElement('chat-window', {
      children: [userQ1, turn1, userQ2, permResp],
    });
    const waitMsList: number[] = [];
    await withFakeDom(
      [chatWindow],
      async ({ page }) => {
        const provider = new GeminiWebProvider();
        const confirmedSnap = await provider.inspectConversation(page, { autoConfirm: true });
        expect(alwaysAllowBtn.clickCount).toBe(1);
        expect(allowOnceBtn.clickCount).toBe(0);
        expect(waitMsList).toContain(1_200);
        expect(confirmedSnap.autoConfirmedCount).toBe(1);
        expect(confirmedSnap.hasPendingConfirm).toBe(false);
        expect(confirmedSnap.latestReply).toBe('VERDICT: PASS');
      },
      {
        onWaitForTimeout: (ms) => {
          waitMsList.push(ms);
          if (ms === 1_200) {
            const resolvedContent = new FakeHtmlElement('message-content', {
              children: [
                new FakeHtmlElement('div', { classes: ['markdown'], text: 'VERDICT: PASS' }),
              ],
            });
            resolvedContent.parentElement = permResp;
            permResp.childNodes.splice(0, permResp.childNodes.length, resolvedContent);
          }
        },
      },
    );
  });
});
