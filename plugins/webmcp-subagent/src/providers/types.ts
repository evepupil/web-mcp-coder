import {
  type SubagentConversationMessage,
  type SubagentExecutionMode,
  type SubagentModelPreference,
  WmcError,
} from '@wmc/shared';
import type { Page } from 'playwright-core';

export type SubagentThinkingLevel = 'low' | 'medium' | 'high';

export interface PromptProgressUpdate {
  readonly conversationUrl?: string | null | undefined;
  readonly progressText?: string | null | undefined;
  readonly autoConfirmedCount?: number | undefined;
}

export interface SubmitPromptParams {
  readonly prompt: string;
  readonly mode: SubagentExecutionMode;
  readonly model: SubagentModelPreference;
  readonly thinkingLevel?: SubagentThinkingLevel | undefined;
  readonly isNewSession: boolean;
}

export interface SubmittedPromptHandle {
  readonly conversationUrl: string | null;
  readonly baselineCount: number;
  readonly baselineText: string;
  readonly isNewSession: boolean;
}

export interface AwaitReplyParams {
  readonly autoConfirmToolDialog: boolean;
  readonly timeoutMs: number;
  readonly mode: SubagentExecutionMode;
  readonly onProgress?: ((update: PromptProgressUpdate) => void) | undefined;
}

export interface SendPromptParams {
  readonly prompt: string;
  readonly autoConfirmToolDialog: boolean;
  readonly timeoutMs: number;
  readonly mode?: SubagentExecutionMode | undefined;
  readonly model?: SubagentModelPreference | undefined;
  readonly thinkingLevel?: SubagentThinkingLevel | undefined;
  readonly isNewSession?: boolean | undefined;
  readonly onProgress?: ((update: PromptProgressUpdate) => void) | undefined;
}

export interface SendPromptReply {
  readonly reply: string;
  readonly conversationUrl: string | null;
  readonly autoConfirmedCount: number;
}

export interface InspectConversationOptions {
  readonly maxMessages?: number | undefined;
  readonly autoConfirm?: boolean | undefined;
}

export interface OpenConversationOptions {
  readonly forceReload?: boolean | undefined;
}

export interface ConversationInspectionSnapshot {
  readonly conversationUrl: string;
  readonly title: string | null;
  readonly isGenerating: boolean;
  readonly hasPendingConfirm: boolean;
  readonly autoConfirmedCount: number;
  readonly progressText: string | null;
  readonly messages: readonly SubagentConversationMessage[];
  readonly totalMessages: number;
  readonly truncated: boolean;
  readonly turnCount: number;
  readonly latestReply: string | null;
}

/**
 * 网页 AI 平台统一适配器抽象，隔离不同站点的 DOM 选择器与自动化交互流程。
 * 后续扩展 Google AI Studio、ChatGPT Web、Claude Web 仅需新增实现并注册即可。
 */
export interface WebProvider {
  readonly id: string;
  readonly displayName: string;
  readonly baseUrl: string;
  resolveConversationUrl(input: string): string;
  checkLoggedIn(page: Page): Promise<boolean>;
  openConversation(
    page: Page,
    conversationUrl: string | null,
    options?: OpenConversationOptions,
  ): Promise<void>;
  inspectConversation(
    page: Page,
    options?: InspectConversationOptions,
  ): Promise<ConversationInspectionSnapshot>;
  submitPrompt(page: Page, params: SubmitPromptParams): Promise<SubmittedPromptHandle>;
  awaitReply(
    page: Page,
    handle: SubmittedPromptHandle,
    params: AwaitReplyParams,
  ): Promise<SendPromptReply>;
  sendPromptAndAwaitReply(page: Page, params: SendPromptParams): Promise<SendPromptReply>;
}

/**
 * 维护所有已注册网页 AI Provider 的注册表。
 */
export class ProviderRegistry {
  private readonly providers = new Map<string, WebProvider>();

  public register(provider: WebProvider): void {
    const id = provider.id.trim();
    if (id.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', 'Provider ID 不能为空。');
    }
    this.providers.set(id, provider);
  }

  public get(id: string): WebProvider | null {
    return this.providers.get(id) ?? null;
  }

  public has(id: string): boolean {
    return this.providers.has(id);
  }

  public list(): WebProvider[] {
    return [...this.providers.values()];
  }
}
