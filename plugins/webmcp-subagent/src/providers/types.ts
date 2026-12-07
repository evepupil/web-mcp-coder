import { WmcError } from '@wmc/shared';
import type { Page } from 'playwright-core';

export interface SendPromptParams {
  readonly prompt: string;
  readonly autoConfirmToolDialog: boolean;
  readonly timeoutMs: number;
}

export interface SendPromptReply {
  readonly reply: string;
  readonly conversationUrl: string | null;
  readonly autoConfirmedCount: number;
}

/**
 * 网页 AI 平台统一适配器抽象，隔离不同站点的 DOM 选择器与自动化交互流程。
 * 后续扩展 Google AI Studio、ChatGPT Web、Claude Web 仅需新增实现并注册即可。
 */
export interface WebProvider {
  readonly id: string;
  readonly displayName: string;
  readonly baseUrl: string;
  checkLoggedIn(page: Page): Promise<boolean>;
  openConversation(page: Page, conversationUrl: string | null): Promise<void>;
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
