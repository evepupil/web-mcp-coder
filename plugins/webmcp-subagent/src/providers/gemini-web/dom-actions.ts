import { WmcError } from '@wmc/shared';
import type { Locator, Page } from 'playwright-core';
import {
  DEFAULT_SEND_BUTTON_WAIT_MS,
  DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS,
  DEFAULT_SUBMIT_MAX_ATTEMPTS,
} from '../../constants.js';
import {
  GEMINI_CONFIRM_EXCLUDED_CLOSEST,
  GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
  GEMINI_HOST_SUBSTRING,
  GEMINI_INLINE_CONFIRM_EXACT_LABELS,
  GEMINI_LOGIN_INDICATOR_SELECTORS,
  GEMINI_LOGIN_URL_PREFIXES,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_RESPONSE_BLOCK_SELECTORS,
  GEMINI_SEND_BUTTON_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
  GEMINI_USER_QUERY_SELECTORS,
} from './selectors.js';

export interface ResponseSnapshot {
  readonly count: number;
  readonly latestText: string;
}

export type EditorWaitStatus = 'ready' | 'login_required' | 'timeout';

export function isLoginRedirectUrl(url: string): boolean {
  return GEMINI_LOGIN_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
}

export function normalizeConversationUrl(url: string): string | null {
  if (!url.includes(GEMINI_HOST_SUBSTRING) || isLoginRedirectUrl(url)) {
    return null;
  }
  return url;
}

export function isSpecificConversationUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.includes(GEMINI_HOST_SUBSTRING) &&
      /^(?:\/u\/\d+)?\/app\/[^/]+/u.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export async function countUserQueries(page: Page): Promise<number> {
  for (const selector of GEMINI_USER_QUERY_SELECTORS) {
    const count = await page
      .locator(selector)
      .count()
      .catch(() => 0);
    if (count > 0) {
      return count;
    }
  }
  return 0;
}

/**
 * 复用既有对话 URL 时等待历史消息节点渲染完成，防止 baseline 误读为 0 导致把旧回复当成新回复返回。
 */
export async function waitForExistingConversationHistory(
  page: Page,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const queryCount = await countUserQueries(page);
    if (queryCount > 0) {
      return true;
    }
    const snapshot = await readLatestResponseSnapshot(page);
    if (snapshot.count > 0) {
      return true;
    }
    await page.waitForTimeout(250);
  }

  return false;
}

/**
 * 刷新具体对话页后短暂等待动态组件（如异步拉取的权限确认卡片或最新回复块）水合稳定，
 * 防止刚出现首条历史节点就提前扫描导致漏掉待确认按钮或最新回复。
 */
export async function waitForConversationHydrationSettle(
  page: Page,
  timeoutMs = 2_500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastSignature = '';
  let stableRounds = 0;

  while (Date.now() < deadline) {
    const [queryCount, snapshot, hasConfirm] = await Promise.all([
      countUserQueries(page),
      readLatestResponseSnapshot(page),
      hasPendingToolConfirmDialog(page),
    ]);
    const signature = `${queryCount}:${snapshot.count}:${snapshot.latestText.length}:${hasConfirm ? '1' : '0'}`;
    if (hasConfirm) {
      return;
    }
    if (signature === lastSignature) {
      stableRounds += 1;
      if (stableRounds >= 2) {
        return;
      }
    } else {
      lastSignature = signature;
      stableRounds = 0;
    }
    await page.waitForTimeout(350);
  }
}

export async function findFirstVisibleLocator(
  page: Page,
  selectors: readonly string[],
): Promise<Locator | null> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    const visible = await locator.isVisible().catch(() => false);
    if (visible) {
      return locator;
    }
  }
  return null;
}

export async function isAnySelectorVisible(
  page: Page,
  selectors: readonly string[],
): Promise<boolean> {
  const matched = await findFirstVisibleLocator(page, selectors);
  return matched !== null;
}

export async function waitForEditorOrLogin(
  page: Page,
  timeoutMs: number,
): Promise<EditorWaitStatus> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (isLoginRedirectUrl(page.url())) {
      return 'login_required';
    }

    const editor = await findFirstVisibleLocator(page, GEMINI_PROMPT_INPUT_SELECTORS);
    if (editor !== null) {
      return 'ready';
    }

    if (await isAnySelectorVisible(page, GEMINI_LOGIN_INDICATOR_SELECTORS)) {
      return 'login_required';
    }

    await page.waitForTimeout(300);
  }

  return isLoginRedirectUrl(page.url()) ? 'login_required' : 'timeout';
}

export async function readLatestResponseSnapshot(page: Page): Promise<ResponseSnapshot> {
  for (const selector of GEMINI_RESPONSE_BLOCK_SELECTORS) {
    const list = page.locator(selector);
    const count = await list.count().catch(() => 0);
    if (count > 0) {
      const latest = list.nth(count - 1);
      const rawText =
        (await latest.innerText().catch(() => null)) ??
        (await latest.textContent().catch(() => null)) ??
        '';
      return {
        count,
        latestText: rawText.trim(),
      };
    }
  }

  return { count: 0, latestText: '' };
}

/**
 * 在页面上下文内单次扫描所有待确认的弹窗与内联权限/计划按钮（< 1ms），避免多条选择器串行 CDP 往返拖慢轮询。
 */
async function scanConfirmButtons(page: Page, clickMatches: boolean): Promise<number> {
  return await page
    .evaluate(
      ({ dialogSubstrings, inlineExactLabels, excludedSelector, shouldClick }) => {
        const isInteractable = (button: Element): button is HTMLElement => {
          if (!(button instanceof HTMLElement)) {
            return false;
          }
          if (button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true') {
            return false;
          }
          const rect = button.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            return false;
          }
          const style = window.getComputedStyle(button);
          if (style.visibility === 'hidden' || style.display === 'none') {
            return false;
          }
          return button.closest(excludedSelector) === null;
        };

        const exactSet = new Set(inlineExactLabels);
        const matched = new Set<HTMLElement>();

        const dialogButtons = document.querySelectorAll(
          '[role="dialog"] button, [role="alertdialog"] button, mat-dialog-container button',
        );
        for (const button of dialogButtons) {
          if (!isInteractable(button)) {
            continue;
          }
          const normalized = (button.innerText || '').trim().toLowerCase();
          if (normalized.length === 0 || normalized.length > 48) {
            continue;
          }
          if (dialogSubstrings.some((token) => normalized.includes(token))) {
            matched.add(button);
          }
        }

        const inlineButtons = document.querySelectorAll('chat-window button');
        for (const button of inlineButtons) {
          if (!isInteractable(button)) {
            continue;
          }
          const normalized = (button.innerText || '').trim().toLowerCase();
          if (exactSet.has(normalized)) {
            matched.add(button);
          }
        }

        if (shouldClick) {
          for (const button of matched) {
            button.click();
          }
        }
        return matched.size;
      },
      {
        dialogSubstrings: GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
        inlineExactLabels: GEMINI_INLINE_CONFIRM_EXACT_LABELS,
        excludedSelector: GEMINI_CONFIRM_EXCLUDED_CLOSEST,
        shouldClick: clickMatches,
      },
    )
    .catch(() => 0);
}

export async function hasPendingToolConfirmDialog(page: Page): Promise<boolean> {
  return (await scanConfirmButtons(page, false)) > 0;
}

export async function clickPendingToolConfirmButtons(page: Page): Promise<number> {
  const clicked = await scanConfirmButtons(page, true);
  if (clicked > 0) {
    await page.waitForTimeout(250);
  }
  return clicked;
}

/**
 * 提交新任务后短暂等待 Gemini URL 从 /app 落定为具体对话链接 /app/<id>，便于异步模式立即返回可跳转链接。
 */
export async function waitForConversationUrl(
  page: Page,
  timeoutMs: number,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const current = page.url();
    if (isSpecificConversationUrl(current)) {
      return current;
    }
    await page.waitForTimeout(250);
  }

  return normalizeConversationUrl(page.url());
}

async function waitForEnabledSendButton(page: Page, timeoutMs: number): Promise<Locator | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    for (const selector of GEMINI_SEND_BUTTON_SELECTORS) {
      const button = page.locator(selector).first();
      const visible = await button.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      const enabled = await button.isEnabled().catch(() => false);
      if (!enabled) {
        continue;
      }
      const ariaDisabled = await button.getAttribute('aria-disabled').catch(() => null);
      if (ariaDisabled === 'true') {
        continue;
      }
      return button;
    }
    await page.waitForTimeout(150);
  }

  return null;
}

async function waitForSubmissionConfirmed(
  page: Page,
  editor: Locator,
  baselineQueryCount: number,
  baselineResponseCount: number,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if ((await countUserQueries(page)) > baselineQueryCount) {
      return true;
    }
    if (await isAnySelectorVisible(page, GEMINI_STOP_GENERATING_SELECTORS)) {
      return true;
    }
    const snapshot = await readLatestResponseSnapshot(page);
    if (snapshot.count > baselineResponseCount) {
      return true;
    }
    const remainingText = (await editor.innerText().catch(() => '')).trim();
    if (remainingText.length === 0) {
      return true;
    }
    await page.waitForTimeout(200);
  }

  return false;
}

export async function fillPromptAndSubmit(
  page: Page,
  editor: Locator,
  prompt: string,
  baselineResponseCount = 0,
): Promise<void> {
  const baselineQueryCount = await countUserQueries(page);
  await editor.click({ timeout: 5_000 });

  const filledDirectly = await editor
    .fill(prompt, { timeout: 5_000 })
    .then(() => true)
    .catch(() => false);

  const populatedText = filledDirectly ? (await editor.innerText().catch(() => '')).trim() : '';
  if (!filledDirectly || populatedText.length === 0) {
    await page.keyboard.press('ControlOrMeta+A').catch(() => undefined);
    await page.keyboard.press('Backspace').catch(() => undefined);
    await page.keyboard.insertText(prompt);
  }

  // 等待发送按钮真正就绪后再点击，每次尝试后必须校验提交生效，既避免点击被吞也避免重复提交
  for (let attempt = 1; attempt <= DEFAULT_SUBMIT_MAX_ATTEMPTS; attempt += 1) {
    const sendButton = await waitForEnabledSendButton(page, DEFAULT_SEND_BUTTON_WAIT_MS);
    if (sendButton !== null) {
      await sendButton.click({ timeout: 5_000 }).catch(() => undefined);
    } else {
      await editor.click({ timeout: 2_000 }).catch(() => undefined);
      await page.keyboard.press('Enter').catch(() => undefined);
    }

    const confirmed = await waitForSubmissionConfirmed(
      page,
      editor,
      baselineQueryCount,
      baselineResponseCount,
      DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS,
    );
    if (confirmed) {
      return;
    }
  }

  throw new WmcError(
    'SUBAGENT_ERROR',
    '未能确认 Gemini 网页版提示词提交生效，请切换至有头窗口检查输入框与发送按钮状态。',
  );
}
