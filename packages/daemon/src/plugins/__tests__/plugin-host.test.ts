import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type {
  PluginCliCommandDefinition,
  PluginMcpToolDefinition,
  PluginRuntimeContext,
  WmcPlugin,
} from '@wmc/plugin-sdk';
import { type DaemonWsEvent, WmcError } from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ProjectService } from '../../projects/index.js';
import {
  ActivityLogStore,
  ConfigStore,
  DaemonEventBus,
  SessionStore,
  type WmcPaths,
  ensureWmcDirectories,
  openWmcDatabase,
  resolveWmcPaths,
} from '../../storage/index.js';
import {
  TunnelManager,
  type TunnelProcessHandle,
  type TunnelProcessLineListener,
} from '../../tunnel/index.js';
import { PluginHost } from '../plugin-host.js';

interface FakeTunnelController {
  readonly handle: TunnelProcessHandle;
  emitStderr(line: string): void;
}

function createFakeTunnelProcess(): FakeTunnelController {
  const stderrListeners: TunnelProcessLineListener[] = [];
  return {
    handle: {
      onStdoutLine() {},
      onStderrLine(listener) {
        stderrListeners.push(listener);
      },
      onExit() {},
      onError() {},
      kill() {},
    },
    emitStderr(line: string) {
      for (const listener of stderrListeners) {
        listener(line);
      }
    },
  };
}

function createTool(
  name: string,
  target: 'local' | 'remote',
  handler?: (args: Record<string, unknown>, ctx: PluginRuntimeContext) => Promise<unknown>,
): PluginMcpToolDefinition {
  return {
    name,
    description: `工具 ${name}`,
    target,
    inputSchema: {
      query: z.string().optional(),
    },
    handler:
      handler ??
      (async (args) => ({
        tool: name,
        args,
      })),
  };
}

function createCliCommand(name: string): PluginCliCommandDefinition {
  return {
    name,
    description: `命令 ${name}`,
    subcommands: [
      {
        name: 'status',
        description: '查看状态',
        actionEndpoint: `/api/plugins/${name}/status`,
        method: 'GET',
      },
    ],
  };
}

describe('PluginHost', () => {
  let tempDir = '';
  let paths: WmcPaths;
  let db: DatabaseSync | null = null;
  let configStore: ConfigStore;
  let activityLogStore: ActivityLogStore;
  let sessionStore: SessionStore;
  let eventBus: DaemonEventBus;
  let projectService: ProjectService;
  let fakeTunnel: FakeTunnelController;
  let tunnelManager: TunnelManager;
  let host: PluginHost;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-plugin-host-'));
    paths = resolveWmcPaths(tempDir);
    await ensureWmcDirectories(paths);

    configStore = new ConfigStore(paths.configFile);
    await configStore.load();

    db = openWmcDatabase(paths.sqliteFile);
    activityLogStore = new ActivityLogStore(db);
    sessionStore = new SessionStore(db);
    eventBus = new DaemonEventBus();
    projectService = new ProjectService(configStore, eventBus);

    fakeTunnel = createFakeTunnelProcess();
    tunnelManager = new TunnelManager({
      configStore,
      eventBus,
      binDir: paths.binDir,
      locateBinary: async () => ({ path: '/fake/cloudflared', version: '2026.1.0' }),
      spawner: () => fakeTunnel.handle,
    });

    host = new PluginHost({
      paths,
      configStore,
      projectService,
      activityLogStore,
      sessionStore,
      tunnelManager,
      eventBus,
    });
  });

  afterEach(async () => {
    await host.disposeAll();
    await tunnelManager.stop();
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('支持注册多个插件并分别聚合本地/远端 MCP 工具、CLI 命令与摘要信息', async () => {
    const pluginAlpha: WmcPlugin = {
      manifest: {
        id: 'alpha',
        name: 'Alpha Plugin',
        version: '1.0.0',
        description: '本地主控插件',
        defaultSettings: { windowMode: 'headless', retries: 2 },
      },
      setup(registry) {
        registry.registerMcpTool(createTool('subagent_run', 'local'));
        registry.registerMcpTool(createTool('alpha_remote_helper', 'remote'));
        registry.registerCliCommand(createCliCommand('subagent'));
        registry.registerPanel(async () => ({
          pluginId: 'alpha',
          metrics: [{ label: '状态', value: '就绪', tone: 'success' }],
          controls: [],
          actions: [],
        }));
      },
    };

    const pluginBeta: WmcPlugin = {
      manifest: {
        id: 'beta',
        name: 'Beta Plugin',
        version: '0.2.0',
        description: '远端扩展插件',
      },
      setup(registry) {
        registry.registerMcpTool(createTool('beta_remote_tool', 'remote'));
        registry.registerCliCommand(createCliCommand('beta'));
      },
    };

    await host.registerPlugin(pluginAlpha);
    await host.registerPlugin(pluginBeta);

    expect(host.listSummaries()).toEqual([
      {
        id: 'alpha',
        name: 'Alpha Plugin',
        version: '1.0.0',
        description: '本地主控插件',
        enabled: true,
        mcpTools: ['subagent_run', 'alpha_remote_helper'],
        cliCommands: ['subagent'],
        hasPanel: true,
      },
      {
        id: 'beta',
        name: 'Beta Plugin',
        version: '0.2.0',
        description: '远端扩展插件',
        enabled: true,
        mcpTools: ['beta_remote_tool'],
        cliCommands: ['beta'],
        hasPanel: false,
      },
    ]);

    expect(host.getLocalMcpTools().map((item) => `${item.pluginId}:${item.tool.name}`)).toEqual([
      'alpha:subagent_run',
    ]);
    expect(host.getRemoteMcpTools().map((item) => `${item.pluginId}:${item.tool.name}`)).toEqual([
      'alpha:alpha_remote_helper',
      'beta:beta_remote_tool',
    ]);
    expect(host.getCliCommands().map((item) => `${item.pluginId}:${item.command.name}`)).toEqual([
      'alpha:subagent',
      'beta:beta',
    ]);

    // 默认配置应写入 configStore
    expect(configStore.get().plugins.alpha).toEqual({
      enabled: true,
      settings: { windowMode: 'headless', retries: 2 },
    });
  });

  it('拒绝重复插件 ID 与跨插件同目标 MCP 工具名冲突，且失败时清理资源与配置', async () => {
    const firstPlugin: WmcPlugin = {
      manifest: {
        id: 'core-subagent',
        name: 'Core Subagent',
        version: '1.0.0',
        description: '核心插件',
      },
      setup(registry) {
        registry.registerMcpTool(createTool('subagent_run', 'local'));
      },
    };

    await host.registerPlugin(firstPlugin);

    // 重复插件 ID
    await expect(host.registerPlugin(firstPlugin)).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PLUGIN_ERROR',
    });

    // 跨插件同目标 MCP 工具冲突，同时校验失败后会触发 dispose 且不污染配置与记录
    const disposeColliding = vi.fn();
    const collidingPlugin: WmcPlugin = {
      manifest: {
        id: 'colliding-plugin',
        name: 'Colliding Plugin',
        version: '1.0.0',
        description: '冲突插件',
        defaultSettings: { flag: true },
      },
      setup(registry) {
        registry.registerMcpTool(createTool('subagent_run', 'local'));
      },
      dispose: disposeColliding,
    };

    await expect(host.registerPlugin(collidingPlugin)).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PLUGIN_ERROR',
    });

    expect(disposeColliding).toHaveBeenCalledTimes(1);
    expect(host.hasPlugin('colliding-plugin')).toBe(false);
    expect(configStore.get().plugins['colliding-plugin']).toBeUndefined();
  });

  it('停用插件隐藏工具与 CLI 命令并阻断动作分发，重新启用后立即恢复', async () => {
    const events: DaemonWsEvent[] = [];
    eventBus.subscribe((event) => {
      events.push(event);
    });

    const plugin: WmcPlugin = {
      manifest: {
        id: 'toggle-demo',
        name: 'Toggle Demo',
        version: '1.0.0',
        description: '启停测试插件',
      },
      setup(registry) {
        registry.registerMcpTool(createTool('demo_local', 'local'));
        registry.registerMcpTool(createTool('demo_remote', 'remote'));
        registry.registerCliCommand(createCliCommand('demo'));
        registry.registerSubSkill({
          id: 'toggle-guide',
          title: 'Toggle Guide',
          summary: 'Demo plugin sub-skill',
          content: '# Toggle Guide\n',
        });
        registry.registerActionHandler(async (actionId, payload) => ({
          actionId,
          echo: payload.value ?? null,
        }));
      },
    };

    await host.registerPlugin(plugin);
    expect(host.isPluginEnabled('toggle-demo')).toBe(true);
    expect(host.isPluginEnabled('missing-plugin')).toBe(false);
    expect(host.getSubSkills().map((item) => item.subSkill.id)).toEqual(['toggle-guide']);

    const disabledSummary = await host.setPluginEnabled('toggle-demo', false);
    expect(disabledSummary.enabled).toBe(false);
    expect(host.isPluginEnabled('toggle-demo')).toBe(false);
    expect(host.getLocalMcpTools()).toEqual([]);
    expect(host.getRemoteMcpTools()).toEqual([]);
    expect(host.getCliCommands()).toEqual([]);
    expect(host.getSubSkills()).toEqual([]);

    await expect(host.invokeAction('toggle-demo', 'ping', { value: 1 })).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PLUGIN_ERROR',
    });

    const enabledSummary = await host.setPluginEnabled('toggle-demo', true);
    expect(enabledSummary.enabled).toBe(true);
    expect(host.getLocalMcpTools()).toHaveLength(1);
    expect(host.getRemoteMcpTools()).toHaveLength(1);
    expect(host.getCliCommands()).toHaveLength(1);

    const actionResult = await host.invokeAction('toggle-demo', 'ping', { value: 'ok' });
    expect(actionResult).toEqual({ actionId: 'ping', echo: 'ok' });

    const pluginEvents = events.filter((event) => event.type === 'plugin_updated');
    expect(pluginEvents).toHaveLength(2);
    expect(pluginEvents.map((event) => event.data.pluginId)).toEqual([
      'toggle-demo',
      'toggle-demo',
    ]);
  });

  it('持久化并合并默认与增量插件设置，重开 ConfigStore 后保持一致', async () => {
    // 预置历史配置（含停用状态与部分自定义项），注册时不应被默认配置覆盖
    await configStore.update((draft) => {
      draft.plugins['settings-demo'] = {
        enabled: false,
        settings: { windowMode: 'headed' },
      };
    });

    const plugin: WmcPlugin = {
      manifest: {
        id: 'settings-demo',
        name: 'Settings Demo',
        version: '1.0.0',
        description: '设置合并测试插件',
        defaultSettings: {
          windowMode: 'headless',
          idleTimeoutMs: 300_000,
          autoConfirm: true,
        },
      },
      setup() {},
    };

    await host.registerPlugin(plugin);
    expect(host.isPluginEnabled('settings-demo')).toBe(false);
    expect(host.getPluginSettings('settings-demo')).toEqual({
      windowMode: 'headed',
      idleTimeoutMs: 300_000,
      autoConfirm: true,
    });

    // 通过宿主更新局部补丁
    const afterHostUpdate = await host.updatePluginSettings('settings-demo', {
      autoConfirm: false,
    });
    expect(afterHostUpdate).toEqual({
      windowMode: 'headed',
      idleTimeoutMs: 300_000,
      autoConfirm: false,
    });

    // 通过隔离运行时上下文更新另一字段并读取
    const ctx = host.getPluginContext('settings-demo');
    await ctx.updateSettings({ idleTimeoutMs: 600_000 });
    const ctxSettings = await ctx.getSettings<{
      windowMode: string;
      idleTimeoutMs: number;
      autoConfirm: boolean;
    }>();
    expect(ctxSettings).toEqual({
      windowMode: 'headed',
      idleTimeoutMs: 600_000,
      autoConfirm: false,
    });

    // 重新从磁盘加载配置文件验证持久化
    const reloaded = new ConfigStore(paths.configFile);
    const reloadedConfig = await reloaded.load();
    expect(reloadedConfig.plugins['settings-demo']).toEqual({
      enabled: false,
      settings: {
        windowMode: 'headed',
        idleTimeoutMs: 600_000,
        autoConfirm: false,
      },
    });
  });

  it('支持面板快照校验、动作分发与运行时上下文端口委托', async () => {
    const repoDir = join(tempDir, 'sample-repo');
    await mkdir(repoDir, { recursive: true });
    await projectService.create({ alias: 'sample', rootPath: repoDir, description: '示例仓库' });

    const observedEvents: DaemonWsEvent[] = [];
    eventBus.subscribe((event) => {
      observedEvents.push(event);
    });

    const richPlugin: WmcPlugin = {
      manifest: {
        id: 'rich-plugin',
        name: 'Rich Plugin',
        version: '1.0.0',
        description: '完整面板与动作测试',
        defaultSettings: { mode: 'headless' },
      },
      setup(registry) {
        registry.registerPanel(async (ctx) => {
          const settings = await ctx.getSettings<{ mode: string }>();
          const projects = await ctx.listProjects();
          return {
            pluginId: 'rich-plugin',
            metrics: [
              { label: '模式', value: settings.mode },
              { label: '项目数', value: String(projects.length) },
            ],
            controls: [
              {
                type: 'toggle',
                key: 'autoConfirm',
                label: '自动确认',
                value: true,
              },
            ],
            actions: [{ id: 'sync_now', label: '立即同步', variant: 'primary' }],
          };
        });
        registry.registerActionHandler(async (actionId, payload, ctx) => {
          if (actionId === 'domain_error') {
            throw new WmcError('SUBAGENT_NOT_LOGGED_IN', '尚未登录网页端');
          }
          const project = await ctx.getProject(String(payload.project ?? ''));
          return { actionId, projectAlias: project?.alias ?? null };
        });
      },
    };

    const plainPlugin: WmcPlugin = {
      manifest: {
        id: 'plain-plugin',
        name: 'Plain Plugin',
        version: '1.0.0',
        description: '无面板与动作处理器',
      },
      setup() {},
    };

    await host.registerPlugin(richPlugin);
    await host.registerPlugin(plainPlugin);

    // 面板快照与空面板
    const snapshot = await host.getPanelSnapshot('rich-plugin');
    expect(snapshot?.pluginId).toBe('rich-plugin');
    expect(snapshot?.metrics).toEqual([
      { label: '模式', value: 'headless' },
      { label: '项目数', value: '1' },
    ]);
    expect(await host.getPanelSnapshot('plain-plugin')).toBeNull();

    // 动作分发及错误边界
    expect(await host.invokeAction('rich-plugin', 'sync_now', { project: 'sample' })).toEqual({
      actionId: 'sync_now',
      projectAlias: 'sample',
    });
    await expect(host.invokeAction('rich-plugin', 'domain_error', {})).rejects.toMatchObject({
      name: 'WmcError',
      code: 'SUBAGENT_NOT_LOGGED_IN',
    });
    await expect(host.invokeAction('plain-plugin', 'any', {})).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PLUGIN_ERROR',
    });
    await expect(host.invokeAction('non-existent', 'any', {})).rejects.toMatchObject({
      name: 'WmcError',
      code: 'PLUGIN_ERROR',
    });

    // 运行时上下文端口：homeDir、公网隧道端点、活动日志读写与会话仓储
    const ctx = host.getPluginContext('rich-plugin');
    expect(ctx.homeDir).toBe(paths.homeDir);

    const stoppedEndpoint = await ctx.getPublicMcpEndpoint();
    expect(stoppedEndpoint).toEqual({
      publicUrl: null,
      mcpUrl: null,
      localPort: configStore.get().publicPort,
      tunnelRunning: false,
    });

    await tunnelManager.start('quick');
    fakeTunnel.emitStderr('https://plugin-demo.trycloudflare.com');
    fakeTunnel.emitStderr('2026-12-08T06:20:00Z INF Registered tunnel connection connIndex=0');
    const runningEndpoint = await ctx.getPublicMcpEndpoint();
    expect(runningEndpoint).toEqual({
      publicUrl: 'https://plugin-demo.trycloudflare.com',
      mcpUrl: 'https://plugin-demo.trycloudflare.com/mcp',
      localPort: configStore.get().publicPort,
      tunnelRunning: true,
    });

    const recorded = await ctx.recordActivityLog({
      source: 'subagent',
      projectAlias: 'sample',
      toolName: 'subagent_run',
      targetSummary: 'sample',
      argsJson: '{}',
      resultSummary: '执行完成',
      durationMs: 42,
      status: 'success',
    });
    const logs = await ctx.queryActivityLogs({ projectAlias: 'sample' });
    expect(logs.map((entry) => entry.id)).toEqual([recorded.id]);
    expect(observedEvents.some((event) => event.type === 'activity_log')).toBe(true);

    const createdSession = await ctx.sessions.create({
      sessionId: 'sess_plugin_ctx',
      provider: 'gemini-web',
      projectAlias: 'sample',
      conversationUrl: null,
      title: '插件上下文测试',
      status: 'idle',
      turnCount: 0,
      createdAt: '2026-12-07T10:00:00.000Z',
      lastActiveAt: '2026-12-07T10:00:00.000Z',
      lastError: null,
    });
    expect((await ctx.sessions.get(createdSession.sessionId))?.sessionId).toBe('sess_plugin_ctx');

    ctx.emitEvent({ type: 'heartbeat', timestamp: '2026-12-07T10:00:00.000Z' });
    expect(observedEvents.some((event) => event.type === 'heartbeat')).toBe(true);
  });

  it('disposeAll 按逆序安全释放全部已注册插件，隔离单个插件销毁异常且支持幂等调用', async () => {
    const disposeOrder: string[] = [];

    const pluginOne: WmcPlugin = {
      manifest: {
        id: 'p1',
        name: 'P1',
        version: '1.0.0',
        description: '插件 1',
      },
      setup() {},
      async dispose() {
        disposeOrder.push('p1');
      },
    };

    const pluginTwo: WmcPlugin = {
      manifest: {
        id: 'p2',
        name: 'P2',
        version: '1.0.0',
        description: '销毁时抛错的插件 2',
      },
      setup() {},
      async dispose() {
        disposeOrder.push('p2');
        throw new Error('dispose boom');
      },
    };

    const pluginThree: WmcPlugin = {
      manifest: {
        id: 'p3',
        name: 'P3',
        version: '1.0.0',
        description: '无 dispose 回调的插件 3',
      },
      setup() {},
    };

    await host.registerPlugin(pluginOne);
    await host.registerPlugin(pluginTwo);
    await host.registerPlugin(pluginThree);

    await expect(host.disposeAll()).resolves.toBeUndefined();
    expect(disposeOrder).toEqual(['p2', 'p1']);
    expect(host.listSummaries()).toEqual([]);

    // 重复调用 disposeAll 不应重复触发 dispose
    await host.disposeAll();
    expect(disposeOrder).toEqual(['p2', 'p1']);
  });
});
