import { randomBytes } from 'node:crypto';
import { WmcError } from '@wmc/shared';
import type { ConfigStore, OAuthClientRecord, OAuthStore } from '../storage/index.js';
import {
  type OAuthProtectedResourceMetadata,
  type OAuthServerMetadata,
  buildOAuthProtectedResourceMetadata,
  buildOAuthServerMetadata,
  validateOAuthRedirectUri,
} from './oauth-metadata.js';
import { verifyPkceS256 } from './pkce.js';
import { timingSafeEqualString } from './secret-auth.js';

const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const ACCESS_TOKEN_TTL_MS = ACCESS_TOKEN_TTL_SECONDS * 1000;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_OAUTH_SCOPE = 'mcp';

export type { OAuthProtectedResourceMetadata, OAuthServerMetadata };

export interface RegisterDynamicClientInput {
  readonly clientName?: string | undefined;
  readonly redirectUris: string[];
}

export interface IssueAuthorizationCodeInput {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly codeChallengeMethod: string;
  readonly scope?: string | undefined;
  readonly passcode: string;
}

export interface IssuedAuthorizationCode {
  readonly code: string;
  readonly expiresAt: string;
  readonly scope: string;
}

export interface ExchangeAuthorizationCodeInput {
  readonly code: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeVerifier: string;
}

export interface RefreshAccessTokenInput {
  readonly refreshToken: string;
  readonly clientId?: string | undefined;
}

export interface OAuthTokenResponse {
  readonly access_token: string;
  readonly token_type: 'Bearer';
  readonly expires_in: number;
  readonly refresh_token: string;
  readonly scope: string;
}

export class OAuthService {
  private readonly configStore: ConfigStore;
  private readonly oauthStore: OAuthStore;

  public constructor(configStore: ConfigStore, oauthStore: OAuthStore) {
    this.configStore = configStore;
    this.oauthStore = oauthStore;
  }

  public getServerMetadata(issuerBaseUrl: string): OAuthServerMetadata {
    return buildOAuthServerMetadata(issuerBaseUrl);
  }

  public getProtectedResourceMetadata(
    issuerBaseUrl: string,
    resourcePath?: string,
  ): OAuthProtectedResourceMetadata {
    return buildOAuthProtectedResourceMetadata(issuerBaseUrl, resourcePath);
  }

  public registerDynamicClient(input: RegisterDynamicClientInput): OAuthClientRecord {
    this.assertOAuthEnabled();

    if (input.redirectUris.length === 0) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '至少需要提供一个有效的 redirect_uri');
    }

    const validatedUris = [...new Set(input.redirectUris.map(validateOAuthRedirectUri))];
    const rawName = input.clientName?.trim() ?? '';
    const clientName = (rawName.length > 0 ? rawName : 'MCP Client').slice(0, 128);

    return this.oauthStore.registerClient({
      clientName,
      redirectUris: validatedUris,
    });
  }

  public validateAuthorizeClient(clientId: string, redirectUri: string): OAuthClientRecord {
    this.assertOAuthEnabled();

    if (clientId.trim().length === 0) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '缺少 client_id');
    }
    const client = this.oauthStore.getClient(clientId);
    if (client === null) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '未注册的 OAuth 客户端');
    }
    if (!client.redirectUris.includes(redirectUri)) {
      throw new WmcError('OAUTH_INVALID_REQUEST', 'redirect_uri 与客户端注册信息不匹配');
    }
    return client;
  }

  public issueAuthorizationCode(input: IssueAuthorizationCodeInput): IssuedAuthorizationCode {
    this.assertOAuthEnabled();

    if (input.codeChallengeMethod !== 'S256') {
      throw new WmcError('OAUTH_INVALID_REQUEST', '仅支持 PKCE S256 挑战方式');
    }
    if (input.codeChallenge.trim().length === 0) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '缺少有效的 code_challenge');
    }

    this.validateAuthorizeClient(input.clientId, input.redirectUri);

    const expectedPasscode = this.configStore.get().publicAuth.oauthPasscode;
    if (
      expectedPasscode.length === 0 ||
      input.passcode.length === 0 ||
      !timingSafeEqualString(input.passcode, expectedPasscode)
    ) {
      throw new WmcError('AUTH_UNAUTHORIZED', '授权口令不正确');
    }

    const code = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString();
    const trimmedScope = input.scope?.trim() ?? '';
    const scope = trimmedScope.length > 0 ? trimmedScope : DEFAULT_OAUTH_SCOPE;

    this.oauthStore.saveCode({
      code,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: 'S256',
      scope,
      expiresAt,
    });

    return { code, expiresAt, scope };
  }

  public exchangeAuthorizationCode(input: ExchangeAuthorizationCodeInput): OAuthTokenResponse {
    this.assertOAuthEnabled();

    if (
      input.code.length === 0 ||
      input.clientId.length === 0 ||
      input.redirectUri.length === 0 ||
      input.codeVerifier.length === 0
    ) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '兑换令牌所需参数不完整');
    }

    const codeRecord = this.oauthStore.consumeCode(input.code);
    if (codeRecord === null) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '授权码无效、已过期或已被使用');
    }

    if (codeRecord.clientId !== input.clientId || codeRecord.redirectUri !== input.redirectUri) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '客户端标识或回调地址与授权码不匹配');
    }

    if (
      codeRecord.codeChallengeMethod !== 'S256' ||
      !verifyPkceS256(input.codeVerifier, codeRecord.codeChallenge)
    ) {
      throw new WmcError('OAUTH_INVALID_REQUEST', 'PKCE 校验失败');
    }

    return this.mintTokenPair(codeRecord.clientId, codeRecord.scope);
  }

  public refreshAccessToken(input: RefreshAccessTokenInput): OAuthTokenResponse {
    this.assertOAuthEnabled();

    if (input.refreshToken.length === 0) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '缺少 refresh_token');
    }

    const existing = this.oauthStore.verifyRefreshToken(input.refreshToken);
    if (existing === null) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '刷新令牌无效或已被吊销');
    }

    const createdAtMs = Date.parse(existing.createdAt);
    if (Number.isNaN(createdAtMs) || Date.now() - createdAtMs > REFRESH_TOKEN_TTL_MS) {
      this.oauthStore.revokeToken(existing.accessToken);
      throw new WmcError('OAUTH_INVALID_REQUEST', '刷新令牌已过期，请重新授权');
    }

    if (
      input.clientId !== undefined &&
      input.clientId.length > 0 &&
      existing.clientId !== input.clientId
    ) {
      throw new WmcError('OAUTH_INVALID_REQUEST', '客户端标识与刷新令牌不匹配');
    }

    // 刷新时执行令牌轮换：立即吊销旧访问与刷新令牌对，防止刷新令牌重放
    this.oauthStore.revokeToken(existing.accessToken);
    return this.mintTokenPair(existing.clientId, existing.scope);
  }

  public revokeToken(token: string): boolean {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return false;
    }

    if (this.oauthStore.revokeToken(trimmed)) {
      return true;
    }

    const byRefresh = this.oauthStore.verifyRefreshToken(trimmed);
    if (byRefresh !== null) {
      return this.oauthStore.revokeToken(byRefresh.accessToken);
    }

    return false;
  }

  private assertOAuthEnabled(): void {
    if (!this.configStore.get().publicAuth.oauthEnabled) {
      throw new WmcError('OAUTH_INVALID_REQUEST', 'OAuth 授权登录未启用', { statusCode: 403 });
    }
  }

  private mintTokenPair(clientId: string, scope: string): OAuthTokenResponse {
    const nowMs = Date.now();
    const accessToken = randomBytes(32).toString('base64url');
    const refreshToken = randomBytes(32).toString('base64url');
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ACCESS_TOKEN_TTL_MS).toISOString();

    this.oauthStore.saveToken({
      accessToken,
      refreshToken,
      clientId,
      scope,
      expiresAt,
      createdAt,
    });

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      scope,
    };
  }
}
