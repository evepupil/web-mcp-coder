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
const POST_CONFIRM_SETTLE_WAIT_MS = 500;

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
        await page.waitForTimeout(POST_CONFIRM_SETTLE_WAIT_MS);
      }
    }

    const [isStopVisible, isBusyVisible, hasPendingConfirm, progressText, pageHistory] =
      await Promise.all([
        isAnySelectorVisible(page, GEMINI_STOP_GENERATING_SELECTORS),
        isAnySelectorVisible(page, GEMINI_ACTIVE_BUSY_SELECTORS),
        hasPendingToolConfirmDialog(page),
        readLiveProgressText(page),
        readGeminiPageHistory(page),
      ]);

    const maxMessages = options?.maxMessages ?? DEFAULT_INSPECT_MAX_MESSAGES;
    const sliced = sliceConversationMessages(pageHistory.rawMessages, maxMessages);
    const liveUrl = normalizeConversationUrl(page.url()) ?? page.url();

    return {
      conversationUrl: liveUrl,
      title: pageHistory.title,
      isGenerating: isStopVisible || isBusyVisible,
      hasPendingConfirm,
      autoConfirmedCount,
      progressText,
      messages: sliced.messages,
      totalMessages: sliced.totalMessages,
      truncated: sliced.truncated,
      turnCount: sliced.turnCount,
      latestReply: sliced.latestReply,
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
    if (params.model !== 'default') {
      await selectModelPreference(page, params.model);
    }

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
          await page.waitForTimeout(DEFAULT_POLL_INTERVAL_MS);
          continue;
        }
      }

      const currentUrl = normalizeConversationUrl(page.url());
      const progressText = await readLiveProgressText(page);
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

      const isGenerating = await isAnySelectorVisible(page, GEMINI_STOP_GENERATING_SELECTORS);
      const hasPendingConfirm = await hasPendingToolConfirmDialog(page);
      const snapshot = await readLatestResponseSnapshot(page);

      const hasNewResponse =
        snapshot.count > handle.baselineCount ||
        (snapshot.count > 0 &&
          snapshot.latestText.length > 0 &&
          snapshot.latestText !== handle.baselineText);

      if (hasNewResponse && !isGenerating && !hasPendingConfirm && snapshot.latestText.length > 0) {
        if (snapshot.latestText === lastObservedText) {
          stablePolls += 1;
        } else {
          lastObservedText = snapshot.latestText;
          stablePolls = 1;
        }

        if (stablePolls >= DEFAULT_STABLE_POLL_COUNT) {
          return {
            reply: snapshot.latestText,
            conversationUrl: normalizeConversationUrl(page.url()) ?? lastReportedUrl,
            autoConfirmedCount,
          };
        }
      } else if (isGenerating || hasPendingConfirm) {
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
