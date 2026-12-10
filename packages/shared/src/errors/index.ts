import { z } from 'zod';

export const ERROR_CODES = [
  'PROJECT_NOT_FOUND',
  'PROJECT_DISABLED',
  'PERMISSION_DENIED',
  'PATH_OUT_OF_BOUNDS',
  'SYMLINK_ESCAPE',
  'INVALID_ARGUMENT',
  'FILE_NOT_FOUND',
  'EDIT_MATCH_NOT_FOUND',
  'EDIT_MATCH_AMBIGUOUS',
  'COMMAND_TIMEOUT',
  'COMMAND_FAILED',
  'AUTH_UNAUTHORIZED',
  'OAUTH_INVALID_REQUEST',
  'TUNNEL_ERROR',
  'PLUGIN_ERROR',
  'SUBAGENT_NOT_LOGGED_IN',
  'SUBAGENT_BUSY',
  'SUBAGENT_ERROR',
  'PATH_LOCKED',
  'BOARD_ERROR',
  'INTERNAL_ERROR',
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);

export type ErrorCode = (typeof ERROR_CODES)[number];

const DEFAULT_ERROR_STATUS_MAP: Readonly<Record<ErrorCode, number>> = {
  PROJECT_NOT_FOUND: 404,
  PROJECT_DISABLED: 403,
  PERMISSION_DENIED: 403,
  PATH_OUT_OF_BOUNDS: 403,
  SYMLINK_ESCAPE: 403,
  INVALID_ARGUMENT: 400,
  FILE_NOT_FOUND: 404,
  EDIT_MATCH_NOT_FOUND: 409,
  EDIT_MATCH_AMBIGUOUS: 409,
  COMMAND_TIMEOUT: 408,
  COMMAND_FAILED: 500,
  AUTH_UNAUTHORIZED: 401,
  OAUTH_INVALID_REQUEST: 400,
  TUNNEL_ERROR: 502,
  PLUGIN_ERROR: 500,
  SUBAGENT_NOT_LOGGED_IN: 401,
  SUBAGENT_BUSY: 409,
  SUBAGENT_ERROR: 502,
  PATH_LOCKED: 409,
  BOARD_ERROR: 400,
  INTERNAL_ERROR: 500,
};

export interface WmcErrorOptions {
  statusCode?: number | undefined;
  details?: Record<string, unknown> | undefined;
  cause?: unknown;
}

export interface WmcErrorJson {
  name: string;
  code: ErrorCode;
  message: string;
  statusCode: number;
  details?: Record<string, unknown>;
}

/**
 * 全仓统一的结构化业务异常，供 HTTP、MCP 工具与审计日志透传稳定错误码。
 */
export class WmcError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, message: string, options?: WmcErrorOptions) {
    if (options?.cause !== undefined) {
      super(message, { cause: options.cause });
    } else {
      super(message);
    }
    this.name = 'WmcError';
    this.code = code;
    this.statusCode = options?.statusCode ?? DEFAULT_ERROR_STATUS_MAP[code];
    if (options?.details !== undefined) {
      this.details = options.details;
    }
  }

  toJSON(): WmcErrorJson {
    const payload: WmcErrorJson = {
      name: this.name,
      code: this.code,
      message: this.message,
      statusCode: this.statusCode,
    };
    if (this.details !== undefined) {
      payload.details = this.details;
    }
    return payload;
  }
}

export function isWmcError(err: unknown): err is WmcError {
  return err instanceof WmcError;
}
