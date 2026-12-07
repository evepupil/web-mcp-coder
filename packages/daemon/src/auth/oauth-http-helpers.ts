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
  c.header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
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
