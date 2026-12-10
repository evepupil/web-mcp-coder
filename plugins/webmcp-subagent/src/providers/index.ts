import { GeminiWebProvider } from './gemini-web/provider.js';
import { ProviderRegistry } from './types.js';

export {
  DEFAULT_INSPECT_MAX_MESSAGES,
  type ExtractedGeminiPageHistory,
  type RawExtractedMessage,
  type SlicedConversationHistory,
  cleanGeminiPageTitle,
  extractGeminiConversationId,
  resolveGeminiConversationUrl,
  sliceConversationMessages,
} from './gemini-web/history-reader.js';
export {
  type ExecutionModeSwitchResult,
  type ModeControlStateSnapshot,
  type ModePairSnapshot,
  didModePairFlipToTarget,
  isModeControlStateActive,
  matchExecutionModeLabel,
  selectExecutionMode,
} from './gemini-web/mode-controls.js';
export { GeminiWebProvider } from './gemini-web/provider.js';
export {
  GEMINI_ACTIVE_BUSY_SELECTORS,
  GEMINI_CONFIRM_EXCLUDED_CLOSEST,
  GEMINI_CONVERSATION_TITLE_SELECTORS,
  GEMINI_DIALOG_CONFIRM_SUBSTRINGS,
  GEMINI_EXECUTION_MODE_SELECTORS,
  GEMINI_INLINE_CONFIRM_EXACT_LABELS,
  GEMINI_LOGIN_INDICATOR_SELECTORS,
  GEMINI_LOGIN_URL_PREFIXES,
  GEMINI_MODEL_MENU_BUTTON_SELECTORS,
  GEMINI_MODEL_OPTION_LABELS,
  GEMINI_PROGRESS_STEP_SELECTORS,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_RESPONSE_BLOCK_SELECTORS,
  GEMINI_SEND_BUTTON_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
  GEMINI_USER_QUERY_SELECTORS,
  GEMINI_USER_QUERY_TEXT_SELECTORS,
} from './gemini-web/selectors.js';
export {
  type AwaitReplyParams,
  type ConversationInspectionSnapshot,
  type InspectConversationOptions,
  type OpenConversationOptions,
  type PromptProgressUpdate,
  ProviderRegistry,
  type SendPromptParams,
  type SendPromptReply,
  type SubagentThinkingLevel,
  type SubmitPromptParams,
  type SubmittedPromptHandle,
  type WebProvider,
} from './types.js';

/**
 * 创建内置默认 Provider 注册表，预注册 Gemini 网页版适配器。
 */
export function createDefaultProviderRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();
  registry.register(new GeminiWebProvider());
  return registry;
}
