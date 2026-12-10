import { WmcError } from '@wmc/shared';
import type { Locator, Page } from 'playwright-core';
import {
  DEFAULT_SEND_BUTTON_WAIT_MS,
  DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS,
  DEFAULT_SUBMIT_MAX_ATTEMPTS,
} from '../../constants.js';
import { dismissOverlayBackdrop } from './mode-controls.js';
import {
  GEMINI_ACTIVE_BUSY_SELECTORS,
  GEMINI_CONFIRM_EXCLUDED_CLOSEST,
  GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
  GEMINI_HOST_SUBSTRING,
  GEMINI_INLINE_CONFIRM_EXACT_LABELS,
  GEMINI_LOGIN_INDICATOR_SELECTORS,
  GEMINI_LOGIN_URL_PREFIXES,
  GEMINI_MODEL_RESPONSE_CONTAINER_SELECTORS,
  GEMINI_OVERLAY_BACKDROP_SELECTOR,
  GEMINI_PROGRESS_STEP_SELECTORS,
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

export interface GeminiLiveTickSnapshot {
  readonly isStopVisible: boolean;
  readonly isBusyVisible: boolean;
  readonly hasPendingConfirm: boolean;
  readonly progressText: string | null;
  readonly queryCount: number;
  readonly responseCount: number;
  readonly latestResponseText: string;
}

export const CONFIRM_CLICK_COUNT_ATTR = 'data-wmc-confirmed-count';
export const MAX_CONFIRM_CLICKS_PER_BUTTON = 2;

const MAX_TICK_PROGRESS_LENGTH = 180;

/**
 * 显式等待 CDK 遮罩层消失，超时后自动派发 Escape 并尝试兜底点击清理，彻底解决并行开页拦截编辑器点击问题。
 */
export async function waitForOverlayHidden(page: Page, timeoutMs = 300): Promise<void> {
  const backdrop = page.locator(GEMINI_OVERLAY_BACKDROP_SELECTOR).first();
  if (!(await backdrop.isVisible().catch(() => false))) {
    return;
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(50);
    if (!(await backdrop.isVisible().catch(() => false))) {
      return;
    }
  }

  await page.keyboard.press('Escape').catch(() => undefined);
  await page.waitForTimeout(60);
  if (await backdrop.isVisible().catch(() => false)) {
    await backdrop
      .click({ position: { x: 4, y: 4 }, force: true, timeout: 250 })
      .catch(() => undefined);
    await page.waitForTimeout(80);
  }
}

/**
 * 在浏览器上下文内单次原子求值采集全部实时状态（<1ms）：兼容 SVG/祖先链可见性、忽略 100% determinate 进度条并以顶层 model-response 权威计数。
 */
export async function readGeminiLiveTickSnapshot(page: Page): Promise<GeminiLiveTickSnapshot> {
  return await page.evaluate(
    ({
      stopSelectors,
      busySelectors,
      progressSelectors,
      querySelectors,
      responseContainerSelectors,
      responseSelectors,
      dialogSubstrings,
      inlineExactLabels,
      excludedSelector,
      confirmCountAttr,
      maxClicksPerButton,
      maxProgressLen,
    }) => {
      const isElVisible = (el: Element): boolean => {
        if (
          !(typeof HTMLElement !== 'undefined' && el instanceof HTMLElement) &&
          !(typeof SVGElement !== 'undefined' && el instanceof SVGElement)
        ) {
          return false;
        }
        const { width, height } = el.getBoundingClientRect();
        if (width <= 0 || height <= 0) return false;
        for (let cur: Element | null = el; cur !== null; cur = cur.parentElement) {
          if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
            return false;
          }
          const { display, visibility, opacity } = window.getComputedStyle(cur);
          if (display === 'none' || visibility === 'hidden' || visibility === 'collapse') {
            return false;
          }
          if ((opacity ?? '').trim().length > 0 && Number(opacity) === 0) return false;
        }
        return true;
      };

      const isCompletedDeterminateProgressBar = (el: Element): boolean => {
        if (el.tagName.toLowerCase() !== 'mat-progress-bar') return false;
        if (
          el.classList.contains('mdc-linear-progress--closed') ||
          el.querySelector('.mdc-linear-progress--closed') !== null
        ) {
          return true;
        }
        const mode = (el.getAttribute('mode') || '').trim().toLowerCase();
        if (
          mode === 'indeterminate' ||
          el.classList.contains('mat-progress-bar-indeterminate') ||
          el.classList.contains('mdc-linear-progress--indeterminate') ||
          el.querySelector('.mdc-linear-progress--indeterminate') !== null
        ) {
          return false;
        }
        const node =
          el.hasAttribute('aria-valuenow') || el.hasAttribute('value')
            ? el
            : (el.querySelector('[role="progressbar"][aria-valuenow], [aria-valuenow]') ?? el);
        const now = node.getAttribute('aria-valuenow');
        const max = node.getAttribute('aria-valuemax');
        if (now !== null && now.trim().length > 0) {
          const maxVal = max !== null && max.trim().length > 0 ? Number(max) : 100;
          if (Number.isFinite(maxVal) && maxVal > 0 && Number(now) >= maxVal) return true;
        }
        const val = el.getAttribute('value');
        return val !== null && val.trim().length > 0 && Number(val) >= 100;
      };

      const anyStopSelectorVisible = (selectors: readonly string[]): boolean => {
        for (const selector of selectors) {
          for (const el of document.querySelectorAll(selector)) {
            const btn = el.closest('button');
            if (
              btn &&
              (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true')
            ) {
              continue;
            }
            if (isElVisible(el)) return true;
          }
        }
        return false;
      };

      const collectTopLevelModelResponses = (): Element[] => {
        for (const sel of responseContainerSelectors) {
          const raw = Array.from(document.querySelectorAll(sel));
          if (raw.length === 0) continue;
          const set = new Set(raw);
          return raw.filter((n) => {
            for (let p = n.parentElement; p !== null; p = p.parentElement) {
              if (set.has(p)) return false;
            }
            return true;
          });
        }
        return [];
      };

      const readElementText = (node: Element): string =>
        (typeof HTMLElement !== 'undefined' && node instanceof HTMLElement
          ? node.innerText || node.textContent || ''
          : node.textContent || ''
        ).trim();

      const ignoredSel = 'spark-thinking-steps, thinking-overlay, message-actions, script, style';
      const ignoredTags = new Set(ignoredSel.split(', '));

      const extractSingleModelResponseText = (container: Element): string => {
        for (const selector of responseSelectors) {
          const scoped = selector.replace(/^model-response\s+/u, '').trim();
          if (scoped.length === 0 || scoped === '[data-message-author-role="model"]') continue;
          const matches = container.querySelectorAll(scoped);
          const lastMatch = matches[matches.length - 1];
          if (lastMatch !== undefined) {
            const text = readElementText(lastMatch);
            if (text.length > 0) return text;
          }
        }
        const chunks: string[] = [];
        const walk = (node: Element): void => {
          for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === 3) {
              const txt = (child.textContent || '').trim();
              if (txt.length > 0) chunks.push(txt);
            } else if (child.nodeType === 1) {
              const el = child as Element;
              if (ignoredTags.has(el.tagName.toLowerCase()) || !isElVisible(el)) continue;
              if (el.querySelector(ignoredSel) !== null) walk(el);
              else {
                const txt = readElementText(el);
                if (txt.length > 0) chunks.push(txt);
              }
            }
          }
        };
        walk(container);
        return chunks.join('\n').trim();
      };

      const topLevelResponses = collectTopLevelModelResponses();
      const latestModelResponse = topLevelResponses[topLevelResponses.length - 1];

      const isBusyInActiveScope = (selectors: readonly string[]): boolean => {
        if (
          latestModelResponse?.getAttribute('aria-busy') === 'true' &&
          isElVisible(latestModelResponse)
        ) {
          return true;
        }
        const root: ParentNode = latestModelResponse ?? document;
        for (const rawSel of selectors) {
          const scoped =
            latestModelResponse !== undefined
              ? rawSel.replace(/^model-response\s+/u, '').trim()
              : rawSel;
          if (scoped.length === 0) continue;
          for (const el of root.querySelectorAll(scoped)) {
            if (isElVisible(el) && !isCompletedDeterminateProgressBar(el)) return true;
          }
        }
        return false;
      };

      let progressText: string | null = null;
      const progressRoot: ParentNode = latestModelResponse ?? document;
      for (const selector of progressSelectors) {
        const list = progressRoot.querySelectorAll(selector);
        const latest = list[list.length - 1];
        if (
          latest !== undefined &&
          typeof HTMLElement !== 'undefined' &&
          latest instanceof HTMLElement
        ) {
          const lines = (latest.innerText || latest.textContent || '')
            .split(/\r?\n/u)
            .map((l) => l.trim())
            .filter((l) => l.length > 0);
          if (lines.length > 0) {
            const summary = lines.slice(-2).join(' · ');
            progressText =
              summary.length <= maxProgressLen
                ? summary
                : `${summary.slice(0, maxProgressLen - 1)}…`;
            break;
          }
        }
      }

      let queryCount = 0;
      for (const selector of querySelectors) {
        const cnt = document.querySelectorAll(selector).length;
        if (cnt > 0) {
          queryCount = cnt;
          break;
        }
      }

      let responseCount = 0;
      let latestResponseText = '';
      if (topLevelResponses.length > 0 && latestModelResponse !== undefined) {
        responseCount = topLevelResponses.length;
        latestResponseText = extractSingleModelResponseText(latestModelResponse);
      } else {
        for (const selector of responseSelectors) {
          const list = document.querySelectorAll(selector);
          if (list.length > 0) {
            responseCount = list.length;
            const latest = list[list.length - 1];
            if (latest !== undefined) {
              latestResponseText = readElementText(latest);
            }
            break;
          }
        }
      }

      const exactSet = new Set(inlineExactLabels.map((label) => label.toLowerCase()));
      const loweredSubs = dialogSubstrings.map((token) => token.toLowerCase());
      const matchesConfirm = (btn: Element, isInline: boolean): boolean => {
        if (typeof HTMLElement === 'undefined' || !(btn instanceof HTMLElement)) return false;
        if (btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') {
          return false;
        }
        const clicks = Number.parseInt(btn.getAttribute(confirmCountAttr) || '0', 10);
        if (Number.isFinite(clicks) && clicks >= maxClicksPerButton) return false;
        if (!isElVisible(btn) || btn.closest(excludedSelector) !== null) return false;
        const norm = (btn.innerText || btn.textContent || '').trim().toLowerCase();
        return isInline
          ? exactSet.has(norm)
          : norm.length > 0 && norm.length <= 48 && loweredSubs.some((t) => norm.includes(t));
      };
      const hasPendingConfirm =
        Array.from(
          document.querySelectorAll(
            '[role="dialog"] button, [role="alertdialog"] button, mat-dialog-container button',
          ),
        ).some((btn) => matchesConfirm(btn, false)) ||
        Array.from(document.querySelectorAll('chat-window button')).some((btn) =>
          matchesConfirm(btn, true),
        );

      return {
        isStopVisible: anyStopSelectorVisible(stopSelectors),
        isBusyVisible: isBusyInActiveScope(busySelectors),
        hasPendingConfirm,
        progressText,
        queryCount,
        responseCount,
        latestResponseText,
      };
    },
    {
      stopSelectors: GEMINI_STOP_GENERATING_SELECTORS,
      busySelectors: GEMINI_ACTIVE_BUSY_SELECTORS,
      progressSelectors: GEMINI_PROGRESS_STEP_SELECTORS,
      querySelectors: GEMINI_USER_QUERY_SELECTORS,
      responseContainerSelectors: GEMINI_MODEL_RESPONSE_CONTAINER_SELECTORS,
      responseSelectors: GEMINI_RESPONSE_BLOCK_SELECTORS,
      dialogSubstrings: GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
      inlineExactLabels: GEMINI_INLINE_CONFIRM_EXACT_LABELS,
      excludedSelector: GEMINI_CONFIRM_EXCLUDED_CLOSEST,
      confirmCountAttr: CONFIRM_CLICK_COUNT_ATTR,
      maxClicksPerButton: MAX_CONFIRM_CLICKS_PER_BUTTON,
      maxProgressLen: MAX_TICK_PROGRESS_LENGTH,
    },
  );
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
    await page.waitForTimeout(100);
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
    await page.waitForTimeout(150);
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

    await page.waitForTimeout(150);
  }

  return isLoginRedirectUrl(page.url()) ? 'login_required' : 'timeout';
}

export async function readLatestResponseSnapshot(page: Page): Promise<ResponseSnapshot> {
  const tick = await readGeminiLiveTickSnapshot(page).catch(() => null);
  if (tick !== null && typeof tick.responseCount === 'number') {
    return { count: tick.responseCount, latestText: tick.latestResponseText };
  }

  for (const selector of [
    ...GEMINI_MODEL_RESPONSE_CONTAINER_SELECTORS,
    ...GEMINI_RESPONSE_BLOCK_SELECTORS,
  ]) {
    const list = page.locator(selector);
    const count = await list.count().catch(() => 0);
    if (count > 0) {
      const latest = list.nth(count - 1);
      const rawText =
        (await latest.innerText().catch(() => null)) ??
        (await latest.textContent().catch(() => null)) ??
        '';
      return { count, latestText: rawText.trim() };
    }
  }

  return { count: 0, latestText: '' };
}

/**
 * 在页面上下文内单次扫描所有待确认的弹窗与内联权限/计划按钮（< 1ms）：
 * 单次仅点击最高优先级按钮并对单节点施加点击上限（最多 2 次），阻断常驻浮层按钮死循环。
 */
async function scanConfirmButtons(page: Page, clickMatches: boolean): Promise<number> {
  return await page
    .evaluate(
      ({
        dialogSubstrings,
        inlineExactLabels,
        excludedSelector,
        confirmCountAttr,
        maxClicksPerButton,
        shouldClick,
      }) => {
        const isElVisible = (el: Element): boolean => {
          if (
            !(typeof HTMLElement !== 'undefined' && el instanceof HTMLElement) &&
            !(typeof SVGElement !== 'undefined' && el instanceof SVGElement)
          ) {
            return false;
          }
          const { width, height } = el.getBoundingClientRect();
          if (width <= 0 || height <= 0) return false;
          for (let cur: Element | null = el; cur !== null; cur = cur.parentElement) {
            if (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true') {
              return false;
            }
            const { display, visibility, opacity } = window.getComputedStyle(cur);
            if (display === 'none' || visibility === 'hidden' || visibility === 'collapse') {
              return false;
            }
            if ((opacity ?? '').trim().length > 0 && Number(opacity) === 0) return false;
          }
          return true;
        };

        const isInteractable = (button: Element): button is HTMLElement => {
          if (typeof HTMLElement === 'undefined' || !(button instanceof HTMLElement)) return false;
          if (button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true') {
            return false;
          }
          const prevClicks = Number.parseInt(button.getAttribute(confirmCountAttr) || '0', 10);
          if (Number.isFinite(prevClicks) && prevClicks >= maxClicksPerButton) return false;
          return isElVisible(button) && button.closest(excludedSelector) === null;
        };

        const exactPriority = new Map<string, number>();
        inlineExactLabels.forEach((label, idx) => {
          const lower = label.toLowerCase();
          if (lower.length > 0 && !exactPriority.has(lower)) exactPriority.set(lower, idx);
        });
        const loweredSubstrings = dialogSubstrings.map((token) => token.toLowerCase());
        const matchedPriorities = new Map<HTMLElement, number>();
        const recordMatch = (btn: HTMLElement, priority: number): void => {
          const prev = matchedPriorities.get(btn);
          if (prev === undefined || priority < prev) matchedPriorities.set(btn, priority);
        };

        for (const button of document.querySelectorAll(
          '[role="dialog"] button, [role="alertdialog"] button, mat-dialog-container button',
        )) {
          if (!isInteractable(button)) continue;
          const norm = (button.innerText || button.textContent || '').trim().toLowerCase();
          if (norm.length === 0 || norm.length > 48) continue;
          const priority = loweredSubstrings.findIndex((token) => norm.includes(token));
          if (priority >= 0) recordMatch(button, priority);
        }
        for (const button of document.querySelectorAll('chat-window button')) {
          if (!isInteractable(button)) continue;
          const norm = (button.innerText || button.textContent || '').trim().toLowerCase();
          const priority = exactPriority.get(norm);
          if (priority !== undefined) recordMatch(button, loweredSubstrings.length + priority);
        }

        if (shouldClick) {
          const top = [...matchedPriorities.entries()].sort((a, b) => a[1] - b[1])[0]?.[0];
          if (top === undefined) return 0;
          const prev = Number.parseInt(top.getAttribute(confirmCountAttr) || '0', 10);
          top.setAttribute(confirmCountAttr, String((prev > 0 ? prev : 0) + 1));
          top.click();
          return 1;
        }
        return matchedPriorities.size;
      },
      {
        dialogSubstrings: GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
        inlineExactLabels: GEMINI_INLINE_CONFIRM_EXACT_LABELS,
        excludedSelector: GEMINI_CONFIRM_EXCLUDED_CLOSEST,
        confirmCountAttr: CONFIRM_CLICK_COUNT_ATTR,
        maxClicksPerButton: MAX_CONFIRM_CLICKS_PER_BUTTON,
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

export interface SubmissionSignals {
  readonly queryCount: number;
  readonly baselineQueryCount: number;
  readonly responseCount: number;
  readonly baselineResponseCount: number;
  readonly isStopVisible: boolean;
  readonly isBusyVisible: boolean;
  readonly urlBecameSpecific: boolean;
  readonly editorAttachedAndEmpty: boolean;
  readonly sendButtonStillEnabled: boolean;
  readonly isNewConversation: boolean;
}

/**
 * 严格判定提示词是否已在网页端真正提交生效：
 * 新会话禁止仅因编辑器文本变空而误判成功（防止 Angular 重挂载清空框体导致假提交卡死 600 秒）。
 */
export function hasGenuineSubmissionSignal(signals: SubmissionSignals): boolean {
  if (
    signals.queryCount > signals.baselineQueryCount ||
    signals.responseCount > signals.baselineResponseCount ||
    signals.isStopVisible ||
    signals.isBusyVisible ||
    signals.urlBecameSpecific
  ) {
    return true;
  }
  if (
    !signals.isNewConversation &&
    signals.editorAttachedAndEmpty &&
    !signals.sendButtonStillEnabled
  ) {
    return true;
  }
  return false;
}

async function findEnabledSendButtonNow(page: Page): Promise<Locator | null> {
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
  return null;
}

async function waitForEnabledSendButton(page: Page, timeoutMs: number): Promise<Locator | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const found = await findEnabledSendButtonNow(page);
    if (found !== null) {
      return found;
    }
    await page.waitForTimeout(80);
  }

  return null;
}

async function readSubmissionLiveSignals(page: Page) {
  const tick = await readGeminiLiveTickSnapshot(page).catch(() => null);
  if (tick !== null) return tick;
  const [queryCount, isStopVisible, isBusyVisible, snapshot] = await Promise.all([
    countUserQueries(page),
    isAnySelectorVisible(page, GEMINI_STOP_GENERATING_SELECTORS),
    isAnySelectorVisible(page, GEMINI_ACTIVE_BUSY_SELECTORS),
    readLatestResponseSnapshot(page),
  ]);
  return { queryCount, responseCount: snapshot.count, isStopVisible, isBusyVisible };
}

export async function waitForSubmissionConfirmed(
  page: Page,
  editor: Locator,
  baselineQueryCount: number,
  baselineResponseCount: number,
  isNewConversation: boolean,
  timeoutMs: number,
): Promise<boolean> {
  let deadline = Date.now() + timeoutMs;
  let dialogConfirmedCount = 0;

  while (Date.now() < deadline) {
    // Task 模式首次/部分账户会在点击发送 ~7s 后弹出「Hand off tasks to Gemini / Continue」确认框，
    // 在提交阶段同步放行弹窗并延长确认窗口，避免误判未提交。
    if (dialogConfirmedCount < 3 && (await hasPendingToolConfirmDialog(page))) {
      const clicked = await clickPendingToolConfirmButtons(page);
      if (clicked > 0) {
        dialogConfirmedCount += clicked;
        deadline = Math.max(deadline, Date.now() + 8_000);
        await page.waitForTimeout(300);
        continue;
      }
    }

    const live = await readSubmissionLiveSignals(page);
    const urlBecameSpecific = isNewConversation && isSpecificConversationUrl(page.url());

    if (
      hasGenuineSubmissionSignal({
        ...live,
        baselineQueryCount,
        baselineResponseCount,
        urlBecameSpecific,
        editorAttachedAndEmpty: false,
        sendButtonStillEnabled: true,
        isNewConversation,
      })
    ) {
      return true;
    }

    if (!isNewConversation) {
      const editorVisible = await editor.isVisible().catch(() => false);
      const remainingText = editorVisible ? (await editor.innerText().catch(() => '')).trim() : '';
      const sendButtonStillEnabled = (await findEnabledSendButtonNow(page)) !== null;
      if (editorVisible && remainingText.length === 0 && !sendButtonStillEnabled) {
        await page.waitForTimeout(300);
        const recheckVisible = await editor.isVisible().catch(() => false);
        const recheckText = recheckVisible ? (await editor.innerText().catch(() => '')).trim() : '';
        const recheckSendEnabled = (await findEnabledSendButtonNow(page)) !== null;
        const recheckLive = await readSubmissionLiveSignals(page);
        if (
          hasGenuineSubmissionSignal({
            ...recheckLive,
            baselineQueryCount,
            baselineResponseCount,
            urlBecameSpecific: false,
            editorAttachedAndEmpty: recheckVisible && recheckText.length === 0,
            sendButtonStillEnabled: recheckSendEnabled,
            isNewConversation,
          })
        ) {
          return true;
        }
      }
    }

    await page.waitForTimeout(100);
  }

  return false;
}

async function populateEditorPrompt(page: Page, editor: Locator, prompt: string): Promise<void> {
  await dismissOverlayBackdrop(page);
  await waitForOverlayHidden(page, 300);
  try {
    await editor.click({ timeout: 5_000 });
  } catch {
    await waitForOverlayHidden(page, 400);
    await editor.click({ timeout: 5_000 });
  }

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
}

export async function fillPromptAndSubmit(
  page: Page,
  editor: Locator,
  prompt: string,
  baselineResponseCount = 0,
): Promise<void> {
  const isNewConversation = !isSpecificConversationUrl(page.url());
  const baselineQueryCount = await countUserQueries(page);
  let activeEditor = (await findFirstVisibleLocator(page, GEMINI_PROMPT_INPUT_SELECTORS)) ?? editor;
  await populateEditorPrompt(page, activeEditor, prompt);

  // 等待发送按钮真正就绪后再点击，每次尝试后必须校验真实提交信号，防止重挂载清空误判
  for (let attempt = 1; attempt <= DEFAULT_SUBMIT_MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      if (await hasPendingToolConfirmDialog(page)) {
        await clickPendingToolConfirmButtons(page);
      }
      await dismissOverlayBackdrop(page);
      activeEditor =
        (await findFirstVisibleLocator(page, GEMINI_PROMPT_INPUT_SELECTORS)) ?? activeEditor;
      const currentText = (await activeEditor.innerText().catch(() => '')).trim();
      if (currentText.length === 0) {
        await populateEditorPrompt(page, activeEditor, prompt);
      }
    }

    const sendButton = await waitForEnabledSendButton(page, DEFAULT_SEND_BUTTON_WAIT_MS);
    if (sendButton !== null) {
      await sendButton.click({ timeout: 5_000 }).catch(() => undefined);
    } else {
      await activeEditor.click({ timeout: 2_000 }).catch(() => undefined);
      await page.keyboard.press('Enter').catch(() => undefined);
    }

    const confirmed = await waitForSubmissionConfirmed(
      page,
      activeEditor,
      baselineQueryCount,
      baselineResponseCount,
      isNewConversation,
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
