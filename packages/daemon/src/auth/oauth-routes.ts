import { isWmcError } from '@wmc/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { renderAuthorizeErrorPage, renderAuthorizePage } from './authorize-page.js';
import {
  extractOAuthClientId,
  isJsonRequest,
  readFormOrJsonBody,
  setHtmlSecurityHeaders,
  setTokenSecurityHeaders,
  toOAuthHttpStatus,
} from './oauth-http-helpers.js';
import type { OAuthService } from './oauth-service.js';

export interface OAuthRouterDeps {
  readonly oauthService: OAuthService;
  readonly getIssuerBaseUrl: (reqUrl: string, headers: Headers) => string;
}

const PROTECTED_RESOURCE_PREFIX = '/.well-known/oauth-protected-resource';

const RegisterClientBodySchema = z.object({
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string().min(1)).min(1),
});

export function createOAuthRouter(deps: OAuthRouterDeps): Hono {
  const app = new Hono();

  app.get('/.well-known/oauth-authorization-server', (c) => {
    const issuerBaseUrl = deps.getIssuerBaseUrl(c.req.url, c.req.raw.headers);
    return c.json(deps.oauthService.getServerMetadata(issuerBaseUrl), 200);
  });

  app.get(PROTECTED_RESOURCE_PREFIX, (c) => {
    const issuerBaseUrl = deps.getIssuerBaseUrl(c.req.url, c.req.raw.headers);
    return c.json(deps.oauthService.getProtectedResourceMetadata(issuerBaseUrl), 200);
  });

  app.get(`${PROTECTED_RESOURCE_PREFIX}/*`, (c) => {
    const issuerBaseUrl = deps.getIssuerBaseUrl(c.req.url, c.req.raw.headers);
    const pathname = new URL(c.req.url).pathname;
    const resourcePath = pathname.startsWith(PROTECTED_RESOURCE_PREFIX)
      ? pathname.slice(PROTECTED_RESOURCE_PREFIX.length)
      : '';
    return c.json(deps.oauthService.getProtectedResourceMetadata(issuerBaseUrl, resourcePath), 200);
  });

  app.post('/oauth/register', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: 'invalid_client_metadata', error_description: '请求体 JSON 格式无效' },
        400,
      );
    }

    const parsed = RegisterClientBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: 'invalid_client_metadata',
          error_description: '客户端动态注册参数无效，必须包含非空 redirect_uris 数组',
        },
        400,
      );
    }

    try {
      const record = deps.oauthService.registerDynamicClient({
        clientName: parsed.data.client_name,
        redirectUris: parsed.data.redirect_uris,
      });

      return c.json(
        {
          client_id: record.clientId,
          client_name: record.clientName,
          redirect_uris: record.redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          client_id_issued_at: Math.floor(Date.parse(record.createdAt) / 1000),
        },
        201,
      );
    } catch (error: unknown) {
      if (isWmcError(error)) {
        return c.json(
          { error: 'invalid_client_metadata', error_description: error.message },
          toOAuthHttpStatus(error.statusCode),
        );
      }
      return c.json({ error: 'server_error', error_description: '客户端注册失败' }, 500);
    }
  });

  app.get('/oauth/authorize', (c) => {
    setHtmlSecurityHeaders(c);

    const responseType = c.req.query('response_type') ?? '';
    const clientId = c.req.query('client_id') ?? '';
    const redirectUri = c.req.query('redirect_uri') ?? '';
    const codeChallenge = c.req.query('code_challenge') ?? '';
    const codeChallengeMethod = c.req.query('code_challenge_method') ?? 'S256';
    const scope = c.req.query('scope') ?? 'mcp';
    const state = c.req.query('state');

    if (responseType !== 'code') {
      return c.html(renderAuthorizeErrorPage('仅支持 response_type=code 授权模式'), 400);
    }
    if (codeChallengeMethod !== 'S256' || codeChallenge.trim().length === 0) {
      return c.html(renderAuthorizeErrorPage('缺少有效的 PKCE S256 参数'), 400);
    }

    try {
      const client = deps.oauthService.validateAuthorizeClient(clientId, redirectUri);
      const html = renderAuthorizePage({
        clientName: client.clientName,
        clientId: client.clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        state,
      });
      return c.html(html, 200);
    } catch (error: unknown) {
      const message = isWmcError(error) ? error.message : '授权请求参数校验失败';
      const status = isWmcError(error) ? toOAuthHttpStatus(error.statusCode) : 400;
      return c.html(renderAuthorizeErrorPage(message), status);
    }
  });

  app.post('/oauth/authorize', async (c) => {
    const wantsJson = isJsonRequest(c);
    if (wantsJson) {
      setTokenSecurityHeaders(c);
    } else {
      setHtmlSecurityHeaders(c);
    }

    let fields: Record<string, string>;
    try {
      fields = await readFormOrJsonBody(c);
    } catch (error: unknown) {
      const message = isWmcError(error) ? error.message : '请求体解析失败';
      return wantsJson
        ? c.json({ error: 'invalid_request', error_description: message }, 400)
        : c.html(renderAuthorizeErrorPage(message), 400);
    }

    const responseType = fields.response_type ?? 'code';
    const clientId = fields.client_id ?? '';
    const redirectUri = fields.redirect_uri ?? '';
    const codeChallenge = fields.code_challenge ?? '';
    const codeChallengeMethod = fields.code_challenge_method ?? 'S256';
    const scope = fields.scope ?? 'mcp';
    const state = fields.state;
    const passcode = fields.passcode ?? '';

    if (responseType !== 'code') {
      const message = '仅支持 response_type=code 授权模式';
      return wantsJson
        ? c.json({ error: 'unsupported_response_type', error_description: message }, 400)
        : c.html(renderAuthorizeErrorPage(message), 400);
    }

    let clientName = clientId;
    try {
      const client = deps.oauthService.validateAuthorizeClient(clientId, redirectUri);
      clientName = client.clientName;
    } catch (error: unknown) {
      const message = isWmcError(error) ? error.message : '客户端或回调地址校验失败';
      const status = isWmcError(error) ? toOAuthHttpStatus(error.statusCode) : 400;
      return wantsJson
        ? c.json({ error: 'invalid_request', error_description: message }, status)
        : c.html(renderAuthorizeErrorPage(message), status);
    }

    try {
      const issued = deps.oauthService.issueAuthorizationCode({
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod,
        scope,
        passcode,
      });

      const callbackUrl = new URL(redirectUri);
      callbackUrl.searchParams.set('code', issued.code);
      if (state !== undefined && state.length > 0) {
        callbackUrl.searchParams.set('state', state);
      }

      return c.redirect(callbackUrl.toString(), 302);
    } catch (error: unknown) {
      if (isWmcError(error) && error.code === 'AUTH_UNAUTHORIZED') {
        if (wantsJson) {
          return c.json({ error: 'access_denied', error_description: error.message }, 401);
        }
        return c.html(
          renderAuthorizePage({
            clientName,
            clientId,
            redirectUri,
            codeChallenge,
            codeChallengeMethod,
            scope,
            state,
            errorMessage: error.message,
          }),
          401,
        );
      }

      const message = isWmcError(error) ? error.message : '签发授权码失败';
      const status = isWmcError(error) ? toOAuthHttpStatus(error.statusCode) : 400;
      return wantsJson
        ? c.json({ error: 'invalid_request', error_description: message }, status)
        : c.html(renderAuthorizeErrorPage(message), status);
    }
  });

  app.post('/oauth/token', async (c) => {
    setTokenSecurityHeaders(c);

    let fields: Record<string, string>;
    try {
      fields = await readFormOrJsonBody(c);
    } catch (error: unknown) {
      const message = isWmcError(error) ? error.message : '请求体解析失败';
      return c.json({ error: 'invalid_request', error_description: message }, 400);
    }

    const grantType = fields.grant_type ?? '';
    const clientId = extractOAuthClientId(c, fields);
    try {
      if (grantType === 'authorization_code') {
        const tokenResponse = deps.oauthService.exchangeAuthorizationCode({
          code: fields.code ?? '',
          clientId,
          redirectUri: fields.redirect_uri ?? '',
          codeVerifier: fields.code_verifier ?? '',
        });
        return c.json(tokenResponse, 200);
      }

      if (grantType === 'refresh_token') {
        const tokenResponse = deps.oauthService.refreshAccessToken({
          refreshToken: fields.refresh_token ?? '',
          clientId: clientId.length > 0 ? clientId : undefined,
        });
        return c.json(tokenResponse, 200);
      }

      return c.json(
        {
          error: 'unsupported_grant_type',
          error_description: '仅支持 authorization_code 与 refresh_token 授权类型',
        },
        400,
      );
    } catch (error: unknown) {
      if (isWmcError(error)) {
        const oauthError = error.statusCode === 403 ? 'access_denied' : 'invalid_grant';
        return c.json(
          { error: oauthError, error_description: error.message },
          toOAuthHttpStatus(error.statusCode),
        );
      }
      return c.json({ error: 'server_error', error_description: '令牌签发失败' }, 500);
    }
  });

  app.post('/oauth/revoke', async (c) => {
    setTokenSecurityHeaders(c);

    let fields: Record<string, string>;
    try {
      fields = await readFormOrJsonBody(c);
    } catch (error: unknown) {
      const message = isWmcError(error) ? error.message : '请求体解析失败';
      return c.json({ error: 'invalid_request', error_description: message }, 400);
    }

    const token = fields.token ?? '';
    const revoked = token.length > 0 ? deps.oauthService.revokeToken(token) : false;
    return c.json({ revoked }, 200);
  });

  return app;
}
