import { type SubagentConversationMessage, type SubagentMessageRole, WmcError } from '@wmc/shared';
import type { Page } from 'playwright-core';
import { GEMINI_WEB_URL } from '../../constants.js';
import {
  GEMINI_CONVERSATION_TITLE_SELECTORS,
  GEMINI_HOST_SUBSTRING,
  GEMINI_RESPONSE_BLOCK_SELECTORS,
  GEMINI_USER_QUERY_TEXT_SELECTORS,
} from './selectors.js';

export const DEFAULT_INSPECT_MAX_MESSAGES = 20;

const CONVERSATION_ID_PATTERN = /^[a-zA-Z0-9_-]{4,128}$/u;
const GEMINI_PATH_PATTERN = /^(?:\/u\/(\d+))?\/app\/([a-zA-Z0-9_-]{4,128})\/?$/u;
const GENERIC_GEMINI_TITLES = new Set(['gemini', 'google gemini', 'bard', 'google bard']);

export interface RawExtractedMessage {
  readonly role: SubagentMessageRole;
  readonly text: string;
}

export interface SlicedConversationHistory {
  readonly messages: readonly SubagentConversationMessage[];
  readonly totalMessages: number;
  readonly truncated: boolean;
  readonly turnCount: number;
  readonly latestReply: string | null;
}

export interface ExtractedGeminiPageHistory {
  readonly title: string | null;
  readonly rawMessages: readonly RawExtractedMessage[];
}

/**
 * 将原始 Gemini 对话编号（如 976752fdcf02a9c1）或完整/多账号网页地址规范化为标准 https://gemini.google.com/... 链接。
 */
export function resolveGeminiConversationUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', '对话编号或网页链接不能为空。');
  }

  if (CONVERSATION_ID_PATTERN.test(trimmed)) {
    return `${GEMINI_WEB_URL}/${trimmed}`;
  }

  const candidateUrl = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.startsWith('/')
      ? `https://${GEMINI_HOST_SUBSTRING}${trimmed}`
      : /^(?:u\/\d+\/)?app\//i.test(trimmed)
        ? `https://${GEMINI_HOST_SUBSTRING}/${trimmed}`
        : null;

  if (candidateUrl === null) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `无效的 Gemini 对话编号或链接: "${trimmed}"（示例: 976752fdcf02a9c1 或 https://gemini.google.com/app/976752fdcf02a9c1）。`,
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    throw new WmcError('INVALID_ARGUMENT', `无法解析 Gemini 对话链接: "${trimmed}"。`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new WmcError('INVALID_ARGUMENT', `不支持的链接协议: "${parsed.protocol}"。`);
  }

  if (parsed.hostname.toLowerCase() !== GEMINI_HOST_SUBSTRING) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `仅支持 ${GEMINI_HOST_SUBSTRING} 域名下的对话链接，收到 "${parsed.hostname}"。`,
    );
  }

  const match = GEMINI_PATH_PATTERN.exec(parsed.pathname);
  if (match === null || match[2] === undefined) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      '链接缺少具体对话编号，请提供形如 https://gemini.google.com/app/<对话编号> 的具体会话地址。',
    );
  }

  const accountSlot = match[1];
  const conversationId = match[2];
  const slotPrefix = accountSlot !== undefined && accountSlot !== '0' ? `/u/${accountSlot}` : '';

  return `https://${GEMINI_HOST_SUBSTRING}${slotPrefix}/app/${conversationId}`;
}

/**
 * 从标准 Gemini 对话链接中提取原始对话编号；主页 /app 返回 null。
 */
export function extractGeminiConversationId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== GEMINI_HOST_SUBSTRING) {
      return null;
    }
    const match = GEMINI_PATH_PATTERN.exec(parsed.pathname);
    return match?.[2] ?? null;
  } catch {
    return null;
  }
}

/**
 * 清理 Gemini 页面标题中的站点前后缀；若仅剩泛称（如 "Google Gemini"）则返回 null 交由上层回退。
 */
export function cleanGeminiPageTitle(rawTitle: string | null | undefined): string | null {
  if (rawTitle === null || rawTitle === undefined) {
    return null;
  }
  const normalized = rawTitle
    .replace(/\s*[-–—|·]\s*(?:Google\s+)?Gemini\s*$/iu, '')
    .replace(/^(?:Google\s+)?Gemini\s*[-–—|·]\s*/iu, '')
    .replace(/\s+/gu, ' ')
    .trim();

  if (normalized.length === 0 || GENERIC_GEMINI_TITLES.has(normalized.toLowerCase())) {
    return null;
  }
  return normalized;
}

/**
 * 整理并按上限裁剪历史问答记录：保留原始顺序索引、计算总轮次并提取最后一条助手回复。
 */
export function sliceConversationMessages(
  rawMessages: readonly RawExtractedMessage[],
  maxMessages = DEFAULT_INSPECT_MAX_MESSAGES,
): SlicedConversationHistory {
  const limit = Math.max(1, Math.min(100, Math.floor(maxMessages)));
  const cleaned: SubagentConversationMessage[] = [];
  let userCount = 0;
  let assistantCount = 0;
  let latestReply: string | null = null;

  for (const item of rawMessages) {
    const text = item.text.trim();
    if (text.length === 0) {
      continue;
    }
    if (item.role === 'user') {
      userCount += 1;
    } else {
      assistantCount += 1;
      latestReply = text;
    }
    cleaned.push({
      index: cleaned.length,
      role: item.role,
      text,
    });
  }

  const totalMessages = cleaned.length;
  const truncated = totalMessages > limit;
  const messages = truncated ? cleaned.slice(totalMessages - limit) : cleaned;

  return {
    messages,
    totalMessages,
    truncated,
    turnCount: Math.max(userCount, assistantCount),
    latestReply,
  };
}

/**
 * 在页面上下文内按真实 DOM 出现顺序单次读取全部问答记录与候选标题（只读操作，零页面副作用）。
 */
export async function readGeminiPageHistory(page: Page): Promise<ExtractedGeminiPageHistory> {
  const result = await page
    .evaluate(
      ({ titleSelectors, userTextSelectors, responseBlockSelectors }) => {
        const readCleanText = (node: Element | null): string => {
          if (node === null) {
            return '';
          }
          const raw =
            node instanceof HTMLElement
              ? node.innerText || node.textContent || ''
              : node.textContent || '';
          return raw.replace(/\r\n/g, '\n').trim();
        };

        const extractUserText = (node: Element): string => {
          for (const selector of userTextSelectors) {
            const inner = node.querySelector(selector);
            const text = readCleanText(inner);
            if (text.length > 0) {
              return text;
            }
          }
          return readCleanText(node);
        };

        const extractAssistantText = (node: Element): string => {
          for (const selector of responseBlockSelectors) {
            const scopedSelector = selector.replace(/^model-response\s+/u, '').trim();
            if (scopedSelector.length === 0) {
              continue;
            }
            const inner = node.querySelector(scopedSelector);
            const text = readCleanText(inner);
            if (text.length > 0) {
              return text;
            }
          }
          return readCleanText(node);
        };

        let rawNodes = Array.from(document.querySelectorAll('user-query, model-response'));
        if (rawNodes.length === 0) {
          rawNodes = Array.from(
            document.querySelectorAll(
              '[data-message-author-role="user"], [data-message-author-role="model"]',
            ),
          );
        }

        // 过滤掉嵌套在已匹配消息节点内部的子元素，防止重复提取同一条消息
        const nodeSet = new Set(rawNodes);
        const topLevelNodes = rawNodes.filter((node) => {
          let parent = node.parentElement;
          while (parent !== null) {
            if (nodeSet.has(parent)) {
              return false;
            }
            parent = parent.parentElement;
          }
          return true;
        });

        const rawMessages: { role: 'user' | 'assistant'; text: string }[] = [];
        for (const node of topLevelNodes) {
          const tag = node.tagName.toLowerCase();
          const authorRole = node.getAttribute('data-message-author-role');
          const isUser = tag === 'user-query' || authorRole === 'user';
          const text = isUser ? extractUserText(node) : extractAssistantText(node);
          if (text.length > 0) {
            rawMessages.push({
              role: isUser ? 'user' : 'assistant',
              text,
            });
          }
        }

        let candidateTitle: string | null = null;
        for (const selector of titleSelectors) {
          const el = document.querySelector(selector);
          const text = readCleanText(el);
          if (text.length > 0) {
            candidateTitle = text;
            break;
          }
        }
        if (candidateTitle === null && typeof document.title === 'string') {
          candidateTitle = document.title;
        }

        return {
          title: candidateTitle,
          rawMessages,
        };
      },
      {
        titleSelectors: GEMINI_CONVERSATION_TITLE_SELECTORS,
        userTextSelectors: GEMINI_USER_QUERY_TEXT_SELECTORS,
        responseBlockSelectors: GEMINI_RESPONSE_BLOCK_SELECTORS,
      },
    )
    .catch(() => ({
      title: null,
      rawMessages: [] as RawExtractedMessage[],
    }));

  return {
    title: cleanGeminiPageTitle(result.title),
    rawMessages: result.rawMessages,
  };
}
