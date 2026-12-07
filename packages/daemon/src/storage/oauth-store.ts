import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isSqlRecord, readSqlFlag, readSqlNullableString, readSqlString } from './sqlite-row.js';

export interface OAuthClientRecord {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  createdAt: string;
}

export interface RegisterOAuthClientInput {
  clientId?: string | undefined;
  clientName: string;
  redirectUris: string[];
}

export interface OAuthCodeRecord {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  expiresAt: string;
  used: boolean;
}

export interface SaveOAuthCodeInput {
  code: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope: string;
  expiresAt: string;
}

export interface OAuthTokenRecord {
  accessToken: string;
  refreshToken: string | null;
  clientId: string;
  scope: string;
  expiresAt: string;
  revoked: boolean;
  createdAt: string;
}

export interface SaveOAuthTokenInput {
  accessToken: string;
  refreshToken?: string | null | undefined;
  clientId: string;
  scope: string;
  expiresAt: string;
  createdAt?: string | undefined;
}

function parseRedirectUris(jsonText: string): string[] {
  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function mapClientRow(raw: unknown): OAuthClientRecord | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  return {
    clientId: readSqlString(raw, 'client_id'),
    clientName: readSqlString(raw, 'client_name'),
    redirectUris: parseRedirectUris(readSqlString(raw, 'redirect_uris_json')),
    createdAt: readSqlString(raw, 'created_at'),
  };
}

function mapCodeRow(raw: unknown): OAuthCodeRecord | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  return {
    code: readSqlString(raw, 'code'),
    clientId: readSqlString(raw, 'client_id'),
    redirectUri: readSqlString(raw, 'redirect_uri'),
    codeChallenge: readSqlString(raw, 'code_challenge'),
    codeChallengeMethod: readSqlString(raw, 'code_challenge_method'),
    scope: readSqlString(raw, 'scope'),
    expiresAt: readSqlString(raw, 'expires_at'),
    used: readSqlFlag(raw, 'used'),
  };
}

function mapTokenRow(raw: unknown): OAuthTokenRecord | null {
  if (!isSqlRecord(raw)) {
    return null;
  }
  return {
    accessToken: readSqlString(raw, 'access_token'),
    refreshToken: readSqlNullableString(raw, 'refresh_token'),
    clientId: readSqlString(raw, 'client_id'),
    scope: readSqlString(raw, 'scope'),
    expiresAt: readSqlString(raw, 'expires_at'),
    revoked: readSqlFlag(raw, 'revoked'),
    createdAt: readSqlString(raw, 'created_at'),
  };
}

export class OAuthStore {
  private readonly db: DatabaseSync;

  public constructor(db: DatabaseSync) {
    this.db = db;
  }

  public registerClient(input: RegisterOAuthClientInput): OAuthClientRecord {
    const clientId = input.clientId?.trim() || `wmc_${randomUUID().replace(/-/g, '')}`;
    const createdAt = new Date().toISOString();
    const redirectUris = [...input.redirectUris];

    this.db
      .prepare(
        `INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(client_id) DO UPDATE SET
           client_name = excluded.client_name,
           redirect_uris_json = excluded.redirect_uris_json`,
      )
      .run(clientId, input.clientName, JSON.stringify(redirectUris), createdAt);

    return {
      clientId,
      clientName: input.clientName,
      redirectUris,
      createdAt,
    };
  }

  public getClient(clientId: string): OAuthClientRecord | null {
    const row: unknown = this.db
      .prepare(
        `SELECT client_id, client_name, redirect_uris_json, created_at
         FROM oauth_clients
         WHERE client_id = ?`,
      )
      .get(clientId);
    return mapClientRow(row);
  }

  public saveCode(input: SaveOAuthCodeInput): OAuthCodeRecord {
    this.db
      .prepare(
        `INSERT INTO oauth_codes (
           code, client_id, redirect_uri, code_challenge,
           code_challenge_method, scope, expires_at, used
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        input.code,
        input.clientId,
        input.redirectUri,
        input.codeChallenge,
        input.codeChallengeMethod,
        input.scope,
        input.expiresAt,
      );

    return {
      code: input.code,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: input.codeChallengeMethod,
      scope: input.scope,
      expiresAt: input.expiresAt,
      used: false,
    };
  }

  public consumeCode(code: string, now = new Date()): OAuthCodeRecord | null {
    const nowIso = now.toISOString();
    // 原子单次消费：同时校验未使用与未过期，避免授权码被重放
    const updateResult = this.db
      .prepare(
        `UPDATE oauth_codes
         SET used = 1
         WHERE code = ? AND used = 0 AND expires_at > ?`,
      )
      .run(code, nowIso);

    if (Number(updateResult.changes) !== 1) {
      return null;
    }

    const row: unknown = this.db
      .prepare(
        `SELECT code, client_id, redirect_uri, code_challenge,
                code_challenge_method, scope, expires_at, used
         FROM oauth_codes
         WHERE code = ?`,
      )
      .get(code);
    return mapCodeRow(row);
  }

  public saveToken(input: SaveOAuthTokenInput): OAuthTokenRecord {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const refreshToken = input.refreshToken ?? null;

    this.db
      .prepare(
        `INSERT INTO oauth_tokens (
           access_token, refresh_token, client_id, scope,
           expires_at, revoked, created_at
         ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        input.accessToken,
        refreshToken,
        input.clientId,
        input.scope,
        input.expiresAt,
        createdAt,
      );

    return {
      accessToken: input.accessToken,
      refreshToken,
      clientId: input.clientId,
      scope: input.scope,
      expiresAt: input.expiresAt,
      revoked: false,
      createdAt,
    };
  }

  public verifyAccessToken(accessToken: string, now = new Date()): OAuthTokenRecord | null {
    const nowIso = now.toISOString();
    const row: unknown = this.db
      .prepare(
        `SELECT access_token, refresh_token, client_id, scope,
                expires_at, revoked, created_at
         FROM oauth_tokens
         WHERE access_token = ? AND revoked = 0 AND expires_at > ?`,
      )
      .get(accessToken, nowIso);
    return mapTokenRow(row);
  }

  public verifyRefreshToken(refreshToken: string): OAuthTokenRecord | null {
    const row: unknown = this.db
      .prepare(
        `SELECT access_token, refresh_token, client_id, scope,
                expires_at, revoked, created_at
         FROM oauth_tokens
         WHERE refresh_token = ? AND revoked = 0`,
      )
      .get(refreshToken);
    return mapTokenRow(row);
  }

  public revokeToken(accessToken: string): boolean {
    const result = this.db
      .prepare(
        `UPDATE oauth_tokens
         SET revoked = 1
         WHERE access_token = ? AND revoked = 0`,
      )
      .run(accessToken);
    return Number(result.changes) > 0;
  }

  public revokeAllTokens(): number {
    const result = this.db
      .prepare(
        `UPDATE oauth_tokens
         SET revoked = 1
         WHERE revoked = 0`,
      )
      .run();
    return Number(result.changes);
  }
}
