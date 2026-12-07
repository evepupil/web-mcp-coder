import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { type ErrorCode, WmcError } from '@wmc/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore, OAuthStore, openWmcDatabase } from '../../storage/index.js';
import { escapeHtml } from '../authorize-page.js';
import { OAuthService } from '../oauth-service.js';
import { computePkceS256, verifyPkceS256 } from '../pkce.js';
import {
  rotatePublicSecrets,
  timingSafeEqualString,
  verifyPublicRequestAuth,
} from '../secret-auth.js';

function expectWmcErrorCode(action: () => unknown, expectedCode: ErrorCode): void {
  let thrown: unknown;
  try {
    action();
  } catch (error: unknown) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(WmcError);
  expect((thrown as WmcError).code).toBe(expectedCode);
}

describe('公网密钥鉴权与 OAuth 2.1 核心业务', () => {
  let tempDir = '';
  let db: DatabaseSync | null = null;
  let configStore: ConfigStore;
  let oauthStore: OAuthStore;
  let oauthService: OAuthService;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'wmc-auth-'));
    configStore = new ConfigStore(join(tempDir, 'config.json'));
    await configStore.load();
    db = openWmcDatabase(join(tempDir, 'data.sqlite'));
    oauthStore = new OAuthStore(db);
    oauthService = new OAuthService(configStore, oauthStore);
  });

  afterEach(async () => {
    db?.close();
    db = null;
    await rm(tempDir, { recursive: true, force: true });
  });

  it('PKCE S256 与常量时间比对正确校验匹配与不匹配输入', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = computePkceS256(verifier);

    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256(`${verifier}x`, challenge)).toBe(false);
    expect(verifyPkceS256('', challenge)).toBe(false);
    expect(timingSafeEqualString('abc', 'abc')).toBe(true);
    expect(timingSafeEqualString('abc', 'abcd')).toBe(false);
  });

  it('verifyPublicRequestAuth 正确处理免鉴权、URL 密钥、Bearer 令牌与非法凭证', () => {
    const config = configStore.get().publicAuth;

    expect(
      verifyPublicRequestAuth({
        config: { ...config, requireAuth: false },
        oauthStore,
      }),
    ).toEqual({ ok: true, method: 'none' });

    expect(
      verifyPublicRequestAuth({
        config,
        oauthStore,
        urlToken: config.urlSecret,
      }),
    ).toEqual({ ok: true, method: 'url_secret' });

    expect(
      verifyPublicRequestAuth({
        config,
        oauthStore,
        authHeader: `Bearer ${config.bearerToken}`,
      }),
    ).toEqual({ ok: true, method: 'bearer_token' });

    const missingResult = verifyPublicRequestAuth({ config, oauthStore });
    expect(missingResult.ok).toBe(false);

    const invalidUrlResult = verifyPublicRequestAuth({
      config,
      oauthStore,
      urlToken: 'wrong-url-secret',
    });
    expect(invalidUrlResult.ok).toBe(false);

    const invalidBearerResult = verifyPublicRequestAuth({
      config,
      oauthStore,
      authHeader: 'Bearer invalid-token',
    });
    expect(invalidBearerResult.ok).toBe(false);

    const malformedHeaderResult = verifyPublicRequestAuth({
      config,
      oauthStore,
      authHeader: 'Basic dXNlcjpwYXNz',
    });
    expect(malformedHeaderResult.ok).toBe(false);
  });

  it('完整跑通 OAuth 2.1 流程：注册 -> 口令签发 -> PKCE 兑换 -> 防重放 -> 刷新轮换 -> 吊销', () => {
    const serverMeta = oauthService.getServerMetadata('https://demo.trycloudflare.com/');
    expect(serverMeta.issuer).toBe('https://demo.trycloudflare.com');
    expect(serverMeta.authorization_endpoint).toBe(
      'https://demo.trycloudflare.com/oauth/authorize',
    );
    expect(serverMeta.code_challenge_methods_supported).toEqual(['S256']);

    const resourceMeta = oauthService.getProtectedResourceMetadata(
      'https://demo.trycloudflare.com',
      '/mcp',
    );
    expect(resourceMeta.resource).toBe('https://demo.trycloudflare.com/mcp');
    expect(resourceMeta.authorization_servers).toEqual(['https://demo.trycloudflare.com']);

    // 拦截非法回调协议
    expectWmcErrorCode(
      () =>
        oauthService.registerDynamicClient({
          clientName: 'Bad Client',
          redirectUris: ['javascript:alert(1)'],
        }),
      'OAUTH_INVALID_REQUEST',
    );

    const redirectUri = 'https://gemini.google.com/oauth/callback';
    const client = oauthService.registerDynamicClient({
      clientName: 'Gemini Web',
      redirectUris: [redirectUri],
    });
    expect(client.clientId).toMatch(/^wmc_/);

    const verifier = 'verifier-secret-value-for-oauth21-pkce-flow-0001';
    const challenge = computePkceS256(verifier);
    const validPasscode = configStore.get().publicAuth.oauthPasscode;

    // 错误口令必须被拒
    expectWmcErrorCode(
      () =>
        oauthService.issueAuthorizationCode({
          clientId: client.clientId,
          redirectUri,
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
          passcode: 'wrong-passcode',
        }),
      'AUTH_UNAUTHORIZED',
    );

    // 非 S256 挑战方式必须被拒
    expectWmcErrorCode(
      () =>
        oauthService.issueAuthorizationCode({
          clientId: client.clientId,
          redirectUri,
          codeChallenge: challenge,
          codeChallengeMethod: 'plain',
          passcode: validPasscode,
        }),
      'OAUTH_INVALID_REQUEST',
    );

    // 合法口令签发授权码
    const issued = oauthService.issueAuthorizationCode({
      clientId: client.clientId,
      redirectUri,
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
      scope: 'mcp',
      passcode: validPasscode,
    });
    expect(issued.code.length).toBeGreaterThan(20);

    // 合法 PKCE 校验兑换访问与刷新令牌
    const firstToken = oauthService.exchangeAuthorizationCode({
      code: issued.code,
      clientId: client.clientId,
      redirectUri,
      codeVerifier: verifier,
    });
    expect(firstToken.token_type).toBe('Bearer');
    expect(firstToken.expires_in).toBe(3600);
    expect(firstToken.refresh_token.length).toBeGreaterThan(20);

    // 同一授权码重放必须被拒
    expectWmcErrorCode(
      () =>
        oauthService.exchangeAuthorizationCode({
          code: issued.code,
          clientId: client.clientId,
          redirectUri,
          codeVerifier: verifier,
        }),
      'OAUTH_INVALID_REQUEST',
    );

    // 新签发的 OAuth 访问令牌可通过公网鉴权
    const authConfig = configStore.get().publicAuth;
    expect(
      verifyPublicRequestAuth({
        config: authConfig,
        oauthStore,
        authHeader: `Bearer ${firstToken.access_token}`,
      }),
    ).toEqual({
      ok: true,
      method: 'oauth_token',
      clientId: client.clientId,
    });

    // 刷新令牌并执行轮换：旧访问令牌与旧刷新令牌均失效，新令牌生效
    const refreshedToken = oauthService.refreshAccessToken({
      refreshToken: firstToken.refresh_token,
      clientId: client.clientId,
    });
    expect(refreshedToken.access_token).not.toBe(firstToken.access_token);
    expect(refreshedToken.refresh_token).not.toBe(firstToken.refresh_token);

    expect(
      verifyPublicRequestAuth({
        config: authConfig,
        oauthStore,
        authHeader: `Bearer ${firstToken.access_token}`,
      }).ok,
    ).toBe(false);

    expectWmcErrorCode(
      () =>
        oauthService.refreshAccessToken({
          refreshToken: firstToken.refresh_token,
          clientId: client.clientId,
        }),
      'OAUTH_INVALID_REQUEST',
    );

    expect(
      verifyPublicRequestAuth({
        config: authConfig,
        oauthStore,
        authHeader: `Bearer ${refreshedToken.access_token}`,
      }),
    ).toEqual({
      ok: true,
      method: 'oauth_token',
      clientId: client.clientId,
    });

    // 吊销新令牌后立即无法再通过鉴权
    expect(oauthService.revokeToken(refreshedToken.access_token)).toBe(true);
    expect(
      verifyPublicRequestAuth({
        config: authConfig,
        oauthStore,
        authHeader: `Bearer ${refreshedToken.access_token}`,
      }).ok,
    ).toBe(false);
  });

  it('rotatePublicSecrets 轮换全部公网凭证并吊销全部既有 OAuth 令牌', async () => {
    const before = configStore.get().publicAuth;
    const redirectUri = 'https://client.example.com/cb';
    const client = oauthService.registerDynamicClient({
      clientName: 'Rotate Test Client',
      redirectUris: [redirectUri],
    });

    const verifier = 'rotate-secrets-verifier-token-999999';
    const issued = oauthService.issueAuthorizationCode({
      clientId: client.clientId,
      redirectUri,
      codeChallenge: computePkceS256(verifier),
      codeChallengeMethod: 'S256',
      passcode: before.oauthPasscode,
    });
    const token = oauthService.exchangeAuthorizationCode({
      code: issued.code,
      clientId: client.clientId,
      redirectUri,
      codeVerifier: verifier,
    });

    const after = await rotatePublicSecrets(configStore, oauthStore);

    expect(after.urlSecret).not.toBe(before.urlSecret);
    expect(after.bearerToken).not.toBe(before.bearerToken);
    expect(after.oauthPasscode).not.toBe(before.oauthPasscode);

    // 旧密钥与已签发 OAuth 令牌均失效
    expect(
      verifyPublicRequestAuth({
        config: after,
        oauthStore,
        urlToken: before.urlSecret,
      }).ok,
    ).toBe(false);
    expect(
      verifyPublicRequestAuth({
        config: after,
        oauthStore,
        authHeader: `Bearer ${token.access_token}`,
      }).ok,
    ).toBe(false);

    // 新密钥立即生效
    expect(
      verifyPublicRequestAuth({
        config: after,
        oauthStore,
        urlToken: after.urlSecret,
      }),
    ).toEqual({ ok: true, method: 'url_secret' });
  });

  it('授权页 HTML 转义函数彻底转义潜在 XSS 特殊字符', () => {
    const escaped = escapeHtml(`<script>alert("x'&")</script>`);
    expect(escaped).toBe('&lt;script&gt;alert(&quot;x&#39;&amp;&quot;)&lt;/script&gt;');
  });
});
