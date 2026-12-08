import {
  DEFAULT_BIND_HOST,
  type PublicAuthConfig,
  type TunnelMode,
  type TunnelProtocol,
} from '@wmc/shared';

export interface TunnelAccessEndpoints {
  readonly publicBaseUrl: string | null;
  readonly mcpUrl: string | null;
  readonly secretMcpUrl: string | null;
  readonly oauthMetadataUrl: string | null;
  readonly localMcpUrl: string;
}

/**
 * 构建 cloudflared 启动参数。
 * Quick Tunnel 强制只指向 127.0.0.1:<publicPort>，确保内部控制端口物理隔离；
 * 默认走 http2（TCP 7844），避免代理/虚拟网卡或 UDP 受限网络下 QUIC 长时间超时重试。
 */
export function buildTunnelArgs(
  mode: TunnelMode,
  publicPort: number,
  namedToken: string,
  protocol: TunnelProtocol = 'http2',
): readonly string[] {
  const protocolArgs = protocol === 'auto' ? [] : ['--protocol', protocol];
  if (mode === 'quick') {
    return [
      'tunnel',
      ...protocolArgs,
      '--url',
      `http://${DEFAULT_BIND_HOST}:${publicPort}`,
      '--no-autoupdate',
    ];
  }
  return ['tunnel', ...protocolArgs, '--no-autoupdate', 'run', '--token', namedToken];
}

export function formatUnexpectedExitReason(
  code: number | null,
  signal: NodeJS.Signals | null,
): string {
  if (signal !== null) {
    return `cloudflared 进程因信号 ${signal} 异常退出`;
  }
  return `cloudflared 进程异常退出（exit code: ${code ?? 'unknown'}）`;
}

/**
 * 结合当前隧道公网地址、本地公网端口与鉴权配置，计算一键复制的接入地址集合。
 */
export function buildTunnelAccessEndpoints(params: {
  readonly publicUrl: string | null;
  readonly publicPort: number;
  readonly publicAuth: PublicAuthConfig;
}): TunnelAccessEndpoints {
  const localBaseUrl = `http://${DEFAULT_BIND_HOST}:${params.publicPort}`;
  const publicBaseUrl = params.publicUrl ? params.publicUrl.replace(/\/+$/, '') : null;
  const urlSecret = params.publicAuth.urlSecret.trim();

  return {
    publicBaseUrl,
    mcpUrl: publicBaseUrl !== null ? `${publicBaseUrl}/mcp` : null,
    secretMcpUrl:
      publicBaseUrl !== null && urlSecret.length > 0
        ? `${publicBaseUrl}/mcp/${encodeURIComponent(urlSecret)}`
        : null,
    oauthMetadataUrl:
      publicBaseUrl !== null && params.publicAuth.oauthEnabled
        ? `${publicBaseUrl}/.well-known/oauth-authorization-server`
        : null,
    localMcpUrl: `${localBaseUrl}/mcp`,
  };
}
