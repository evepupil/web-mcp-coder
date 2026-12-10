import { type BoardActorRole, WmcError, isReadOnlyBoardActor } from '@wmc/shared';
import { z } from 'zod';

/**
 * 解析并校验 MCP 工具入参，失败时抛出统一 INVALID_ARGUMENT 业务错误。
 */
export function parseToolArgs<T extends z.ZodRawShape>(
  shape: T,
  rawArgs: Record<string, unknown>,
): z.infer<z.ZodObject<T>> {
  const result = z.object(shape).safeParse(rawArgs);
  if (!result.success) {
    const issueSummary = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'args'}: ${issue.message}`)
      .join('; ');
    throw new WmcError('INVALID_ARGUMENT', `参数校验失败: ${issueSummary}`);
  }
  return result.data;
}

export function readOptionalStringArg(
  rawArgs: Record<string, unknown>,
  key: string,
): string | null {
  const value = rawArgs[key];
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function assertWritableBoardActor(
  actor: string | null | undefined,
  actorRole?: BoardActorRole | undefined,
): void {
  if (isReadOnlyBoardActor(actor, actorRole)) {
    const trimmed = actor?.trim() ?? '';
    throw new WmcError(
      'PERMISSION_DENIED',
      `Read-only actor "${trimmed || 'readonly'}" is not permitted to mutate files, paths, or task assignments`,
      {
        statusCode: 403,
        details: {
          actor: trimmed,
          actorRole: actorRole ?? 'readonly',
          reason: 'READONLY_ACTOR_RESTRICTED',
        },
      },
    );
  }
}
