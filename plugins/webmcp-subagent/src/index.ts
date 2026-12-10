import type { WmcPlugin } from '@wmc/plugin-sdk';
import { DEFAULT_SUBAGENT_CONFIG } from '@wmc/shared';
import { createSubagentCliCommand } from './cli/commands.js';
import { WEBMCP_SUBAGENT_PLUGIN_ID, WEBMCP_SUBAGENT_PLUGIN_VERSION } from './constants.js';
import { createSubagentMcpTools } from './mcp/tools.js';
import { type ProviderRegistry, createDefaultProviderRegistry } from './providers/index.js';
import { SubagentService } from './sessions/subagent-service.js';
import { createSubagentSubSkill } from './skill/sub-skill.js';
import { createSubagentActionHandler, createSubagentPanelProvider } from './ui/panel.js';

export {
  type BrowserChannel,
  type CleanLoginLaunchOptions,
  type CleanLoginLaunchResult,
  type DetectedBrowser,
  type LaunchBrowserSessionOptions,
  ManagedBrowserPool,
  type ManagedBrowserPoolOptions,
  ManagedBrowserSession,
  type OpenHeadedUrlParams,
  launchCleanLoginBrowser,
  locateRealBrowser,
} from './browser/index.js';
export {
  GEMINI_WEB_DISPLAY_NAME,
  GEMINI_WEB_PROVIDER_ID,
  GEMINI_WEB_URL,
  WEBMCP_SUBAGENT_PLUGIN_ID,
  WEBMCP_SUBAGENT_PLUGIN_VERSION,
} from './constants.js';
export {
  GeminiWebProvider,
  ProviderRegistry,
  type SendPromptParams,
  type SendPromptReply,
  type WebProvider,
  createDefaultProviderRegistry,
} from './providers/index.js';
export {
  type BuildSubagentPromptParams,
  type CompactSubagentPollResult,
  type CompactSubagentSessionItem,
  type CompactSubagentSessionListResponse,
  DEFAULT_LIST_SESSIONS_LIMIT,
  DEFAULT_POLL_MAX_REPLY_CHARS,
  IdleEvictionTracker,
  type IdleEvictionTrackerOptions,
  LIST_REPLY_PREVIEW_MAX_CHARS,
  type LoginProviderResult,
  MAX_LIST_SESSIONS_LIMIT,
  type OpenSessionHeadedResult,
  ROLLOVER_CUMULATIVE_CHARS_THRESHOLD,
  ROLLOVER_TURN_THRESHOLD,
  SessionTaskQueue,
  SubagentService,
  type SubagentServiceOptions,
  type TrackedIdleEntry,
  buildSessionTitle,
  buildSubagentPrompt,
  truncateWaitReply,
} from './sessions/index.js';
export {
  WEBMCP_SUBAGENT_SUB_SKILL_ID,
  WEBMCP_SUBAGENT_SUB_SKILL_MD,
  createSubagentSubSkill,
} from './skill/sub-skill.js';

export interface CreateWebMcpSubagentPluginOptions {
  readonly providers?: ProviderRegistry | undefined;
}

/**
 * 创建内置核心插件 `webmcp-subagent`，统一注册本地主控 MCP 工具、CLI 子命令与声明式桌面面板。
 */
export function createWebMcpSubagentPlugin(options?: CreateWebMcpSubagentPluginOptions): WmcPlugin {
  let service: SubagentService | null = null;

  return {
    manifest: {
      id: WEBMCP_SUBAGENT_PLUGIN_ID,
      name: 'WebMCP 子代理',
      version: WEBMCP_SUBAGENT_PLUGIN_VERSION,
      description: '通过受控浏览器调度 Gemini 等网页 AI 执行项目编程任务并复用会话上下文',
      defaultSettings: { ...DEFAULT_SUBAGENT_CONFIG },
    },
    setup(registry, ctx) {
      const providers = options?.providers ?? createDefaultProviderRegistry();
      const instance = new SubagentService({ ctx, providers });
      service = instance;

      for (const tool of createSubagentMcpTools(instance)) {
        registry.registerMcpTool(tool);
      }
      registry.registerCliCommand(createSubagentCliCommand());
      registry.registerPanel(createSubagentPanelProvider(instance));
      registry.registerActionHandler(createSubagentActionHandler(instance));
      registry.registerSubSkill(createSubagentSubSkill());
    },
    async dispose() {
      if (service !== null) {
        const current = service;
        service = null;
        await current.dispose();
      }
    },
  };
}
