import { WmcError } from '@wmc/shared';
import type { Page } from 'playwright-core';
import {
  DEFAULT_EDITOR_READY_TIMEOUT_MS,
  DEFAULT_HISTORY_LOAD_TIMEOUT_MS,
  DEFAULT_LOGIN_CHECK_TIMEOUT_MS,
  DEFAULT_NAVIGATION_TIMEOUT_MS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_STABLE_POLL_COUNT,
  GEMINI_WEB_DISPLAY_NAME,
  GEMINI_WEB_PROVIDER_ID,
  GEMINI_WEB_URL,
} from '../../constants.js';
import type {
  AwaitReplyParams,
  ConversationInspectionSnapshot,
  InspectConversationOptions,
  OpenConversationOptions,
  SendPromptParams,
  SendPromptReply,
  SubmitPromptParams,
  SubmittedPromptHandle,
  WebProvider,
} from '../types.js';
import {
  clickPendingToolConfirmButtons,
  fillPromptAndSubmit,
  findFirstVisibleLocator,
  hasPendingToolConfirmDialog,
  isAnySelectorVisible,
  isLoginRedirectUrl,
  isSpecificConversationUrl,
  normalizeConversationUrl,
  readGeminiLiveTickSnapshot,
  readLatestResponseSnapshot,
  waitForConversationHydrationSettle,
  waitForConversationUrl,
  waitForEditorOrLogin,
  waitForExistingConversationHistory,
} from './dom-actions.js';
import {
  DEFAULT_INSPECT_MAX_MESSAGES,
  extractGeminiConversationId,
  readGeminiPageHistory,
  resolveGeminiConversationUrl,
  sliceConversationMessages,
} from './history-reader.js';
import {
  dismissOverlayBackdrop,
  readLiveProgressText,
  selectExecutionMode,
  selectModelPreference,
} from './mode-controls.js';
import {
  GEMINI_ACTIVE_BUSY_SELECTORS,
  GEMINI_HOST_SUBSTRING,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
} from './selectors.js';

const CONVERSATION_URL_CAPTURE_TIMEOUT_MS = 4_000;
const INSPECT_HYDRATION_SETTLE_TIMEOUT_MS = 2_500;

/**
 * 判断页面是否出现了本轮真正的新回复：
 * - 新会话允许 count > baselineCount 或首条非空文本变化；
 * - 既有会话续聊（isNewSession=false 且 baselineCount > 0）必须严格等待 model-response 块数增加，
 *   防止上一轮旧回复因页面微调/译文重排被误判成新回复回声。
 */
export function hasNewConversationResponse(params: {
  readonly isNewSession: boolean;
  readonly responseCount: number;
  readonly baselineCount: number;
  readonly latestText: string;
  readonly baselineText: string;
}): boolean {
  if (params.responseCount > params.baselineCount) {
    return params.latestText.length > 0;
  }
  if (!params.isNewSession && params.baselineCount > 0) {
    return false;
  }
  return (
    params.responseCount > 0 &&
    params.latestText.length > 0 &&
    params.latestText !== params.baselineText
  );
}
const AUTO_CONFIRM_RPC_SETTLE_WAIT_MS = 1_200;

/**
 * 识别 Gemini Web 内联渲染的 MCP 工具权限确认卡片正文，防止将其误判为最终回复提前收敛关页。
 */
export function isToolPermissionPromptText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 420) return false;
  return (
    /(?:要允许|是否允许)\s*Gemini\s*使用[\s\S]*?(?:始终允许|允许一次|仅允许一次|不允许)/u.test(
      trimmed,
    ) ||
    /Allow\s+Gemini\s+to\s+use[\s\S]*?(?:Always allow|Allow once|Don't allow|Deny)/iu.test(trimmed)
  );
}

/**
 * Gemini 网页版（gemini.google.com）子代理 Provider 实现，支持「对话（chat）」与「任务（task / Work 沙箱）」双模式。
 */
export class GeminiWebProvider implements WebProvider {
  public readonly id = GEMINI_WEB_PROVIDER_ID;
  public readonly displayName = GEMINI_WEB_DISPLAY_NAME;
  public readonly baseUrl = GEMINI_WEB_URL;

  public resolveConversationUrl(input: string): string {
    return resolveGeminiConversationUrl(input);
  }

  public async checkLoggedIn(page: Page): Promise<boolean> {
    if (!page.url().includes(GEMINI_HOST_SUBSTRING)) {
      await page.goto(this.baseUrl, {
        waitUntil: 'domcontentloaded',
        timeout: DEFAULT_NAVIGATION_TIMEOUT_MS,
      });
    }

    const status = await waitForEditorOrLogin(page, DEFAULT_LOGIN_CHECK_TIMEOUT_MS);
    return status === 'ready';
  }

  public async openConversation(
    page: Page,
    conversationUrl: string | null,
    options?: OpenConversationOptions,
  ): Promise<void> {
    const targetUrl =
      conversationUrl !== null && conversationUrl.trim().length > 0
        ? conversationUrl.trim()
        : this.baseUrl;

    const currentId = extractGeminiConversationId(page.url());
    const targetId = extractGeminiConversationId(targetUrl);
    const sameSpecificConversation =
      currentId !== null && targetId !== null && currentId === targetId;
    const isSamePage = sameSpecificConversation || page.url() === targetUrl;
    const forceReload = options?.forceReload === true;

    let didLoadPage = false;
    if (!isSamePage) {
      await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: DEFAULT_NAVIGATION_TIMEOUT_MS,
      });
      didLoadPage = true;
    } else if (forceReload) {
      // 复用已有标签页做状态检视时强制刷新，确保远端最新回复与待确认卡片重新渲染出来
      await page.reload({
        waitUntil: 'domcontentloaded',
        timeout: DEFAULT_NAVIGATION_TIMEOUT_MS,
      });
      didLoadPage = true;
    }

    const status = await waitForEditorOrLogin(page, DEFAULT_EDITOR_READY_TIMEOUT_MS);
    if (status === 'login_required') {
      throw new WmcError(
        'SUBAGENT_NOT_LOGGED_IN',
        'Gemini 网页版尚未登录或登录态已失效，请先执行登录初始化。',
        { details: { provider: this.id, currentUrl: page.url() } },
      );
    }
    if (status === 'timeout') {
      throw new WmcError(
        'SUBAGENT_ERROR',
        '等待 Gemini 网页版输入框就绪超时，请检查网络连接或切换至有头窗口排查页面状态。',
        { details: { provider: this.id, targetUrl } },
      );
    }

    if (didLoadPage && isSpecificConversationUrl(targetUrl)) {
      await waitForExistingConversationHistory(page, DEFAULT_HISTORY_LOAD_TIMEOUT_MS);
      if (forceReload) {
        await waitForConversationHydrationSettle(page, INSPECT_HYDRATION_SETTLE_TIMEOUT_MS);
      }
    }
  }

  /**
   * 只读读取当前已打开对话页的实时运行状态、进度步骤、待确认弹窗与历史问答记录。
   * 仅在调用方显式传入 autoConfirm=true 时才会顺手点击挂起的权限确认按钮。
   */
  public async inspectConversation(
    page: Page,
    options?: InspectConversationOptions,
  ): Promise<ConversationInspectionSnapshot> {
    if (isLoginRedirectUrl(page.url())) {
      throw new WmcError(
        'SUBAGENT_NOT_LOGGED_IN',
        'Gemini 网页版尚未登录或登录态已失效，请先执行登录初始化。',
        { details: { provider: this.id, currentUrl: page.url() } },
      );
    }

    let autoConfirmedCount = 0;
    if (options?.autoConfirm === true) {
      autoConfirmedCount = await clickPendingToolConfirmButtons(page);
      if (autoConfirmedCount > 0) {
        await page.waitForTimeout(AUTO_CONFIRM_RPC_SETTLE_WAIT_MS);
      }
    }

    const [liveTick, pageHistory] = await Promise.all([
      readGeminiLiveTickSnapshot(page).catch(async () => {
        const [isStopVisible, isBusyVisible, hasPendingConfirm, progressText] = await Promise.all([
          isAnySelectorVisible(page, GEMINI_STOP_GENERATING_SELECTORS),
          isAnySelectorVisible(page, GEMINI_ACTIVE_BUSY_SELECTORS),
          hasPendingToolConfirmDialog(page),
          readLiveProgressText(page),
        ]);
        return {
          isStopVisible,
          isBusyVisible,
          hasPendingConfirm,
          progressText,
          latestResponseText: '',
        };
      }),
      readGeminiPageHistory(page),
    ]);

    const maxMessages = options?.maxMessages ?? DEFAULT_INSPECT_MAX_MESSAGES;
    const sliced = sliceConversationMessages(pageHistory.rawMessages, maxMessages);
    const liveUrl = normalizeConversationUrl(page.url()) ?? page.url();
    const isPermissionPrompt =
      isToolPermissionPromptText(liveTick.latestResponseText) ||
      (sliced.latestReply !== null && isToolPermissionPromptText(sliced.latestReply));
    const latestReply =
      sliced.latestReply !== null && isToolPermissionPromptText(sliced.latestReply)
        ? ([...sliced.messages]
            .reverse()
            .find((m) => m.role === 'assistant' && !isToolPermissionPromptText(m.text))?.text ??
          null)
        : sliced.latestReply;

    return {
      conversationUrl: liveUrl,
      title: pageHistory.title,
      isGenerating: liveTick.isStopVisible || liveTick.isBusyVisible,
      hasPendingConfirm: liveTick.hasPendingConfirm || isPermissionPrompt,
      autoConfirmedCount,
      progressText: liveTick.progressText,
      messages: sliced.messages,
      totalMessages: sliced.totalMessages,
      truncated: sliced.truncated,
      turnCount: sliced.turnCount,
      latestReply,
    };
  }

  public async submitPrompt(
    page: Page,
    params: SubmitPromptParams,
  ): Promise<SubmittedPromptHandle> {
    if (params.isNewSession) {
      const modeSwitch = await selectExecutionMode(page, params.mode);
      if (params.mode === 'task' && (!modeSwitch.switched || !modeSwitch.verified)) {
        const observed =
          modeSwitch.observedControls.length > 0
            ? `；页面可见按钮: ${modeSwitch.observedControls.slice(0, 8).join(' / ')}`
            : '';
        const reason =
          modeSwitch.method === 'not_found'
            ? '未在新建对话页找到「任务 / Work」模式切换按钮'
            : `已点击「${modeSwitch.matchedLabel ?? '任务'}」按钮但未能确认切换生效`;
        throw new WmcError(
          'SUBAGENT_ERROR',
          `切换到 Gemini 任务（Work）云端沙箱模式失败（${reason}${observed}），已中止发送以免误退回普通聊天模式。请切换有头窗口排查页面状态或确认当前账号已开启任务模式。`,
          {
            details: {
              provider: this.id,
              mode: params.mode,
              method: modeSwitch.method,
              observedControls: modeSwitch.observedControls,
            },
          },
        );
      }
      if (params.mode === 'chat' && modeSwitch.method === 'not_verified') {
        throw new WmcError(
          'SUBAGENT_ERROR',
          `切换到 Gemini 对话（Chat）模式失败（已点击「${modeSwitch.matchedLabel ?? '对话'}」但未能确认切换生效），已中止发送。`,
          {
            details: {
              provider: this.id,
              mode: params.mode,
              method: modeSwitch.method,
            },
          },
        );
      }
    }
    const appliedThinkingLevel = params.mode === 'chat' ? params.thinkingLevel : undefined;
    if (params.model !== 'default') {
      await selectModelPreference(page, params.model, appliedThinkingLevel);
    }
    await dismissOverlayBackdrop(page);

    const editor = await findFirstVisibleLocator(page, GEMINI_PROMPT_INPUT_SELECTORS);
    if (editor === null) {
      if (isLoginRedirectUrl(page.url())) {
        throw new WmcError('SUBAGENT_NOT_LOGGED_IN', 'Gemini 网页版登录态已失效，请重新登录。');
      }
      throw new WmcError('SUBAGENT_ERROR', '当前页面未找到 Gemini 输入框，无法发送指令。');
    }

    const baseline = await readLatestResponseSnapshot(page);
    await fillPromptAndSubmit(page, editor, params.prompt, baseline.count);
    const conversationUrl = await waitForConversationUrl(page, CONVERSATION_URL_CAPTURE_TIMEOUT_MS);

    return {
      conversationUrl,
      baselineCount: baseline.count,
      baselineText: baseline.latestText,
      isNewSession: params.isNewSession,
    };
  }

  public async awaitReply(
    page: Page,
    handle: SubmittedPromptHandle,
    params: AwaitReplyParams,
  ): Promise<SendPromptReply> {
    const deadline = Date.now() + params.timeoutMs;
    let autoConfirmedCount = 0;
    let stablePolls = 0;
    let lastObservedText = '';
    let lastReportedUrl = handle.conversationUrl;
    let lastReportedProgress: string | null = null;

    while (Date.now() < deadline) {
      if (isLoginRedirectUrl(page.url())) {
        throw new WmcError(
          'SUBAGENT_NOT_LOGGED_IN',
          '执行任务期间检测到跳转登录页，登录态已过期。',
        );
      }

      if (params.autoConfirmToolDialog) {
        const clickedNow = await clickPendingToolConfirmButtons(page);
        if (clickedNow > 0) {
          autoConfirmedCount += clickedNow;
          stablePolls = 0;
          params.onProgress?.({ autoConfirmedCount });
          // 留足 1200ms 等待权限确认 RPC 消除卡片，避免 500ms 内连点耗尽单按钮点击上限
          await page.waitForTimeout(AUTO_CONFIRM_RPC_SETTLE_WAIT_MS);
          continue;
        }
      }

      const tick = await readGeminiLiveTickSnapshot(page);
      const currentUrl = normalizeConversationUrl(page.url());
      const progressText = tick.progressText;
      if (
        (currentUrl !== null && currentUrl !== lastReportedUrl) ||
        progressText !== lastReportedProgress
      ) {
        if (currentUrl !== null) {
          lastReportedUrl = currentUrl;
        }
        lastReportedProgress = progressText;
        params.onProgress?.({
          conversationUrl: lastReportedUrl,
          progressText,
          autoConfirmedCount,
        });
      }

      const isGenerating = tick.isStopVisible || tick.isBusyVisible;
      const isPermissionCardReply = isToolPermissionPromptText(tick.latestResponseText);
      const hasNewResponse =
        !isPermissionCardReply &&
        hasNewConversationResponse({
          isNewSession: handle.isNewSession,
          responseCount: tick.responseCount,
          baselineCount: handle.baselineCount,
          latestText: tick.latestResponseText,
          baselineText: handle.baselineText,
        });
      const isWaitingPermission = tick.hasPendingConfirm || isPermissionCardReply;

      if (
        hasNewResponse &&
        !isGenerating &&
        !isWaitingPermission &&
        tick.latestResponseText.length > 0
      ) {
        if (tick.latestResponseText === lastObservedText) {
          stablePolls += 1;
        } else {
          lastObservedText = tick.latestResponseText;
          stablePolls = 1;
        }

        if (stablePolls >= DEFAULT_STABLE_POLL_COUNT) {
          return {
            reply: tick.latestResponseText,
            conversationUrl: normalizeConversationUrl(page.url()) ?? lastReportedUrl,
            autoConfirmedCount,
          };
        }
      } else if (isGenerating || isWaitingPermission) {
        stablePolls = 0;
      }

      await page.waitForTimeout(DEFAULT_POLL_INTERVAL_MS);
    }

    throw new WmcError(
      'SUBAGENT_ERROR',
      `等待 Gemini 网页版回复超时（${Math.round(params.timeoutMs / 1000)} 秒），可切换有头窗口检查页面是否出现验证码或确认提示。`,
      {
        statusCode: 408,
        details: {
          provider: this.id,
          mode: params.mode,
          timeoutMs: params.timeoutMs,
          autoConfirmedCount,
        },
      },
    );
  }

  public async sendPromptAndAwaitReply(
    page: Page,
    params: SendPromptParams,
  ): Promise<SendPromptReply> {
    const mode = params.mode ?? 'chat';
    const handle = await this.submitPrompt(page, {
      prompt: params.prompt,
      mode,
      model: params.model ?? 'default',
      thinkingLevel: params.thinkingLevel,
      isNewSession: params.isNewSession ?? false,
    });
    return await this.awaitReply(page, handle, {
      autoConfirmToolDialog: params.autoConfirmToolDialog,
      timeoutMs: params.timeoutMs,
      mode,
      onProgress: params.onProgress,
    });
  }
}
