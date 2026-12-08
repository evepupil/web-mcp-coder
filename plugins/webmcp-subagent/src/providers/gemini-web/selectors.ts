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

export const GEMINI_RESPONSE_BLOCK_SELECTORS: readonly string[] = [
  'model-response message-content .markdown',
  'model-response .model-response-text',
  'model-response message-content',
  'message-content .markdown',
  '[data-message-author-role="model"]',
];

// 官方远程 MCP 工具调用确认弹窗按钮选择器：优先限定在对话框/确认容器内，减少误点普通页面按钮风险
export const GEMINI_TOOL_CONFIRM_BUTTON_SELECTORS: readonly string[] = [
  '[role="dialog"] button:has-text("允许运行")',
  '[role="dialog"] button:has-text("确认运行")',
  '[role="dialog"] button:has-text("允许")',
  '[role="dialog"] button:has-text("Allow")',
  '[role="dialog"] button:has-text("Run")',
  '[role="dialog"] button:has-text("Confirm")',
  '[role="alertdialog"] button:has-text("允许运行")',
  '[role="alertdialog"] button:has-text("Allow")',
  '[role="alertdialog"] button:has-text("Run")',
  '[role="alertdialog"] button:has-text("Confirm")',
  'mat-dialog-container button:has-text("允许运行")',
  'mat-dialog-container button:has-text("Allow")',
  'mat-dialog-container button:has-text("Run")',
  'mat-dialog-container button:has-text("Confirm")',
  'button:text-is("允许运行")',
  'button:text-is("确认运行")',
  'button:text-is("始终允许")',
  'button:text-is("Allow once")',
  'button:text-is("Allow always")',
  'button:text-is("Allow")',
  'button:text-is("Run tool")',
  'button:text-is("Confirm")',
];
