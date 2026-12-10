/**
 * Gemini 网页版（gemini.google.com）DOM 选择器集中表。
 * 当 Google 更新前端页面结构时，仅需维护本文件中的候选选择器列表。
 */

export const GEMINI_HOST_SUBSTRING = 'gemini.google.com';

export const GEMINI_LOGIN_URL_PREFIXES: readonly string[] = [
  'https://accounts.google.com/',
  'https://myaccount.google.com/',
];

export const GEMINI_LOGIN_INDICATOR_SELECTORS: readonly string[] = [
  'a[href*="accounts.google.com/ServiceLogin"]',
  'a[href*="accounts.google.com/InteractiveLogin"]',
  'button:text-is("Sign in")',
  'button:text-is("登录")',
  'a:text-is("Sign in")',
  'a:text-is("登录")',
];

export const GEMINI_PROMPT_INPUT_SELECTORS: readonly string[] = [
  'rich-textarea div.ql-editor[contenteditable="true"]',
  'div.ql-editor[contenteditable="true"]',
  'rich-textarea [contenteditable="true"]',
  'div[contenteditable="true"][role="textbox"]',
  'textarea[aria-label*="Enter a prompt"]',
  'textarea[aria-label*="输入提示"]',
];

export const GEMINI_SEND_BUTTON_SELECTORS: readonly string[] = [
  'button[aria-label="发送"]',
  'button[aria-label="Send message"]',
  'button[aria-label="Send"]',
  'button[aria-label="提交"]',
  'button[aria-label="Submit"]',
  'button.send-button',
  'button[data-test-id="send-button"]',
  'button[aria-label="发送消息"]',
  'button[aria-label*="Send"]',
  'button[aria-label*="发送"]',
  'button[aria-label*="提交"]',
];

export const GEMINI_USER_QUERY_SELECTORS: readonly string[] = [
  'user-query',
  '[data-message-author-role="user"]',
];

export const GEMINI_STOP_GENERATING_SELECTORS: readonly string[] = [
  'button[aria-label="Stop response"]',
  'button[aria-label="停止回答"]',
  'button[aria-label="Stop generating"]',
  'button[aria-label*="Stop"]',
  'button[aria-label*="停止"]',
  'button.stop-button',
  '.stop-icon',
];

export const GEMINI_MODEL_RESPONSE_CONTAINER_SELECTORS: readonly string[] = [
  'model-response',
  '[data-message-author-role="model"]',
];

export const GEMINI_RESPONSE_BLOCK_SELECTORS: readonly string[] = [
  'model-response message-content .markdown',
  'model-response .model-response-text',
  'model-response message-content',
  'message-content .markdown',
  '[data-message-author-role="model"]',
];

// 新对话页面的「对话 / 任务（Work）」分段切换按钮选择器与语义标签
export const GEMINI_EXECUTION_MODE_LABELS: Readonly<Record<'chat' | 'task', readonly string[]>> = {
  chat: ['对话', '聊天', 'chat'],
  task: ['任务', '工作', 'task', 'work'],
};

export const GEMINI_EXECUTION_MODE_SELECTORS: Readonly<Record<'chat' | 'task', readonly string[]>> =
  {
    chat: [
      'button.gem-segmented-button-action:text-is("对话")',
      'button.gem-segmented-button-action:text-is("Chat")',
      'button.gem-segmented-button-action:has-text("对话")',
      'button.gem-segmented-button-action:has-text("Chat")',
      '[role="tab"]:has-text("对话")',
      '[role="tab"]:has-text("Chat")',
      '[role="radio"]:has-text("对话")',
      '[role="radio"]:has-text("Chat")',
      'mat-button-toggle button:has-text("对话")',
      'mat-button-toggle button:has-text("Chat")',
    ],
    task: [
      'button.gem-segmented-button-action:text-is("任务")',
      'button.gem-segmented-button-action:text-is("工作")',
      'button.gem-segmented-button-action:text-is("Task")',
      'button.gem-segmented-button-action:text-is("Work")',
      'button.gem-segmented-button-action:has-text("任务")',
      'button.gem-segmented-button-action:has-text("工作")',
      'button.gem-segmented-button-action:has-text("Task")',
      'button.gem-segmented-button-action:has-text("Work")',
      '[role="tab"]:has-text("任务")',
      '[role="tab"]:has-text("工作")',
      '[role="tab"]:has-text("Work")',
      '[role="tab"]:has-text("Task")',
      '[role="radio"]:has-text("任务")',
      '[role="radio"]:has-text("工作")',
      '[role="radio"]:has-text("Work")',
      '[role="radio"]:has-text("Task")',
      'mat-button-toggle button:has-text("任务")',
      'mat-button-toggle button:has-text("工作")',
      'mat-button-toggle button:has-text("Work")',
      'mat-button-toggle button:has-text("Task")',
    ],
  };

export const GEMINI_MODE_SWITCH_EXCLUDED_CLOSEST =
  'bard-sidenav, chat-history, user-query, model-response, .follow-up-button, .remy-plan-pill';

export const GEMINI_MODEL_MENU_BUTTON_SELECTORS: readonly string[] = [
  'button[data-test-id="bard-mode-menu-button"]',
  'bard-mode-switcher button',
];

export const GEMINI_MODEL_OPTION_LABELS: Readonly<
  Record<'auto' | 'hydrogen' | 'neon' | 'carbon', readonly string[]>
> = {
  auto: ['自动', 'Auto'],
  hydrogen: ['4 Hydrogen', 'Hydrogen', '4 氢', '氢'],
  neon: ['4 Neon', 'Neon', '4 霓虹灯', '霓虹灯', '霓虹'],
  carbon: ['4 Carbon', 'Carbon', '4个碳', '碳'],
};

export const GEMINI_MODEL_OPTION_MODE_IDS: Readonly<
  Record<'auto' | 'hydrogen' | 'neon' | 'carbon', string>
> = {
  auto: '1d44b34bcaa1c04d',
  hydrogen: '56fdd199312815e2',
  neon: '797f3d0293f288ad',
  carbon: '95a4c0abcba24364',
};

export const GEMINI_MODEL_MENU_CONTAINER_SELECTORS: readonly string[] = [
  'bard-mode-switcher [role="menuitemradio"]',
  'gem-menu [role="menuitemradio"]',
  '.cdk-overlay-container [role="menuitemradio"]',
  '.cdk-overlay-container [role="menuitem"]',
];

export const GEMINI_THINKING_LEVEL_TRIGGER_SELECTORS: readonly string[] = [
  'gem-menu-item[value="thinking_level"]',
  'bard-mode-switcher [role="menuitem"]:has-text("思维水平")',
  'bard-mode-switcher [role="menuitem"]:has-text("Thinking")',
];

export const GEMINI_THINKING_LEVEL_LABELS: Readonly<
  Record<'low' | 'medium' | 'high', readonly string[]>
> = {
  low: ['低', 'Low'],
  medium: ['中等', 'Medium'],
  high: ['高', 'High'],
};

export const GEMINI_PERIODIC_PICKER_LIST_VIEW_SELECTOR =
  'compact-periodic-picker button.list-view-btn';

export const GEMINI_PERIODIC_PICKER_TILE_SELECTOR = 'compact-periodic-picker button.compact-tile';

export const GEMINI_POPOVER_SHIELD_SELECTOR = '.popover-click-shield';

export const GEMINI_OVERLAY_BACKDROP_SELECTOR =
  '.cdk-overlay-backdrop.cdk-overlay-backdrop-showing';

// 任务模式与深度思考过程中的实时步骤展示节点
export const GEMINI_PROGRESS_STEP_SELECTORS: readonly string[] = [
  'spark-thinking-steps',
  'thinking-overlay',
];

// 正在生成或执行云端任务时的活跃忙碌指示器（不包含完成后常驻的折叠步骤面板与 thinking-overlay）
export const GEMINI_ACTIVE_BUSY_SELECTORS: readonly string[] = [
  'model-response [aria-busy="true"]',
  'spark-thinking-steps mat-progress-bar',
  'spark-thinking-steps mat-progress-spinner',
];

// 对话标题与用户提问正文提取选择器（供只读查看与会话接管使用）
export const GEMINI_CONVERSATION_TITLE_SELECTORS: readonly string[] = [
  '[data-test-id="conversation-title"]',
  'conversation-actions-menu .conversation-title',
  'bard-sidenav .selected .conversation-title',
  'a[aria-current="page"] .conversation-title',
  '.conversation-title',
];

export const GEMINI_USER_QUERY_TEXT_SELECTORS: readonly string[] = [
  '.query-text',
  '.query-text-line',
  '[data-test-id="user-query-content"]',
  'p',
];

// 弹窗内允许自动点击确认的按钮文本片段（用于单次页面内高速扫描）
export const GEMINI_DIALOG_CONFIRM_SUBSTRINGS: readonly string[] = [
  '允许运行',
  '确认运行',
  '始终允许',
  '允许一次',
  '仅允许一次',
  '允许',
  '批准',
  '确认',
  '继续',
  '同意',
  'always allow',
  'allow always',
  'allow once',
  'allow',
  'approve',
  'run',
  'confirm',
  'continue',
  'accept',
  'proceed',
];

// 对话流内联渲染的沙箱权限与执行计划确认按钮精确文本（避免误点「开始使用」「是」等普通按钮）
export const GEMINI_INLINE_CONFIRM_EXACT_LABELS: readonly string[] = [
  '允许运行',
  '确认运行',
  '始终允许',
  '允许一次',
  '仅允许一次',
  '允许',
  '允许访问',
  '授予权限',
  '批准',
  '批准执行',
  '确认执行',
  '开始执行',
  '确认计划',
  '继续执行',
  'always allow',
  'allow always',
  'allow once',
  'allow',
  'approve',
  'run tool',
  'run command',
  'confirm plan',
  'start execution',
  'proceed',
  'confirm',
];

// 自动确认必须跳过的普通交互区域与按钮（如右上角进度抽屉开关 .remy-plan-pill、底部追问卡片 .follow-up-button）
export const GEMINI_CONFIRM_EXCLUDED_CLOSEST =
  '.remy-plan-pill, .follow-up-button, input-area-v2, input-container, user-query, message-actions, bard-sidenav';
