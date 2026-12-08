import { WmcError } from '@wmc/shared';
import type { Locator, Page } from 'playwright-core';
import {
  DEFAULT_SEND_BUTTON_WAIT_MS,
  DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS,
  DEFAULT_SUBMIT_MAX_ATTEMPTS,
} from '../../constants.js';
import {
  GEMINI_HOST_SUBSTRING,
  GEMINI_LOGIN_INDICATOR_SELECTORS,
  GEMINI_LOGIN_URL_PREFIXES,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_RESPONSE_BLOCK_SELECTORS,
  GEMINI_SEND_BUTTON_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
  GEMINI_TOOL_CONFIRM_BUTTON_SELECTORS,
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
      parsed.hostname.includes(GEMINI_HOST_SUBSTRING) && /^\/app\/[^/]+/u.test(parsed.pathname)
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

export async function clickPendingToolConfirmButtons(page: Page): Promise<number> {
  let clickedCount = 0;

  for (const selector of GEMINI_TOOL_CONFIRM_BUTTON_SELECTORS) {
    const buttons = page.locator(selector);
    const total = await buttons.count().catch(() => 0);

    for (let index = 0; index < total; index += 1) {
      const button = buttons.nth(index);
      const visible = await button.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }
      const enabled = await button.isEnabled().catch(() => false);
      if (!enabled) {
        continue;
      }

      const clicked = await button
        .click({ timeout: 2_000 })
        .then(() => true)
        .catch(() => false);
      if (clicked) {
        clickedCount += 1;
        await page.waitForTimeout(250);
      }
    }
  }

  return clickedCount;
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
