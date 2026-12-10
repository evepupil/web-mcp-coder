import type { SubagentExecutionMode, SubagentModelPreference } from '@wmc/shared';
import type { Page } from 'playwright-core';
import { waitForOverlayHidden } from './dom-actions.js';
import {
  GEMINI_EXECUTION_MODE_LABELS,
  GEMINI_MODEL_MENU_BUTTON_SELECTORS,
  GEMINI_MODEL_MENU_CONTAINER_SELECTORS,
  GEMINI_MODEL_OPTION_LABELS,
  GEMINI_MODEL_OPTION_MODE_IDS,
  GEMINI_MODE_SWITCH_EXCLUDED_CLOSEST,
  GEMINI_OVERLAY_BACKDROP_SELECTOR,
  GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR,
  GEMINI_PERIODIC_PICKER_TILE_SELECTOR,
  GEMINI_POPOVER_SHIELD_SELECTOR,
  GEMINI_PROGRESS_STEP_SELECTORS,
  GEMINI_THINKING_LEVEL_LABELS,
  GEMINI_THINKING_LEVEL_TRIGGER_SELECTORS,
} from './selectors.js';

const MAX_PROGRESS_TEXT_LENGTH = 180;
const EXECUTION_MODE_WAIT_MS = 12_000;
const EXECUTION_MODE_CLICK_ATTEMPTS = 3;
const POST_CLICK_VERIFY_WAIT_MS = 450;

const TARGET_MARKER_ATTR = 'data-wmc-mode-target';
const SIBLING_MARKER_ATTR = 'data-wmc-mode-sibling';

const ACTIVE_CLASS_TOKEN_PATTERN =
  /(?:^|[-_])(selected|checked|active|pressed|current|on)(?:$|[-_])/iu;
const MODE_BADGE_SUFFIX_PATTERN =
  /(?:\s*(?:\(|（)?(?:new|beta|preview|alpha|新|实验|测试|模式|mode)(?:\)|）)?)+$/iu;

export interface ModeControlStateSnapshot {
  readonly label: string;
  readonly active: boolean;
  readonly ariaState: string;
  readonly classSignature: string;
  readonly bgColor: string;
}

export interface ModePairSnapshot {
  readonly target: ModeControlStateSnapshot;
  readonly sibling: ModeControlStateSnapshot | null;
  readonly method: 'pair' | 'single';
  readonly editorPlaceholder: string;
  readonly observedControls: readonly string[];
}

export interface ExecutionModeSwitchResult {
  readonly switched: boolean;
  readonly verified: boolean;
  readonly method: 'already_active' | 'pair_click' | 'single_click' | 'not_found' | 'not_verified';
  readonly matchedLabel?: string | undefined;
  readonly observedControls: readonly string[];
}

/**
 * 归一化按钮展示文本（剔除多余空白与大小写差异），判断其是否对应 chat 或 task（Work）执行模式。
 */
export function matchExecutionModeLabel(rawLabel: string): SubagentExecutionMode | null {
  const collapsed = rawLabel.replace(/\s+/gu, ' ').trim().toLowerCase();
  if (collapsed.length === 0 || collapsed.length > 28) {
    return null;
  }
  const normalized = collapsed.replace(MODE_BADGE_SUFFIX_PATTERN, '').trim();
  if (normalized.length === 0) {
    return null;
  }

  for (const label of GEMINI_EXECUTION_MODE_LABELS.task) {
    if (normalized === label.toLowerCase()) {
      return 'task';
    }
  }
  for (const label of GEMINI_EXECUTION_MODE_LABELS.chat) {
    if (normalized === label.toLowerCase()) {
      return 'chat';
    }
  }
  return null;
}

/**
 * 判断单个模式切换控件及其外层分段容器是否已处于明确的激活/选中状态。
 */
export function isModeControlStateActive(params: {
  readonly ariaPressed?: string | null | undefined;
  readonly ariaSelected?: string | null | undefined;
  readonly ariaChecked?: string | null | undefined;
  readonly dataSelected?: string | null | undefined;
  readonly dataActive?: string | null | undefined;
  readonly classNames?: readonly string[] | undefined;
}): boolean {
  if (
    params.ariaPressed === 'true' ||
    params.ariaSelected === 'true' ||
    params.ariaChecked === 'true' ||
    params.dataSelected === 'true' ||
    params.dataActive === 'true'
  ) {
    return true;
  }

  if (params.classNames !== undefined) {
    for (const rawClass of params.classNames) {
      for (const token of rawClass.split(/\s+/u)) {
        if (token.length > 0 && ACTIVE_CLASS_TOKEN_PATTERN.test(token)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * 综合判断点击目标模式按钮后页面是否确实完成了状态切换：
 * 1. 目标按钮呈现明确的 ARIA/类名选中态（且对端模式按钮未选中）；
 * 2. 若页面使用混淆类名且无 ARIA 标记，则比对点击前后的目标/对端样式与占位文案是否发生真实翻转。
 */
export function didModePairFlipToTarget(
  before: ModePairSnapshot,
  after: ModePairSnapshot,
): boolean {
  if (after.target.active && (after.sibling === null || !after.sibling.active)) {
    return true;
  }

  const targetChanged =
    after.target.ariaState !== before.target.ariaState ||
    after.target.classSignature !== before.target.classSignature ||
    after.target.bgColor !== before.target.bgColor;

  if (!targetChanged) {
    return false;
  }

  if (after.sibling !== null && before.sibling !== null) {
    const siblingChanged =
      after.sibling.ariaState !== before.sibling.ariaState ||
      after.sibling.classSignature !== before.sibling.classSignature ||
      after.sibling.bgColor !== before.sibling.bgColor;
    if (siblingChanged) {
      return true;
    }
  }

  if (
    before.editorPlaceholder.length > 0 &&
    after.editorPlaceholder.length > 0 &&
    after.editorPlaceholder !== before.editorPlaceholder
  ) {
    return true;
  }

  return after.target.active;
}

/**
 * 在页面上下文中定位「对话 / 任务（Work）」分段切换控件，剔除图标字体噪音并标记目标与对端节点。
 */
async function probeExecutionModeControls(
  page: Page,
  targetMode: SubagentExecutionMode,
): Promise<{
  readonly pair: ModePairSnapshot | null;
  readonly observedControls: readonly string[];
}> {
  return await page
    .evaluate(
      ({ desiredMode, chatLabels, taskLabels, excludedClosest, targetAttr, siblingAttr }) => {
        for (const el of document.querySelectorAll(`[${targetAttr}], [${siblingAttr}]`)) {
          el.removeAttribute(targetAttr);
          el.removeAttribute(siblingAttr);
        }

        const activeTokenPattern =
          /(?:^|[-_])(selected|checked|active|pressed|current|on)(?:$|[-_])/i;

        const isVisible = (el: Element): el is HTMLElement => {
          if (!(el instanceof HTMLElement)) {
            return false;
          }
          if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
            return false;
          }
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            return false;
          }
          const style = window.getComputedStyle(el);
          if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') {
            return false;
          }
          return el.closest(excludedClosest) === null;
        };

        const extractCleanLabel = (el: HTMLElement): string => {
          const clone = el.cloneNode(true) as HTMLElement;
          for (const icon of clone.querySelectorAll(
            'mat-icon, .material-icons, .material-symbols-outlined, .google-symbols, svg',
          )) {
            icon.remove();
          }
          const text = (clone.textContent || '').replace(/\s+/g, ' ').trim();
          if (text.length > 0) {
            return text;
          }
          return (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        };

        const badgeSuffixPattern =
          /(?:\s*(?:\(|（)?(?:new|beta|preview|alpha|新|实验|测试|模式|mode)(?:\)|）)?)+$/i;

        const classify = (label: string): 'chat' | 'task' | null => {
          const collapsed = label.toLowerCase();
          if (collapsed.length === 0 || collapsed.length > 28) {
            return null;
          }
          const norm = collapsed.replace(badgeSuffixPattern, '').trim();
          if (norm.length === 0) {
            return null;
          }
          if (taskLabels.includes(norm)) {
            return 'task';
          }
          if (chatLabels.includes(norm)) {
            return 'chat';
          }
          return null;
        };

        const hasActiveClass = (el: Element | null): boolean => {
          if (el === null || typeof el.className !== 'string') {
            return false;
          }
          return el.className
            .split(/\s+/)
            .some((token) => token.length > 0 && activeTokenPattern.test(token));
        };

        const readControlState = (el: HTMLElement, label: string) => {
          const wrapper = el.closest(
            'mat-button-toggle, .gem-segmented-button, .mdc-segmented-button__segment, [role="tab"], [role="radio"]',
          );
          const ariaPressed =
            el.getAttribute('aria-pressed') ?? wrapper?.getAttribute('aria-pressed') ?? '';
          const ariaSelected =
            el.getAttribute('aria-selected') ?? wrapper?.getAttribute('aria-selected') ?? '';
          const ariaChecked =
            el.getAttribute('aria-checked') ?? wrapper?.getAttribute('aria-checked') ?? '';
          const dataSelected =
            el.getAttribute('data-selected') ?? wrapper?.getAttribute('data-selected') ?? '';
          const dataActive =
            el.getAttribute('data-active') ?? wrapper?.getAttribute('data-active') ?? '';

          const active =
            ariaPressed === 'true' ||
            ariaSelected === 'true' ||
            ariaChecked === 'true' ||
            dataSelected === 'true' ||
            dataActive === 'true' ||
            hasActiveClass(el) ||
            hasActiveClass(wrapper) ||
            hasActiveClass(el.parentElement);

          const style = window.getComputedStyle(el);
          const parentClass =
            wrapper && typeof wrapper.className === 'string'
              ? wrapper.className
              : el.parentElement && typeof el.parentElement.className === 'string'
                ? el.parentElement.className
                : '';

          return {
            label,
            active,
            ariaState: `${ariaPressed}|${ariaSelected}|${ariaChecked}|${dataSelected}|${dataActive}`,
            classSignature: `${typeof el.className === 'string' ? el.className : ''}::${parentClass}`,
            bgColor: `${style.backgroundColor}|${style.color}`,
          };
        };

        const readEditorPlaceholder = (): string => {
          const editor = document.querySelector(
            'rich-textarea div.ql-editor[contenteditable="true"], div.ql-editor[contenteditable="true"]',
          );
          if (editor instanceof HTMLElement) {
            return (
              editor.getAttribute('data-placeholder') ||
              editor.getAttribute('aria-label') ||
              ''
            ).trim();
          }
          return '';
        };

        const candidates = Array.from(
          document.querySelectorAll(
            'button, [role="tab"], [role="radio"], mat-button-toggle button, [role="menuitemradio"]',
          ),
        );

        const chatControls: { el: HTMLElement; label: string; isSegmented: boolean }[] = [];
        const taskControls: { el: HTMLElement; label: string; isSegmented: boolean }[] = [];
        const observedControls: string[] = [];

        for (const node of candidates) {
          if (!isVisible(node)) {
            continue;
          }
          const label = extractCleanLabel(node);
          if (label.length === 0) {
            continue;
          }
          const isSegmented =
            node.classList.contains('gem-segmented-button-action') ||
            node.closest(
              '.gem-segmented-button-group, mat-button-toggle-group, [role="tablist"], [role="radiogroup"], .mdc-segmented-button',
            ) !== null;

          if (isSegmented || label.length <= 16) {
            if (observedControls.length < 16) {
              observedControls.push(label);
            }
          }

          const matched = classify(label);
          if (matched === 'chat') {
            chatControls.push({ el: node, label, isSegmented });
          } else if (matched === 'task') {
            taskControls.push({ el: node, label, isSegmented });
          }
        }

        const findSharedPair = (): {
          target: { el: HTMLElement; label: string };
          sibling: { el: HTMLElement; label: string };
        } | null => {
          const pairs: {
            chat: { el: HTMLElement; label: string; isSegmented: boolean };
            task: { el: HTMLElement; label: string; isSegmented: boolean };
            distance: number;
          }[] = [];

          for (const chat of chatControls) {
            for (const task of taskControls) {
              let ancestor: Element | null = chat.el.parentElement;
              let depth = 0;
              while (ancestor !== null && depth <= 5) {
                if (ancestor.contains(task.el)) {
                  pairs.push({ chat, task, distance: depth });
                  break;
                }
                ancestor = ancestor.parentElement;
                depth += 1;
              }
            }
          }

          if (pairs.length === 0) {
            return null;
          }

          pairs.sort((left, right) => {
            const leftSeg = left.chat.isSegmented && left.task.isSegmented ? 0 : 1;
            const rightSeg = right.chat.isSegmented && right.task.isSegmented ? 0 : 1;
            if (leftSeg !== rightSeg) {
              return leftSeg - rightSeg;
            }
            return left.distance - right.distance;
          });

          const best = pairs[0];
          if (!best) {
            return null;
          }
          return desiredMode === 'task'
            ? { target: best.task, sibling: best.chat }
            : { target: best.chat, sibling: best.task };
        };

        const editorPlaceholder = readEditorPlaceholder();
        const sharedPair = findSharedPair();
        if (sharedPair !== null) {
          sharedPair.target.el.setAttribute(targetAttr, desiredMode);
          sharedPair.sibling.el.setAttribute(siblingAttr, desiredMode === 'task' ? 'chat' : 'task');
          return {
            pair: {
              target: readControlState(sharedPair.target.el, sharedPair.target.label),
              sibling: readControlState(sharedPair.sibling.el, sharedPair.sibling.label),
              method: 'pair' as const,
              editorPlaceholder,
              observedControls,
            },
            observedControls,
          };
        }

        const singleList = desiredMode === 'task' ? taskControls : chatControls;
        const single = singleList.find((item) => item.isSegmented) ?? singleList[0] ?? null;
        if (single !== null) {
          single.el.setAttribute(targetAttr, desiredMode);
          return {
            pair: {
              target: readControlState(single.el, single.label),
              sibling: null,
              method: 'single' as const,
              editorPlaceholder,
              observedControls,
            },
            observedControls,
          };
        }

        return {
          pair: null,
          observedControls,
        };
      },
      {
        desiredMode: targetMode,
        chatLabels: [...GEMINI_EXECUTION_MODE_LABELS.chat],
        taskLabels: [...GEMINI_EXECUTION_MODE_LABELS.task],
        excludedClosest: GEMINI_MODE_SWITCH_EXCLUDED_CLOSEST,
        targetAttr: TARGET_MARKER_ATTR,
        siblingAttr: SIBLING_MARKER_ATTR,
      },
    )
    .catch(() => ({
      pair: null,
      observedControls: [] as readonly string[],
    }));
}

/**
 * 在新对话页等待「对话 / 任务（Work）」切换控件挂载，点击并严格校验目标模式已生效。
 * 既有会话已锁定所属模式，仅对新建对话页调用。
 */
export async function selectExecutionMode(
  page: Page,
  mode: SubagentExecutionMode,
): Promise<ExecutionModeSwitchResult> {
  const deadline = Date.now() + EXECUTION_MODE_WAIT_MS;
  let lastObservedControls: readonly string[] = [];

  while (Date.now() < deadline) {
    const probed = await probeExecutionModeControls(page, mode);
    if (probed.observedControls.length > 0) {
      lastObservedControls = probed.observedControls;
    }

    if (probed.pair === null) {
      await page.waitForTimeout(250);
      continue;
    }

    const initial = probed.pair;
    if (initial.target.active && (initial.sibling === null || !initial.sibling.active)) {
      return {
        switched: true,
        verified: true,
        method: 'already_active',
        matchedLabel: initial.target.label,
        observedControls: initial.observedControls,
      };
    }

    for (let attempt = 1; attempt <= EXECUTION_MODE_CLICK_ATTEMPTS; attempt += 1) {
      const targetLocator = page.locator(`[${TARGET_MARKER_ATTR}="${mode}"]`).first();
      if (attempt < EXECUTION_MODE_CLICK_ATTEMPTS) {
        await targetLocator.scrollIntoViewIfNeeded().catch(() => undefined);
        await targetLocator.click({ timeout: 3_000 }).catch(() => undefined);
      } else {
        await page
          .evaluate(
            ({ attr, val }) => {
              const el = document.querySelector(`[${attr}="${val}"]`);
              if (el instanceof HTMLElement) {
                el.click();
              }
            },
            { attr: TARGET_MARKER_ATTR, val: mode },
          )
          .catch(() => undefined);
      }

      await page.waitForTimeout(POST_CLICK_VERIFY_WAIT_MS);
      const afterProbe = await probeExecutionModeControls(page, mode);
      if (afterProbe.observedControls.length > 0) {
        lastObservedControls = afterProbe.observedControls;
      }

      if (afterProbe.pair !== null && didModePairFlipToTarget(initial, afterProbe.pair)) {
        return {
          switched: true,
          verified: true,
          method: initial.method === 'pair' ? 'pair_click' : 'single_click',
          matchedLabel: afterProbe.pair.target.label,
          observedControls: afterProbe.observedControls,
        };
      }
    }

    return {
      switched: false,
      verified: false,
      method: 'not_verified',
      matchedLabel: initial.target.label,
      observedControls: lastObservedControls,
    };
  }

  return {
    switched: false,
    verified: false,
    method: 'not_found',
    observedControls: lastObservedControls,
  };
}

const ALL_KNOWN_MODEL_TOKENS: readonly string[] = Object.values(GEMINI_MODEL_OPTION_LABELS)
  .flat()
  .map((label) =>
    label
      .replace(/^4\s*个?/u, '')
      .trim()
      .toLowerCase(),
  )
  .filter((token) => token.length > 0);

function containsLabelToken(haystackLower: string, labels: readonly string[]): boolean {
  return labels.some((label) => {
    const token = label
      .replace(/^4\s*个?/u, '')
      .trim()
      .toLowerCase();
    return token.length > 0 && haystackLower.includes(token);
  });
}

/**
 * 若存在阻塞鼠标点击的 CDK 浮层遮罩，通过 Escape 清理并等待遮罩退场，防止拦截后续输入框点击。
 */
export async function dismissOverlayBackdrop(page: Page, timeoutMs = 2_000): Promise<void> {
  const backdrop = page.locator(GEMINI_OVERLAY_BACKDROP_SELECTOR).first();
  const visible = await backdrop.isVisible().catch(() => false);
  if (!visible) {
    return;
  }

  await page.keyboard.press('Escape').catch(() => undefined);
  await waitForOverlayHidden(page, Math.min(timeoutMs, 300));
}

export function buildModelOptionCandidateSelectors(
  labels: readonly string[],
  modeId?: string,
): string[] {
  const selectors: string[] = [];
  if (modeId) {
    selectors.push(`[data-mode-id="${modeId}"]`, `[data-test-id="bard-mode-option-${modeId}"]`);
  }
  for (const label of labels) {
    for (const container of GEMINI_MODEL_MENU_CONTAINER_SELECTORS) {
      selectors.push(`${container}:has-text("${label}")`);
    }
    selectors.push(`.cdk-overlay-container >> text=${label}`);
  }
  return selectors;
}

export function matchesModelButtonIndicator(
  buttonText: string,
  ariaLabel: string,
  targetLabels: readonly string[],
  thinkingLevel?: 'low' | 'medium' | 'high',
): boolean {
  const labelLower = ariaLabel.trim().toLowerCase();
  const labelHasAnyKnownModel =
    labelLower.length > 0 && ALL_KNOWN_MODEL_TOKENS.some((token) => labelLower.includes(token));

  const modelMatched = labelHasAnyKnownModel
    ? containsLabelToken(labelLower, targetLabels)
    : containsLabelToken(buttonText.trim().toLowerCase(), targetLabels);

  if (!modelMatched) {
    return false;
  }
  if (thinkingLevel === undefined) {
    return true;
  }
  const thinkingLabels = GEMINI_THINKING_LEVEL_LABELS[thinkingLevel].map((l) => l.toLowerCase());
  const combined = `${labelLower}\n${buttonText.trim().toLowerCase()}`;
  return thinkingLabels.some((lbl) => combined.includes(lbl));
}

async function readButtonIndicators(
  menuButton: ReturnType<Page['locator']>,
): Promise<{ text: string; ariaLabel: string; expanded: boolean }> {
  const [text, ariaLabel, expandedAttr] = await Promise.all([
    menuButton.innerText().catch(() => ''),
    menuButton.getAttribute('aria-label').catch(() => null),
    menuButton.getAttribute('aria-expanded').catch(() => null),
  ]);
  return {
    text: text.trim(),
    ariaLabel: (ariaLabel ?? '').trim(),
    expanded: expandedAttr === 'true',
  };
}

async function isListMenuVisible(page: Page): Promise<boolean> {
  return page
    .locator(
      'bard-mode-switcher [role="menuitemradio"], gem-menu [role="menuitemradio"], .cdk-overlay-container [role="menuitemradio"]',
    )
    .first()
    .isVisible()
    .catch(() => false);
}

async function isPeriodicPickerVisible(page: Page): Promise<boolean> {
  return page
    .locator(
      `${GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR}, ${GEMINI_PERIODIC_PICKER_TILE_SELECTOR}`,
    )
    .first()
    .isVisible()
    .catch(() => false);
}

async function isMenuOptionsVisible(page: Page): Promise<boolean> {
  return (await isListMenuVisible(page)) || (await isPeriodicPickerVisible(page));
}

async function waitForMenuClosed(
  page: Page,
  menuButton: ReturnType<Page['locator']>,
  timeoutMs = 700,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const expanded = await menuButton.getAttribute('aria-expanded').catch(() => null);
    const optionsVisible = await isMenuOptionsVisible(page);
    if (expanded !== 'true' && !optionsVisible) {
      await waitForOverlayHidden(page, 200);
      return;
    }
    await page.waitForTimeout(50);
  }
  await waitForOverlayHidden(page, 250);
}

async function closeModelPickerMenu(
  page: Page,
  menuButton: ReturnType<Page['locator']>,
): Promise<void> {
  const expanded = await menuButton.getAttribute('aria-expanded').catch(() => null);
  const optionsVisible = await isMenuOptionsVisible(page);
  if (expanded === 'true' || optionsVisible) {
    await page.keyboard.press('Escape').catch(() => undefined);
    await waitForMenuClosed(page, menuButton, 500);
  }

  const stillExpanded =
    (await menuButton.getAttribute('aria-expanded').catch(() => null)) === 'true';
  if (stillExpanded || (await isMenuOptionsVisible(page))) {
    const shield = page.locator(GEMINI_POPOVER_SHIELD_SELECTOR).first();
    if (await shield.isVisible().catch(() => false)) {
      await shield.click({ force: true, timeout: 1_000 }).catch(() => undefined);
    } else {
      await page.keyboard.press('Escape').catch(() => undefined);
    }
    await waitForMenuClosed(page, menuButton, 500);
  }

  await page.mouse.move(8, 8).catch(() => undefined);
}

async function ensureListViewIfPeriodicPicker(page: Page, timeoutMs = 1_200): Promise<boolean> {
  if (await isListMenuVisible(page)) {
    return true;
  }
  if (!(await isPeriodicPickerVisible(page))) {
    return false;
  }
  const listBtn = page.locator(GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR).first();
  if (!(await listBtn.isVisible().catch(() => false))) {
    return false;
  }
  const clicked = await listBtn
    .click({ timeout: 2_000 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) {
    return false;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isListMenuVisible(page)) {
      return true;
    }
    await page.waitForTimeout(50);
  }
  return false;
}

async function openModelPickerMenu(
  page: Page,
  menuButton: ReturnType<Page['locator']>,
  timeoutMs = 1_600,
): Promise<boolean> {
  const initialExpanded = await menuButton.getAttribute('aria-expanded').catch(() => null);
  if (initialExpanded === 'true' && (await isMenuOptionsVisible(page))) {
    await ensureListViewIfPeriodicPicker(page);
    return isMenuOptionsVisible(page);
  }
  if (initialExpanded === 'true') {
    await closeModelPickerMenu(page, menuButton);
  }
  const clicked = await menuButton
    .click({ timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) {
    return false;
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isListMenuVisible(page)) {
      return true;
    }
    if (await isPeriodicPickerVisible(page)) {
      await ensureListViewIfPeriodicPicker(page);
      return isMenuOptionsVisible(page);
    }
    await page.waitForTimeout(50);
  }
  await closeModelPickerMenu(page, menuButton);
  return false;
}

async function applyThinkingLevelInOpenMenu(
  page: Page,
  menuButton: ReturnType<Page['locator']>,
  thinkingLevel: 'low' | 'medium' | 'high',
): Promise<boolean> {
  let trigger: ReturnType<Page['locator']> | null = null;
  for (const selector of GEMINI_THINKING_LEVEL_TRIGGER_SELECTORS) {
    const candidate = page.locator(selector).first();
    if (await candidate.isVisible().catch(() => false)) {
      trigger = candidate;
      break;
    }
  }
  if (trigger === null) {
    return true;
  }

  await trigger.hover({ timeout: 2_000 }).catch(() => undefined);
  const wantLabels = GEMINI_THINKING_LEVEL_LABELS[thinkingLevel].map((l) => l.toLowerCase());
  const submenuDeadline = Date.now() + 1_200;
  while (Date.now() < submenuDeadline) {
    const choices = page.locator(
      'gem-menu-item[role="menuitemradio"]:not([data-mode-id]), .cdk-overlay-container [role="menuitemradio"]:not([data-mode-id])',
    );
    const count = await choices.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const choice = choices.nth(i);
      if (!(await choice.isVisible().catch(() => false))) {
        continue;
      }
      const rawText = ((await choice.innerText().catch(() => '')) ?? '').trim();
      const firstLine = (rawText.split(/\r?\n/u)[0] ?? '').trim().toLowerCase();
      if (wantLabels.some((lbl) => firstLine === lbl || rawText.toLowerCase().startsWith(lbl))) {
        const alreadyChecked =
          (await choice.getAttribute('aria-checked').catch(() => null)) === 'true';
        if (!alreadyChecked) {
          await choice.click({ timeout: 2_500 }).catch(() => undefined);
          await waitForMenuClosed(page, menuButton, 900);
        }
        return true;
      }
    }
    await page.waitForTimeout(60);
  }
  return false;
}

async function isModeOptionCheckedInOpenMenu(page: Page, modeId: string): Promise<boolean> {
  const checked = await page
    .locator(`[data-mode-id="${modeId}"], [data-test-id="bard-mode-option-${modeId}"]`)
    .first()
    .getAttribute('aria-checked')
    .catch(() => null);
  return checked === 'true';
}

/**
 * 当调用方显式指定模型偏好（非 default）时，尝试在模式菜单中切换到目标模型；
 * 支持 data-mode-id / aria-label 优先校验与新版 compact-periodic-picker 双视图自动切换，
 * 并在对话模式可用时悬停应用 thinkingLevel。
 */
export async function selectModelPreference(
  page: Page,
  model: SubagentModelPreference,
  thinkingLevel?: 'low' | 'medium' | 'high',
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

  const isLocked =
    (await menuButton.isDisabled().catch(() => false)) ||
    (await menuButton.getAttribute('aria-disabled').catch(() => null)) === 'true';
  if (isLocked) {
    return false;
  }

  const targetLabels = GEMINI_MODEL_OPTION_LABELS[model];
  const targetModeId = GEMINI_MODEL_OPTION_MODE_IDS[model];
  const initialIndicators = await readButtonIndicators(menuButton);
  const modelAlreadySelected = matchesModelButtonIndicator(
    initialIndicators.text,
    initialIndicators.ariaLabel,
    targetLabels,
  );
  if (
    matchesModelButtonIndicator(
      initialIndicators.text,
      initialIndicators.ariaLabel,
      targetLabels,
      thinkingLevel,
    )
  ) {
    return true;
  }

  if (!(await openModelPickerMenu(page, menuButton))) {
    return false;
  }

  let confirmed = modelAlreadySelected;
  if (!modelAlreadySelected) {
    const optionSelectors = [
      ...buildModelOptionCandidateSelectors(targetLabels, targetModeId),
      ...(model !== 'auto' ? [`${GEMINI_PERIODIC_PICKER_TILE_SELECTOR}[data-orb="${model}"]`] : []),
    ];
    const menuDeadline = Date.now() + 1_800;
    let clickedOption = false;
    while (Date.now() < menuDeadline && !clickedOption) {
      for (const selector of optionSelectors) {
        const option = page.locator(selector).first();
        if (!(await option.isVisible().catch(() => false))) {
          continue;
        }
        clickedOption = await option
          .click({ timeout: 3_000 })
          .then(() => true)
          .catch(() => false);
        if (clickedOption) {
          break;
        }
      }
      if (!clickedOption) {
        await page.waitForTimeout(60);
      }
    }
    if (!clickedOption) {
      await closeModelPickerMenu(page, menuButton);
      return false;
    }

    await waitForMenuClosed(page, menuButton, 900);
    const confirmDeadline = Date.now() + 900;
    while (Date.now() < confirmDeadline) {
      const now = await readButtonIndicators(menuButton);
      if (matchesModelButtonIndicator(now.text, now.ariaLabel, targetLabels)) {
        confirmed = true;
        break;
      }
      await page.waitForTimeout(80);
    }
  }

  if (!confirmed || thinkingLevel !== undefined) {
    if (await openModelPickerMenu(page, menuButton)) {
      if (!confirmed) {
        confirmed = await isModeOptionCheckedInOpenMenu(page, targetModeId);
      }
      if (confirmed && thinkingLevel !== undefined) {
        await applyThinkingLevelInOpenMenu(page, menuButton, thinkingLevel);
      }
      await closeModelPickerMenu(page, menuButton);
    }
  } else {
    await closeModelPickerMenu(page, menuButton);
  }

  return confirmed;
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
