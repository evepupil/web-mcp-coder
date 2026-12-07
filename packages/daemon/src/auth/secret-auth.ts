import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { PublicAuthConfig } from '@wmc/shared';
import type { ConfigStore, OAuthStore } from '../storage/index.js';

export type PublicAuthResult =
  | {
      readonly ok: true;
      readonly method: 'none' | 'url_secret' | 'bearer_token' | 'oauth_token';
      readonly clientId?: string | undefined;
    }
  | {
      readonly ok: false;
      readonly reason: string;
    };

export interface VerifyPublicRequestAuthParams {
  readonly config: PublicAuthConfig;
  readonly oauthStore: OAuthStore;
  readonly urlToken?: string | undefined;
  readonly authHeader?: string | undefined;
}

const BEARER_HEADER_REGEX = /^Bearer\s+(\S+)$/i;

function generateOAuthPasscode(): string {
  return randomBytes(12).toString('base64url').slice(0, 16);
}

/**
 * 常量时间字符串比对，防止密钥校验过程中通过耗时差异泄露字节信息。
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * 校验公网远端编程端口的接入凭证，按 URL 密钥 -> 静态 Bearer 令牌 -> OAuth 2.1 访问令牌顺序核验。
 */
export function verifyPublicRequestAuth(params: VerifyPublicRequestAuthParams): PublicAuthResult {
  const { config, oauthStore, urlToken, authHeader } = params;

  if (!config.requireAuth) {
    return { ok: true, method: 'none' };
  }

  if (
    urlToken !== undefined &&
    urlToken.length > 0 &&
    config.urlSecret.length > 0 &&
    timingSafeEqualString(urlToken, config.urlSecret)
  ) {
    return { ok: true, method: 'url_secret' };
  }

  const trimmedAuthHeader = authHeader?.trim();
  if (trimmedAuthHeader !== undefined && trimmedAuthHeader.length > 0) {
    const match = BEARER_HEADER_REGEX.exec(trimmedAuthHeader);
    const bearerValue = match?.[1];
    if (bearerValue === undefined) {
      return { ok: false, reason: 'Authorization 请求头格式无效，需使用 Bearer 方案' };
    }

    if (config.bearerToken.length > 0 && timingSafeEqualString(bearerValue, config.bearerToken)) {
      return { ok: true, method: 'bearer_token' };
    }

    if (config.oauthEnabled) {
      const tokenRecord = oauthStore.verifyAccessToken(bearerValue);
      if (tokenRecord !== null) {
        return {
          ok: true,
          method: 'oauth_token',
          clientId: tokenRecord.clientId,
        };
      }
    }

    return { ok: false, reason: '无效或已过期的 Bearer 令牌' };
  }

  if (urlToken !== undefined && urlToken.length > 0) {
    return { ok: false, reason: 'URL 专属密钥校验失败' };
  }

  return { ok: false, reason: '缺少有效的公网访问凭证' };
}

/**
 * 一键轮换全部公网密钥与 OAuth 授权口令，并立即吊销所有已签发的 OAuth 令牌。
 */
export async function rotatePublicSecrets(
  configStore: ConfigStore,
  oauthStore: OAuthStore,
): Promise<PublicAuthConfig> {
  const nextUrlSecret = randomBytes(32).toString('hex');
  const nextBearerToken = randomBytes(32).toString('hex');
  const nextOAuthPasscode = generateOAuthPasscode();

  const updatedConfig = await configStore.update((draft) => {
    draft.publicAuth.urlSecret = nextUrlSecret;
    draft.publicAuth.bearerToken = nextBearerToken;
    draft.publicAuth.oauthPasscode = nextOAuthPasscode;
  });

  oauthStore.revokeAllTokens();
  return updatedConfig.publicAuth;
}
