import {
  type ErrorCode,
  ErrorCodeSchema,
  type PublicAuthConfig,
  type TunnelConfig,
  type TunnelRuntimeStatus,
  WmcError,
} from '@wmc/shared';
import type { PublicAuthResponse, TunnelAccessEndpoints, TunnelOverviewResponse } from './types.js';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readOptionalString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = record[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function resolveErrorCode(rawCode: unknown, statusCode: number): ErrorCode {
  const parsed = ErrorCodeSchema.safeParse(rawCode);
  if (parsed.success) {
    return parsed.data;
  }
  if (statusCode === 401) {
    return 'AUTH_UNAUTHORIZED';
  }
  if (statusCode === 400) {
    return 'INVALID_ARGUMENT';
  }
  return 'INTERNAL_ERROR';
}

export function buildErrorFromResponse(statusCode: number, rawBody: string): WmcError {
  let parsed: unknown;
  try {
    parsed = rawBody.length > 0 ? JSON.parse(rawBody) : null;
  } catch {
    parsed = null;
  }

  if (isRecord(parsed)) {
    const code = resolveErrorCode(parsed.code ?? parsed.error, statusCode);
    const message =
      readOptionalString(parsed, 'message') ??
      readOptionalString(parsed, 'error') ??
      `请求失败（HTTP ${statusCode}）`;
    const details = isRecord(parsed.details) ? parsed.details : undefined;
    return new WmcError(code, message, { statusCode, details });
  }

  const fallbackMessage = rawBody.trim() || `请求失败（HTTP ${statusCode}）`;
  return new WmcError(resolveErrorCode(undefined, statusCode), fallbackMessage, { statusCode });
}

export function buildQueryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      const serialized = String(value).trim();
      if (serialized.length > 0) {
        search.set(key, serialized);
      }
    }
  }
  const query = search.toString();
  return query.length > 0 ? `?${query}` : '';
}

export function unwrapArray<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (isRecord(payload) && Array.isArray(payload[key])) {
    return payload[key] as T[];
  }
  return [];
}

export function unwrapObject<T>(payload: unknown, key: string): T {
  if (isRecord(payload) && key in payload && isRecord(payload[key])) {
    return payload[key] as T;
  }
  return payload as T;
}

export function normalizeTunnelResponse(payload: unknown): TunnelOverviewResponse {
  if (isRecord(payload) && isRecord(payload.status)) {
    return {
      config: isRecord(payload.config) ? (payload.config as unknown as TunnelConfig) : undefined,
      status: payload.status as unknown as TunnelRuntimeStatus,
      endpoints: isRecord(payload.endpoints)
        ? (payload.endpoints as unknown as TunnelAccessEndpoints)
        : undefined,
    };
  }
  return {
    status: payload as TunnelRuntimeStatus,
  };
}

export function normalizeAuthResponse(payload: unknown): PublicAuthResponse {
  if (isRecord(payload)) {
    if (isRecord(payload.publicAuth)) {
      return {
        publicAuth: payload.publicAuth as unknown as PublicAuthConfig,
        endpoints: isRecord(payload.endpoints)
          ? (payload.endpoints as unknown as TunnelAccessEndpoints)
          : undefined,
      };
    }
    if (isRecord(payload.auth)) {
      return {
        publicAuth: payload.auth as unknown as PublicAuthConfig,
        endpoints: isRecord(payload.endpoints)
          ? (payload.endpoints as unknown as TunnelAccessEndpoints)
          : undefined,
      };
    }
  }
  return {
    publicAuth: payload as PublicAuthConfig,
  };
}
