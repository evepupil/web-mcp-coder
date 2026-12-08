import {
  type TunnelMode,
  TunnelModeSchema,
  type TunnelProtocol,
  TunnelProtocolSchema,
  WmcError,
} from '@wmc/shared';
import type { Command } from 'commander';
import type { TunnelConfigPatch, TunnelOverviewResponse } from '../client/index.js';
import { formatKeyValue, printJsonOrText } from '../formatters/output.js';
import { connectDaemon, isJsonOutput, readExplicitBooleanOption } from './context.js';

interface TunnelStartOptions {
  readonly mode?: string | undefined;
}

interface TunnelConfigOptions {
  readonly mode?: string | undefined;
  readonly protocol?: string | undefined;
  readonly token?: string | undefined;
  readonly hostname?: string | undefined;
}

function parseTunnelMode(raw: string): TunnelMode {
  const parsed = TunnelModeSchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new WmcError('INVALID_ARGUMENT', `无效的隧道模式: ${raw}（仅支持 quick 或 named）`);
  }
  return parsed.data;
}

function parseTunnelProtocol(raw: string): TunnelProtocol {
  const parsed = TunnelProtocolSchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new WmcError('INVALID_ARGUMENT', `无效的传输协议: ${raw}（仅支持 http2、quic 或 auto）`);
  }
  return parsed.data;
}

function renderTunnelOverview(data: TunnelOverviewResponse): string {
  const { status, config, endpoints } = data;
  const entries: [string, string][] = [
    ['状态', status.state],
    ['运行模式', status.mode],
    ['公网地址', status.publicUrl ?? '-'],
  ];

  if (endpoints !== undefined) {
    entries.push(['远程 MCP', endpoints.mcpUrl ?? '-']);
    entries.push(['密钥 MCP', endpoints.secretMcpUrl ?? '-']);
    entries.push(['OAuth 元数据', endpoints.oauthMetadataUrl ?? '-']);
    entries.push(['本地直连', endpoints.localMcpUrl]);
  }

  if (config !== undefined) {
    entries.push(['配置模式', config.mode]);
    entries.push(['传输协议', config.protocol]);
    entries.push(['固定域名', config.publicHostname || '-']);
    entries.push(['固定 Token', config.namedToken.length > 0 ? '已配置' : '未配置']);
    entries.push(['自动启动', config.autoStart ? '开启' : '关闭']);
  }

  if (status.cloudflaredVersion !== null) {
    entries.push(['cloudflared', status.cloudflaredVersion]);
  }
  if (status.startedAt !== null) {
    entries.push(['启动时间', status.startedAt]);
  }
  if (status.lastError !== null) {
    entries.push(['最近错误', status.lastError]);
  }

  return formatKeyValue(entries);
}

export function registerTunnelCommand(program: Command): void {
  const tunnel = program.command('tunnel').description('管理 Cloudflare Tunnel 公网隧道');

  tunnel
    .command('status')
    .description('查看隧道运行状态与接入地址')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const overview = await client.getTunnel();

      printJsonOrText(overview, asJson, () => renderTunnelOverview(overview));
    });

  tunnel
    .command('start')
    .description('启动公网隧道')
    .option('--mode <mode>', '隧道模式（quick | named）')
    .action(async (options: TunnelStartOptions, command: Command) => {
      const mode = options.mode !== undefined ? parseTunnelMode(options.mode) : undefined;
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const overview = await client.startTunnel(mode);

      printJsonOrText(overview, asJson, () => renderTunnelOverview(overview));
    });

  tunnel
    .command('stop')
    .description('停止公网隧道')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const overview = await client.stopTunnel();

      printJsonOrText(overview, asJson, () => renderTunnelOverview(overview));
    });

  tunnel
    .command('config')
    .description('更新隧道配置参数')
    .option('--mode <mode>', '默认隧道模式（quick | named）')
    .option('--protocol <protocol>', '传输协议（http2 | quic | auto）')
    .option('--token <token>', '固定域名模式 Cloudflare Tunnel Token')
    .option('--hostname <host>', '固定域名模式公网主机名（如 mcp.example.com）')
    .option('--auto-start', '守护进程启动时自动拉起隧道')
    .option('--no-auto-start', '关闭自动拉起隧道')
    .action(async (options: TunnelConfigOptions, command: Command) => {
      const patch: {
        mode?: TunnelMode;
        protocol?: TunnelProtocol;
        namedToken?: string;
        publicHostname?: string;
        autoStart?: boolean;
      } = {};

      if (options.mode !== undefined) {
        patch.mode = parseTunnelMode(options.mode);
      }
      if (options.protocol !== undefined) {
        patch.protocol = parseTunnelProtocol(options.protocol);
      }
      if (options.token !== undefined) {
        patch.namedToken = options.token;
      }
      if (options.hostname !== undefined) {
        patch.publicHostname = options.hostname;
      }
      const autoStart = readExplicitBooleanOption(command, 'autoStart');
      if (autoStart !== undefined) {
        patch.autoStart = autoStart;
      }

      if (Object.keys(patch).length === 0) {
        throw new WmcError(
          'INVALID_ARGUMENT',
          '请至少指定一个配置项：--mode、--protocol、--token、--hostname、--auto-start/--no-auto-start',
        );
      }

      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const overview = await client.updateTunnel(patch satisfies TunnelConfigPatch);

      printJsonOrText(overview, asJson, () => renderTunnelOverview(overview));
    });
}
