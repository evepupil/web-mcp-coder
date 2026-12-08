import { GeminiWebProvider } from './gemini-web/provider.js';
import { ProviderRegistry } from './types.js';

export { GeminiWebProvider } from './gemini-web/provider.js';
export {
  GEMINI_CONFIRM_EXCLUDED_CLOSEST,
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
} from './gemini-web/selectors.js';
export {
  type AwaitReplyParams,
  type PromptProgressUpdate,
  ProviderRegistry,
  type SendPromptParams,
  type SendPromptReply,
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
