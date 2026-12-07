import { GeminiWebProvider } from './gemini-web/provider.js';
import { ProviderRegistry } from './types.js';

export { GeminiWebProvider } from './gemini-web/provider.js';
export {
  GEMINI_LOGIN_INDICATOR_SELECTORS,
  GEMINI_LOGIN_URL_PREFIXES,
  GEMINI_PROMPT_INPUT_SELECTORS,
  GEMINI_RESPONSE_BLOCK_SELECTORS,
  GEMINI_SEND_BUTTON_SELECTORS,
  GEMINI_STOP_GENERATING_SELECTORS,
  GEMINI_TOOL_CONFIRM_BUTTON_SELECTORS,
} from './gemini-web/selectors.js';
export {
  ProviderRegistry,
  type SendPromptParams,
  type SendPromptReply,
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
