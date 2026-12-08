const QUICK_TUNNEL_URL_PATTERN =
  /https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.trycloudflare\.com(?:\/)?(?=$|[\s|"'`,;)\]}])/gi;

const REGISTERED_CONNECTION_PATTERN = /\bRegistered\s+tunnel\s+connection\b/i;
const CONNECTION_REGISTERED_PATTERN = /\bConnection\b[^\r\n]*\bregistered\b/i;
const NOT_REGISTERED_PATTERN = /\bnot\s+registered\b/i;

const LOG_PREFIX_PATTERN = /^(?:\d{4}-\d{2}-\d{2}T\S+\s+)?(?:ERR|FTL|WRN|INF|DBG)\s+/;
const FATAL_LEVEL_PATTERN = /^(?:\d{4}-\d{2}-\d{2}T\S+\s+)?FTL\s+(.+)$/;

const FATAL_ERROR_PATTERNS: readonly RegExp[] = [
  /\binvalid\s+(?:tunnel\s+)?token\b/i,
  /\bprovided\s+tunnel\s+token\s+is\s+not\s+valid\b/i,
  /\btoken\s+is\s+not\s+valid\b/i,
  /\bfailed\s+to\s+decode\s+tunnel\s+token\b/i,
  /\bunauthorized\b/i,
  /\bauthentication\s+failed\b/i,
  /\binvalid\s+credentials\b/i,
  /\bfailed\s+to\s+run\s+(?:the\s+)?tunnel\b/i,
  /\bfailed\s+to\s+start\s+(?:the\s+)?tunnel\b/i,
  /\bfailed\s+to\s+serve\s+tunnel\b/i,
  /\bfailed\s+to\s+(?:create|request|parse|unmarshal)\s+(?:new\s+)?quick\s+tunnel\b/i,
  /\b429\s+too\s+many\s+requests\b/i,
  /\berror\s+code:\s*1015\b/i,
];

function stripAnsi(input: string): string {
  if (!input.includes('\u001b')) {
    return input;
  }

  let output = '';
  let index = 0;
  while (index < input.length) {
    if (input.charCodeAt(index) === 0x1b && input.charCodeAt(index + 1) === 0x5b) {
      // 跳过 ANSI CSI 控制序列（ESC [ ... 终止字节 0x40-0x7E），避免正则包含控制字符
      index += 2;
      while (index < input.length) {
        const code = input.charCodeAt(index);
        index += 1;
        if (code >= 0x40 && code <= 0x7e) {
          break;
        }
      }
      continue;
    }
    output += input[index] ?? '';
    index += 1;
  }

  return output;
}

function tryParseJsonLog(cleanLine: string): {
  readonly level: string | null;
  readonly message: string | null;
} | null {
  if (!cleanLine.startsWith('{') || !cleanLine.endsWith('}')) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(cleanLine);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    const level = typeof record.level === 'string' ? record.level.toLowerCase() : null;
    const errorField = typeof record.error === 'string' ? record.error.trim() : '';
    const messageField = typeof record.message === 'string' ? record.message.trim() : '';
    const combined =
      errorField.length > 0 && messageField.length > 0 && !messageField.includes(errorField)
        ? `${messageField}: ${errorField}`
        : errorField || messageField || null;
    return { level, message: combined };
  } catch {
    return null;
  }
}

function matchesFatalPattern(text: string): boolean {
  return FATAL_ERROR_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * 从 cloudflared 标准输出/错误流中提取 Quick Tunnel 的公网地址（https://<subdomain>.trycloudflare.com）。
 */
export function extractQuickTunnelUrl(line: string): string | null {
  const clean = stripAnsi(line);
  for (const match of clean.matchAll(QUICK_TUNNEL_URL_PATTERN)) {
    const subdomain = match[1]?.toLowerCase();
    if (!subdomain || subdomain === 'api') {
      // api.trycloudflare.com 属于 Cloudflare 申请接口域名，跳过避免误识别
      continue;
    }
    return `https://${subdomain}.trycloudflare.com`;
  }
  return null;
}

/**
 * 判断日志行是否表明 cloudflared 已成功向 Cloudflare 边缘节点注册连接。
 */
export function detectTunnelConnectionReady(line: string): boolean {
  const clean = stripAnsi(line).trim();
  if (clean.length === 0 || NOT_REGISTERED_PATTERN.test(clean)) {
    return false;
  }
  return REGISTERED_CONNECTION_PATTERN.test(clean) || CONNECTION_REGISTERED_PATTERN.test(clean);
}

/**
 * 识别 cloudflared 日志中的致命错误（无效 Token、未授权、隧道启动失败或 FTL 级别日志）。
 */
export function extractTunnelError(line: string): string | null {
  const clean = stripAnsi(line).trim();
  if (clean.length === 0) {
    return null;
  }

  const jsonLog = tryParseJsonLog(clean);
  if (jsonLog !== null) {
    if (jsonLog.level === 'fatal') {
      return jsonLog.message ?? clean;
    }
    if (jsonLog.message !== null && matchesFatalPattern(jsonLog.message)) {
      return jsonLog.message;
    }
    return null;
  }

  const fatalMatch = FATAL_LEVEL_PATTERN.exec(clean);
  if (fatalMatch?.[1]) {
    const message = fatalMatch[1].trim();
    return message.length > 0 ? message : null;
  }

  if (matchesFatalPattern(clean)) {
    const stripped = clean.replace(LOG_PREFIX_PATTERN, '').trim();
    return stripped.length > 0 ? stripped : clean;
  }

  return null;
}

/**
 * 将用户填写的 Named Tunnel 公网域名规范化为无尾部斜杠的 https:// 基准地址。
 */
export function normalizePublicBaseUrl(hostname: string): string | null {
  const trimmed = hostname.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const withHttps = /^https?:\/\//i.test(trimmed)
    ? trimmed.replace(/^http:\/\//i, 'https://')
    : `https://${trimmed}`;

  try {
    const parsed = new URL(withHttps);
    if (parsed.hostname.length === 0) {
      return null;
    }
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${normalizedPath}`;
  } catch {
    return null;
  }
}
