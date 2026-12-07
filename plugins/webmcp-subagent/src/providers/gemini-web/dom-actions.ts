import type { Locator, Page } from 'playwright-core';
import {
  GEMINI_HOST_SUBSTRING,
  GEMINI_LOGIN_INDICATOR_SELECTORS,
  GEMINI_LOGIN_URL_PREFIXES,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_RESPONSE_BLOCK_SELECTORS,
  GEMINI_SEND_BUTTON_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
  GEMINI_TOOL_CONFIRM_BUTTON_SELECTORS,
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

export async function fillPromptAndSubmit(
  page: Page,
  editor: Locator,
  prompt: string,
): Promise<void> {
  await editor.click({ timeout: 5_000 });

  const filledDirectly = await editor
    .fill(prompt, { timeout: 5_000 })
    .then(() => true)
    .catch(() => false);

  if (!filledDirectly) {
    await page.keyboard.press('ControlOrMeta+A').catch(() => undefined);
    await page.keyboard.press('Backspace').catch(() => undefined);
    await page.keyboard.insertText(prompt);
  }

  // 等待前端框架响应输入变化并启用发送按钮
  await page.waitForTimeout(250);

  for (const selector of GEMINI_SEND_BUTTON_SELECTORS) {
    const button = page.locator(selector).first();
    const visible = await button.isVisible().catch(() => false);
    const enabled = visible && (await button.isEnabled().catch(() => false));
    if (enabled) {
      const clicked = await button
        .click({ timeout: 5_000 })
        .then(() => true)
        .catch(() => false);
      if (clicked) {
        return;
      }
    }
  }

  // 兜底快捷键发送
  await page.keyboard.press('ControlOrMeta+Enter').catch(() => undefined);
  await page.waitForTimeout(200);
  const stopVisible = await isAnySelectorVisible(page, GEMINI_STOP_GENERATING_SELECTORS);
  if (!stopVisible) {
    await page.keyboard.press('Enter').catch(() => undefined);
  }
}
