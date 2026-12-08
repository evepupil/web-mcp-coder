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
  waitForConversationUrl,
  waitForEditorOrLogin,
  waitForExistingConversationHistory,
} from './dom-actions.js';
import {
  readLiveProgressText,
  selectExecutionMode,
  selectModelPreference,
} from './mode-controls.js';
import {
  GEMINI_HOST_SUBSTRING,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
} from './selectors.js';

const CONVERSATION_URL_CAPTURE_TIMEOUT_MS = 4_000;

/**
 * Gemini 网页版（gemini.google.com）子代理 Provider 实现，支持「对话（chat）」与「任务（task / Work 沙箱）」双模式。
 */
export class GeminiWebProvider implements WebProvider {
  public readonly id = GEMINI_WEB_PROVIDER_ID;
  public readonly displayName = GEMINI_WEB_DISPLAY_NAME;
  public readonly baseUrl = GEMINI_WEB_URL;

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

  public async openConversation(page: Page, conversationUrl: string | null): Promise<void> {
    const targetUrl =
      conversationUrl !== null && conversationUrl.trim().length > 0
        ? conversationUrl.trim()
        : this.baseUrl;

    const didNavigate = page.url() !== targetUrl;
    if (didNavigate) {
      await page.goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: DEFAULT_NAVIGATION_TIMEOUT_MS,
      });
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

    if (didNavigate && isSpecificConversationUrl(targetUrl)) {
      await waitForExistingConversationHistory(page, DEFAULT_HISTORY_LOAD_TIMEOUT_MS);
    }
  }

  public async submitPrompt(
    page: Page,
    params: SubmitPromptParams,
  ): Promise<SubmittedPromptHandle> {
    if (params.isNewSession) {
      await selectExecutionMode(page, params.mode);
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
