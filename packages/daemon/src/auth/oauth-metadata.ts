import { WmcError } from '@wmc/shared';

export interface OAuthServerMetadata {
  readonly issuer: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly registration_endpoint: string;
  readonly revocation_endpoint: string;
  readonly response_types_supported: readonly ['code'];
  readonly grant_types_supported: readonly ['authorization_code', 'refresh_token'];
  readonly code_challenge_methods_supported: readonly ['S256'];
  readonly token_endpoint_auth_methods_supported: readonly ['none'];
}

export interface OAuthProtectedResourceMetadata {
  readonly resource: string;
  readonly authorization_servers: readonly string[];
  readonly bearer_methods_supported: readonly ['header'];
}

export function normalizeIssuerUrl(issuerBaseUrl: string): string {
  return issuerBaseUrl.trim().replace(/\/+$/, '');
}

export function buildOAuthServerMetadata(issuerBaseUrl: string): OAuthServerMetadata {
  const base = normalizeIssuerUrl(issuerBaseUrl);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  };
}

export function buildOAuthProtectedResourceMetadata(
  issuerBaseUrl: string,
  resourcePath?: string,
): OAuthProtectedResourceMetadata {
  const base = normalizeIssuerUrl(issuerBaseUrl);
  const trimmedPath = resourcePath?.trim() ?? '';
  const normalizedPath =
    trimmedPath === '' || trimmedPath === '/'
      ? ''
      : trimmedPath.startsWith('/')
        ? trimmedPath
        : `/${trimmedPath}`;

  return {
    resource: `${base}${normalizedPath}`,
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
  };
}

export function validateOAuthRedirectUri(rawUri: string): string {
  const trimmed = rawUri.trim();
  if (trimmed.length === 0) {
    throw new WmcError('OAUTH_INVALID_REQUEST', '回调地址 redirect_uri 不能为空');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WmcError('OAUTH_INVALID_REQUEST', `回调地址格式无效: ${trimmed}`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new WmcError('OAUTH_INVALID_REQUEST', `回调地址仅支持 http/https 协议: ${trimmed}`);
  }

  if (parsed.hash.length > 0) {
    throw new WmcError('OAUTH_INVALID_REQUEST', '回调地址不允许包含 # 片段标识');
  }

  return trimmed;
}
