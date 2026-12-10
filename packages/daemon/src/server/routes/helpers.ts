import { WmcError, isWmcError } from '@wmc/shared';
import type { Context } from 'hono';
import { z } from 'zod';

export type RouteErrorHttpStatus = 400 | 401 | 403 | 404 | 408 | 409 | 429 | 500 | 502;

export function toRouteErrorStatus(statusCode: number): RouteErrorHttpStatus {
  switch (statusCode) {
    case 400:
      return 400;
    case 401:
      return 401;
    case 403:
      return 403;
    case 404:
      return 404;
    case 408:
      return 408;
    case 409:
      return 409;
    case 429:
      return 429;
    case 502:
      return 502;
    default:
      return 500;
  }
}

/**
 * 仅允许本机回环页面与 Tauri WebView 来源访问内部控制端口，防止公网页面跨站探针。
 */
export function isAllowedLocalOrigin(origin: string): boolean {
  if (origin.trim().length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  if (parsed.protocol === 'tauri:' && parsed.hostname === 'localhost') {
    return true;
  }
  if (
    (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
    parsed.hostname === 'tauri.localhost' &&
    parsed.port === ''
  ) {
    return true;
  }
  if (
    parsed.protocol === 'http:' &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
  ) {
    return true;
  }
  return false;
}

/**
 * 校验 HTTP Host 请求头是否指向回环地址（localhost / 127.0.0.1）。
 */
export function isLocalHostHeader(host: string | undefined): boolean {
  if (host === undefined) {
    return false;
  }
  const trimmed = host.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
    .join('; ');
}

export async function parseJsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) {
    throw new WmcError('INVALID_ARGUMENT', '请求体不能为空');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new WmcError('INVALID_ARGUMENT', '请求体 JSON 格式无效');
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `请求参数校验失败: ${formatZodIssues(validated.error)}`,
      { details: { issues: validated.error.issues } },
    );
  }
  return validated.data;
}

export async function parseOptionalJsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const rawText = await c.req.text();
  let parsedJson: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new WmcError('INVALID_ARGUMENT', '请求体 JSON 格式无效');
    }
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw new WmcError(
      'INVALID_ARGUMENT',
      `请求参数校验失败: ${formatZodIssues(validated.error)}`,
      { details: { issues: validated.error.issues } },
    );
  }
  return validated.data;
}

export function readTrimmedQuery(c: Context, ...names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = c.req.query(name);
    if (value !== undefined) {
      const trimmed = value.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
}

export function parseOptionalIntQuery(
  raw: string | undefined,
  name: string,
  bounds?: { readonly min?: number | undefined; readonly max?: number | undefined },
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!/^-?\d+$/.test(trimmed)) {
    throw new WmcError('INVALID_ARGUMENT', `查询参数 ${name} 必须是整数`);
  }

  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value)) {
    throw new WmcError('INVALID_ARGUMENT', `查询参数 ${name} 超出安全整数范围`);
  }
  if (bounds?.min !== undefined && value < bounds.min) {
    throw new WmcError('INVALID_ARGUMENT', `查询参数 ${name} 不能小于 ${bounds.min}`);
  }
  if (bounds?.max !== undefined && value > bounds.max) {
    throw new WmcError('INVALID_ARGUMENT', `查询参数 ${name} 不能大于 ${bounds.max}`);
  }
  return value;
}

export function handleRouteError(c: Context, error: unknown): Response {
  if (isWmcError(error)) {
    const body =
      error.details !== undefined
        ? { error: error.code, message: error.message, details: error.details }
        : { error: error.code, message: error.message };
    return c.json(body, toRouteErrorStatus(error.statusCode));
  }

  if (error instanceof z.ZodError) {
    return c.json(
      {
        error: 'INVALID_ARGUMENT',
        message: `参数校验失败: ${formatZodIssues(error)}`,
        details: { issues: error.issues },
      },
      400,
    );
  }

  const message = error instanceof Error ? error.message : String(error);
  return c.json(
    {
      error: 'INTERNAL_ERROR',
      message,
    },
    500,
  );
}
