import type { SubagentExecutionMode, SubagentModelPreference } from '@wmc/shared';
import type { Page } from 'playwright-core';
import {
  GEMINI_EXECUTION_MODE_SELECTORS,
  GEMINI_MODEL_MENU_BUTTON_SELECTORS,
  GEMINI_MODEL_OPTION_LABELS,
  GEMINI_PROGRESS_STEP_SELECTORS,
} from './selectors.js';

const MAX_PROGRESS_TEXT_LENGTH = 180;
const EXECUTION_MODE_WAIT_MS = 5_000;

/**
 * 在新对话页等待「对话 / 任务」分段按钮挂载后切换到目标执行模式。
 * 既有会话已锁定所属模式，仅对新建对话页生效。
 */
export async function selectExecutionMode(
  page: Page,
  mode: SubagentExecutionMode,
): Promise<boolean> {
  const selectors = GEMINI_EXECUTION_MODE_SELECTORS[mode];
  const deadline = Date.now() + EXECUTION_MODE_WAIT_MS;

  while (Date.now() < deadline) {
    for (const selector of selectors) {
      const button = page.locator(selector).first();
      const visible = await button.isVisible().catch(() => false);
      if (!visible) {
        continue;
      }

      const clicked = await button
        .click({ timeout: 3_000 })
        .then(() => true)
        .catch(() => false);
      if (clicked) {
        await page.waitForTimeout(500);
        return true;
      }
    }
    await page.waitForTimeout(200);
  }
  return false;
}

/**
 * 当调用方显式指定模型偏好（非 default）时，尝试在模式菜单中切换到目标模型；
 * 若当前模式（如任务模式）锁定默认模型，则优雅关闭菜单并沿用页面默认模型。
 */
export async function selectModelPreference(
  page: Page,
  model: SubagentModelPreference,
): Promise<boolean> {
  if (model === 'default') {
    return false;
  }

  let menuButton: ReturnType<Page['locator']> | null = null;
  for (const selector of GEMINI_MODEL_MENU_BUTTON_SELECTORS) {
    const candidate = page.locator(selector).first();
    if (await candidate.isVisible().catch(() => false)) {
      menuButton = candidate;
      break;
    }
  }
  if (menuButton === null) {
    return false;
  }

  const targetLabels = GEMINI_MODEL_OPTION_LABELS[model];
  const currentText = (await menuButton.innerText().catch(() => '')).trim();
  if (
    targetLabels.some((label) =>
      currentText.toLowerCase().includes(label.replace(/^4\s+/u, '').toLowerCase()),
    )
  ) {
    return true;
  }

  const opened = await menuButton
    .click({ timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) {
    return false;
  }
  await page.waitForTimeout(450);

  for (const label of targetLabels) {
    const option = page.locator(`.cdk-overlay-container >> text=${label}`).first();
    const visible = await option.isVisible().catch(() => false);
    if (!visible) {
      continue;
    }
    const clicked = await option
      .click({ timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (clicked) {
      await page.waitForTimeout(400);
      return true;
    }
  }

  await page.keyboard.press('Escape').catch(() => undefined);
  await page.waitForTimeout(200);
  return false;
}

/**
 * 读取任务模式或深度思考过程中最新一步的简明进度文本，供 subagent_poll 实时回传。
 */
export async function readLiveProgressText(page: Page): Promise<string | null> {
  for (const selector of GEMINI_PROGRESS_STEP_SELECTORS) {
    const list = page.locator(selector);
    const count = await list.count().catch(() => 0);
    if (count === 0) {
      continue;
    }
    const latest = list.nth(count - 1);
    const raw = (await latest.innerText().catch(() => '')) ?? '';
    const lines = raw
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      continue;
    }
    const summary = lines.slice(-2).join(' · ');
    if (summary.length <= MAX_PROGRESS_TEXT_LENGTH) {
      return summary;
    }
    return `${summary.slice(0, MAX_PROGRESS_TEXT_LENGTH - 1)}…`;
  }
  return null;
}
