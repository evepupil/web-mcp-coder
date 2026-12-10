export const WEBMCP_SUBAGENT_PLUGIN_ID = 'webmcp-subagent';
export const WEBMCP_SUBAGENT_PLUGIN_VERSION = '0.1.0';

export const GEMINI_WEB_PROVIDER_ID = 'gemini-web';
export const GEMINI_WEB_DISPLAY_NAME = 'Gemini Web';
export const GEMINI_WEB_URL = 'https://gemini.google.com/app';

// 各 Provider 独立的浏览器用户数据目录统一归档在 ~/.web-mcp-coder/profiles/<provider>/
export const PROFILES_DIR_NAME = 'profiles';

// 网页对话自动化轮询与页面等待基线（毫秒）
export const DEFAULT_POLL_INTERVAL_MS = 250;
export const DEFAULT_STABLE_POLL_COUNT = 2;
export const DEFAULT_WARM_POOL_SIZE = 2;
export const MAX_WARM_POOL_TOTAL_PAGES = 7;
export const DEFAULT_TAB_IDLE_RELEASE_MS = 180_000;
export const DEFAULT_EDITOR_READY_TIMEOUT_MS = 20_000;
export const DEFAULT_LOGIN_CHECK_TIMEOUT_MS = 10_000;
export const DEFAULT_NAVIGATION_TIMEOUT_MS = 45_000;
export const DEFAULT_HISTORY_LOAD_TIMEOUT_MS = 8_000;
export const DEFAULT_SEND_BUTTON_WAIT_MS = 4_000;
export const DEFAULT_SUBMIT_CONFIRM_TIMEOUT_MS = 12_000;
export const DEFAULT_SUBMIT_MAX_ATTEMPTS = 3;

export const DEFAULT_VIEWPORT = {
  width: 1280,
  height: 860,
} as const;
