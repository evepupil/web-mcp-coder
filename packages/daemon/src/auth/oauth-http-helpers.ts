import { WmcError } from '@wmc/shared';
import type { Context } from 'hono';

export type OAuthErrorHttpStatus = 400 | 401 | 403 | 404 | 500;

export function toOAuthHttpStatus(statusCode: number): OAuthErrorHttpStatus {
  switch (statusCode) {
    case 400:
      return 400;
    case 401:
      return 401;
    case 403:
      return 403;
    case 404:
      return 404;
    default:
      return 500;
  }
}

export function setHtmlSecurityHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  c.header('X-Frame-Options', 'DENY');
  // OAuth 授权表单提交后会跨源 302 跳转至客户端回调及后续多跳地址；
  // Chromium 会对整条跳转链执行 form-action 校验，因此此处不设 form-action。
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'self'; frame-ancestors 'none'",
  );
}

export function setTokenSecurityHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
}

export function isJsonRequest(c: Context): boolean {
  return (c.req.header('content-type') ?? '').toLowerCase().includes('application/json');
}

/**
 * 统一解析 OAuth 端点支持的表单（urlencoded / multipart）或 JSON 请求体为字符串键值表。
 */
export async function readFormOrJsonBody(c: Context): Promise<Record<string, string>> {
  const contentType = (c.req.header('content-type') ?? '').toLowerCase();

  if (contentType.includes('application/json')) {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw new WmcError('OAUTH_INVALID_REQUEST', '请求体 JSON 格式无效');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '请求体必须是 JSON 对象');
    }
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }
    return result;
  }

  if (contentType.includes('multipart/form-data')) {
    const body = await c.req.parseBody();
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(body)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }
    return result;
  }

  const rawText = await c.req.text();
  const params = new URLSearchParams(rawText);
  const result: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    result[key] = value;
  }
  return result;
}

/**
 * 兼容从表单/JSON 字段或 HTTP Basic 鉴权头中提取 OAuth client_id。
 */
export function extractOAuthClientId(c: Context, fields: Record<string, string>): string {
  const fieldClientId = fields.client_id?.trim() ?? '';
  if (fieldClientId.length > 0) {
    return fieldClientId;
  }

  const authHeader = c.req.header('authorization')?.trim() ?? '';
  if (!authHeader.toLowerCase().startsWith('basic ')) {
    return '';
  }

  const encoded = authHeader.slice(6).trim();
  if (encoded.length === 0) {
    return '';
  }

  try {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const separatorIndex = decoded.indexOf(':');
    const rawClientId = separatorIndex === -1 ? decoded : decoded.slice(0, separatorIndex);
    try {
      return decodeURIComponent(rawClientId).trim();
    } catch {
      return rawClientId.trim();
    }
  } catch {
    return '';
  }
}
