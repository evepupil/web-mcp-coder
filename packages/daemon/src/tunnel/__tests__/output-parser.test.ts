import { describe, expect, it } from 'vitest';
import { buildTunnelArgs } from '../endpoints.js';
import {
  detectTunnelConnectionReady,
  extractQuickTunnelUrl,
  extractTunnelError,
  extractTunnelStartupWarning,
  normalizePublicBaseUrl,
} from '../output-parser.js';

describe('tunnel output-parser', () => {
  describe('extractQuickTunnelUrl', () => {
    it('从标准 Quick Tunnel ASCII 横幅日志中提取公网地址', () => {
      const bannerLine =
        '2026-12-07T09:12:34Z INF |  https://gentle-river-4291.trycloudflare.com                       |';
      expect(extractQuickTunnelUrl(bannerLine)).toBe('https://gentle-river-4291.trycloudflare.com');
    });

    it('剥离 ANSI 颜色码、尾部斜杠并规范化为小写域名', () => {
      const coloredLine = '\u001b[32mhttps://Bright-Cloud-88.trycloudflare.com/\u001b[0m';
      expect(extractQuickTunnelUrl(coloredLine)).toBe('https://bright-cloud-88.trycloudflare.com');
    });

    it('支持从 JSON 格式日志中提取临时域名', () => {
      const jsonLine = JSON.stringify({
        level: 'info',
        message: 'Your quick Tunnel has been created: https://rapid-leaf-7.trycloudflare.com',
      });
      expect(extractQuickTunnelUrl(jsonLine)).toBe('https://rapid-leaf-7.trycloudflare.com');
    });

    it('忽略 Cloudflare 申请接口域名 api.trycloudflare.com 及非法的域名变形', () => {
      expect(
        extractQuickTunnelUrl(
          '2026-12-07T09:12:34Z ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": i/o timeout',
        ),
      ).toBeNull();
      expect(extractQuickTunnelUrl('Visit https://api.trycloudflare.com for details')).toBeNull();
      expect(
        extractQuickTunnelUrl('Fake host https://spoof.trycloudflare.com.attacker.test'),
      ).toBeNull();
      expect(extractQuickTunnelUrl('Insecure http://plain-http.trycloudflare.com')).toBeNull();
      expect(
        extractQuickTunnelUrl(
          '2026-12-07T09:12:34Z INF Requesting new quick Tunnel on trycloudflare.com...',
        ),
      ).toBeNull();
    });
  });

  describe('detectTunnelConnectionReady', () => {
    it('识别现代与旧版 cloudflared 边缘连接注册日志', () => {
      expect(
        detectTunnelConnectionReady(
          '2026-12-07T09:12:35Z INF Registered tunnel connection connIndex=0 connection=5f9d2a1b-1234-4567-89ab-cdef01234567 event=0 ip=198.41.200.13 location=sin01 protocol=quic',
        ),
      ).toBe(true);
      expect(
        detectTunnelConnectionReady(
          '2026-12-07T09:12:36Z INF Connection 5f9d2a1b-1234-4567-89ab-cdef01234567 registered with protocol: http2',
        ),
      ).toBe(true);
      expect(
        detectTunnelConnectionReady(
          '\u001b[36m{"level":"info","connIndex":1,"message":"Registered tunnel connection"}\u001b[0m',
        ),
      ).toBe(true);
    });

    it('拒绝未注册、注销或断开连接的日志行', () => {
      expect(
        detectTunnelConnectionReady(
          '2026-12-07T09:12:37Z INF Unregistered tunnel connection connIndex=0',
        ),
      ).toBe(false);
      expect(
        detectTunnelConnectionReady(
          '2026-12-07T09:12:37Z ERR Failed to register tunnel connection connIndex=0',
        ),
      ).toBe(false);
      expect(
        detectTunnelConnectionReady(
          '2026-12-07T09:12:37Z WRN Connection abc-123 is not registered yet',
        ),
      ).toBe(false);
      expect(detectTunnelConnectionReady('2026-12-07T09:12:37Z INF Connection closed')).toBe(false);
      expect(detectTunnelConnectionReady('   ')).toBe(false);
    });
  });

  describe('extractTunnelError', () => {
    it('识别 Token 无效、鉴权失败与隧道启动失败等致命错误', () => {
      expect(
        extractTunnelError('2026-12-07T09:12:38Z ERR Provided Tunnel token is not valid.'),
      ).toBe('Provided Tunnel token is not valid.');

      expect(
        extractTunnelError('2026-12-07T09:12:38Z ERR Unauthorized: Failed to get tunnel'),
      ).toBe('Unauthorized: Failed to get tunnel');

      expect(
        extractTunnelError('2026-12-07T09:12:38Z FTL Failed to run tunnel: invalid credentials'),
      ).toBe('Failed to run tunnel: invalid credentials');

      expect(
        extractTunnelError(
          '2026-12-07T09:12:38Z ERR failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: no such host',
        ),
      ).toBe(
        'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: no such host',
      );

      expect(
        extractTunnelError(
          '2026-12-08T06:24:30Z ERR Error unmarshaling QuickTunnel response: error code: 1015 status_code="429 Too Many Requests"',
        ),
      ).toContain('429 Too Many Requests');

      expect(extractTunnelError('failed to parse quick Tunnel ID: invalid UUID length: 0')).toBe(
        'failed to parse quick Tunnel ID: invalid UUID length: 0',
      );
    });

    it('支持解析 JSON 格式的 fatal 或致命错误日志', () => {
      const fatalJson = JSON.stringify({
        level: 'fatal',
        message: 'Failed to run tunnel',
        error: 'invalid tunnel token',
      });
      expect(extractTunnelError(fatalJson)).toBe('Failed to run tunnel: invalid tunnel token');
    });

    it('忽略普通信息、配置路径警告与瞬态网络重试日志', () => {
      expect(
        extractTunnelError(
          '2026-12-07T09:12:34Z WRN Cannot determine default configuration path. No file [config.yml config.yaml] in [~/.cloudflared]',
        ),
      ).toBeNull();
      expect(
        extractTunnelError(
          '2026-12-07T09:12:35Z INF Registered tunnel connection connIndex=0 location=hkg01',
        ),
      ).toBeNull();
      expect(
        extractTunnelError('2026-12-07T09:12:36Z ERR Failed to serve quic connection'),
      ).toBeNull();
      expect(extractTunnelError('')).toBeNull();
    });
  });

  describe('normalizePublicBaseUrl', () => {
    it('规范化裸域名、带协议地址及尾部斜杠为 https 基准地址', () => {
      expect(normalizePublicBaseUrl('mcp.example.com')).toBe('https://mcp.example.com');
      expect(normalizePublicBaseUrl('  https://MCP.Example.com///  ')).toBe(
        'https://mcp.example.com',
      );
      expect(normalizePublicBaseUrl('http://mcp.example.com/custom/')).toBe(
        'https://mcp.example.com/custom',
      );
    });

    it('空字符串或非法主机名返回 null', () => {
      expect(normalizePublicBaseUrl('')).toBeNull();
      expect(normalizePublicBaseUrl('   ')).toBeNull();
      expect(normalizePublicBaseUrl('not a valid host name')).toBeNull();
    });
  });

  describe('extractTunnelStartupWarning', () => {
    it('识别 QUIC (UDP) 建连超时并给出 http2 切换建议', () => {
      const warning = extractTunnelStartupWarning(
        '2026-12-08T14:28:30Z ERR Failed to dial a quic connection error="failed to dial to edge with quic: timeout: no recent network activity" connIndex=0',
      );
      expect(warning).toContain('QUIC');
      expect(warning).toContain('http2');

      const jsonWarning = extractTunnelStartupWarning(
        JSON.stringify({
          level: 'error',
          message: 'Failed to dial a quic connection',
          error: 'timeout: no recent network activity',
        }),
      );
      expect(jsonWarning).toContain('http2');
    });

    it('识别 HTTP/2 模式下 TUN / 透明代理导致的 TLS 握手失败、EOF、stream failure 与 GOAWAY 并提示切换 quic', () => {
      const tlsHandshakeFailure = extractTunnelStartupWarning(
        '2026-12-10T08:15:01Z ERR Unable to establish connection with Cloudflare edge error="remote error: tls: handshake failure" connIndex=0',
      );
      expect(tlsHandshakeFailure).toContain('HTTP/2');
      expect(tlsHandshakeFailure).toContain('quic');

      const unexpectedEof = extractTunnelStartupWarning(
        '2026-12-10T08:15:02Z ERR Failed to create new http2 connection error="unexpected EOF" connIndex=1',
      );
      expect(unexpectedEof).toContain('quic');

      const rawEdgeEof = extractTunnelStartupWarning(
        '2026-12-10T08:15:02Z ERR Unable to establish connection with Cloudflare edge error="EOF" connIndex=0',
      );
      expect(rawEdgeEof).toContain('quic');

      const streamFailure = extractTunnelStartupWarning(
        '2026-12-10T08:15:03Z ERR Serve tunnel error error="accept stream listener encountered a failure serving" connIndex=0',
      );
      expect(streamFailure).toContain('quic');

      const goawayWarning = extractTunnelStartupWarning(
        '2026-12-10T08:15:04Z WRN Connection terminated error="http2: server sent GOAWAY and closed the connection; ErrCode=NO_ERROR"',
      );
      expect(goawayWarning).toContain('quic');

      const jsonHttp2Warning = extractTunnelStartupWarning(
        JSON.stringify({
          level: 'error',
          message: 'Serve tunnel error',
          error: 'accept stream listener encountered a failure: unexpected EOF',
        }),
      );
      expect(jsonHttp2Warning).toContain('quic');
    });

    it('识别启动阶段通用建连失败与超时日志并忽略普通信息日志', () => {
      expect(
        extractTunnelStartupWarning(
          '2026-12-08T14:28:35Z ERR Unable to establish connection with Cloudflare edge error="dial tcp 198.41.192.47:7844: i/o timeout"',
        ),
      ).toContain('Unable to establish connection');

      expect(
        extractTunnelStartupWarning(
          '2026-12-08T14:28:35Z INF Starting tunnel tunnelID=8f470a82-447d-4310-bd99-a55bd0132844',
        ),
      ).toBeNull();
      expect(
        extractTunnelStartupWarning(
          '2026-12-07T09:12:34Z WRN Cannot determine default configuration path. No file [config.yml config.yaml] in [~/.cloudflared]',
        ),
      ).toBeNull();
    });
  });

  describe('buildTunnelArgs', () => {
    it('默认在 Quick 与 Named 模式下均显式指定 --protocol http2', () => {
      expect(buildTunnelArgs('quick', 17881, '')).toEqual([
        'tunnel',
        '--protocol',
        'http2',
        '--url',
        'http://127.0.0.1:17881',
        '--no-autoupdate',
      ]);
      expect(buildTunnelArgs('named', 17881, 'token-abc')).toEqual([
        'tunnel',
        '--protocol',
        'http2',
        '--no-autoupdate',
        'run',
        '--token',
        'token-abc',
      ]);
    });

    it('支持按需切换 quic 或 auto（auto 不传 --protocol 交由 cloudflared 自动协商）', () => {
      expect(buildTunnelArgs('named', 17881, 'token-abc', 'quic')).toEqual([
        'tunnel',
        '--protocol',
        'quic',
        '--no-autoupdate',
        'run',
        '--token',
        'token-abc',
      ]);
      expect(buildTunnelArgs('quick', 17881, '', 'auto')).toEqual([
        'tunnel',
        '--url',
        'http://127.0.0.1:17881',
        '--no-autoupdate',
      ]);
    });
  });
});
