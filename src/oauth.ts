// OAuth 2.1 minimal untuk MCP (Authorization Code + PKCE, public client).
// Portal menjadi Authorization Server dan Resource Server. Token akses disimpan
// sebagai hash; token asli hanya dikirim ke client saat ditukar.
import crypto from 'node:crypto';
import type { Context } from 'hono';
import { config } from './config.js';
import { PortalError, meta } from './db.js';
import { normalizeMcpScopes, type McpResolved, type McpScope } from './mcp.js';

export const OAUTH_ACCESS_PREFIX = 'pgp_oa_';
export const OAUTH_REFRESH_PREFIX = 'pgp_or_';
export const OAUTH_CODE_PREFIX = 'pgp_oc_';
export const OAUTH_CLIENT_PREFIX = 'pgp_client_';

const ACCESS_TTL_SECONDS = 60 * 60; // 1 jam
const REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 hari
const CODE_TTL_SECONDS = 10 * 60; // 10 menit
const MAX_REDIRECT_URIS = 5;
const MAX_CLIENT_NAME = 80;
const MAX_REDIRECT_URI = 500;

export const OAUTH_SCOPES: McpScope[] = ['read', 'write'];

export interface OAuthClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  createdAt: Date;
}

export interface OAuthTokenSet {
  accessToken: string;
  refreshToken: string;
  scopes: McpScope[];
  expiresIn: number;
  resource: string;
}

export interface OAuthCodeInput {
  clientId: string;
  username: string;
  redirectUri: string;
  scopes: unknown;
  resource: string;
  codeChallenge: string;
}

// Origin publik portal. PORTAL_PUBLIC_ORIGIN diutamakan; jika kosong turunkan dari
// header proxy (Caddy) supaya metadata OAuth tetap benar di produksi maupun lokal.
export function publicOrigin(c: Context): string {
  if (config.publicOrigin) return config.publicOrigin;
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim();
  const proto = forwardedProto || new URL(c.req.url).protocol.replace(':', '');
  const host = c.req.header('x-forwarded-host') || c.req.header('host');
  return host ? `${proto}://${host}` : new URL(c.req.url).origin;
}

export function mcpResourceUrl(c: Context): string {
  return `${publicOrigin(c)}/mcp`;
}

export function protectedResourceMetadataUrl(c: Context): string {
  return `${publicOrigin(c)}/.well-known/oauth-protected-resource/mcp`;
}

export const hashOAuthToken = (token: string): string =>
  crypto.createHash('sha256').update(token).digest('hex');

const randomToken = (prefix: string, bytes = 32): string =>
  prefix + crypto.randomBytes(bytes).toString('base64url');

export const generateAccessToken = () => randomToken(OAUTH_ACCESS_PREFIX);
export const generateRefreshToken = () => randomToken(OAUTH_REFRESH_PREFIX);
export const generateAuthCode = () => randomToken(OAUTH_CODE_PREFIX);
export const generateClientId = () => randomToken(OAUTH_CLIENT_PREFIX, 16);

// ---------------------------------------------------------------- schema

export async function ensureOAuthSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_oauth_clients (
      client_id     text PRIMARY KEY,
      name          text NOT NULL,
      redirect_uris text[] NOT NULL,
      created_at    timestamptz NOT NULL DEFAULT now(),
      last_used_at  timestamptz
    )
  `);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_oauth_codes (
      code_hash      text PRIMARY KEY,
      client_id      text NOT NULL REFERENCES portal_oauth_clients(client_id) ON DELETE CASCADE,
      username       text NOT NULL,
      redirect_uri   text NOT NULL,
      scopes         text[] NOT NULL,
      resource       text NOT NULL,
      code_challenge text NOT NULL,
      expires_at     timestamptz NOT NULL,
      used_at        timestamptz,
      created_at     timestamptz NOT NULL DEFAULT now()
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_oauth_codes_client_idx ON portal_oauth_codes (client_id)');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_oauth_tokens (
      id          bigserial PRIMARY KEY,
      token_hash  text NOT NULL UNIQUE,
      kind        text NOT NULL,
      client_id   text NOT NULL REFERENCES portal_oauth_clients(client_id) ON DELETE CASCADE,
      username    text NOT NULL,
      scopes      text[] NOT NULL,
      resource    text NOT NULL,
      expires_at  timestamptz NOT NULL,
      revoked_at  timestamptz,
      created_at  timestamptz NOT NULL DEFAULT now()
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_oauth_tokens_user_idx ON portal_oauth_tokens (username, kind)');
}

// ---------------------------------------------------------------- validasi client

function parseRedirectUri(value: unknown): string {
  const uri = String(value ?? '').trim();
  if (!uri || uri.length > MAX_REDIRECT_URI) throw new PortalError(400, 'redirect_uri tidak valid.');
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new PortalError(400, 'redirect_uri tidak valid.');
  }
  if (parsed.username || parsed.password) throw new PortalError(400, 'redirect_uri tidak boleh berisi kredensial.');
  if (parsed.hash) throw new PortalError(400, 'redirect_uri tidak boleh berisi fragmen.');
  const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local)) {
    throw new PortalError(400, 'redirect_uri harus HTTPS (HTTP hanya untuk localhost).');
  }
  return uri;
}

export function normalizeRedirectUris(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? [input] : [];
  if (raw.length === 0) throw new PortalError(400, 'redirect_uris wajib diisi minimal satu.');
  if (raw.length > MAX_REDIRECT_URIS) throw new PortalError(400, `Maksimal ${MAX_REDIRECT_URIS} redirect_uris.`);
  const uris = raw.map(parseRedirectUri);
  return [...new Set(uris)];
}

export async function createOAuthClient(input: unknown): Promise<OAuthClient> {
  const body = (input ?? {}) as Record<string, unknown>;
  const name = String(body.client_name ?? body.name ?? '').trim().slice(0, MAX_CLIENT_NAME) || 'MCP Client';
  const redirectUris = normalizeRedirectUris(body.redirect_uris);
  const clientId = generateClientId();
  const { rows } = await meta.query(
    `INSERT INTO portal_oauth_clients (client_id, name, redirect_uris)
     VALUES ($1, $2, $3)
     RETURNING client_id, name, redirect_uris, created_at`,
    [clientId, name, redirectUris],
  );
  return mapClient(rows[0]);
}

export async function getOAuthClient(clientId: unknown): Promise<OAuthClient | null> {
  const id = String(clientId ?? '').trim();
  if (!id) return null;
  const { rows } = await meta.query(
    'SELECT client_id, name, redirect_uris, created_at FROM portal_oauth_clients WHERE client_id = $1',
    [id],
  );
  return rows[0] ? mapClient(rows[0]) : null;
}

function mapClient(row: any): OAuthClient {
  return {
    clientId: row.client_id,
    name: row.name,
    redirectUris: Array.isArray(row.redirect_uris) ? row.redirect_uris : [],
    createdAt: row.created_at,
  };
}

export function assertRedirectUri(client: OAuthClient, redirectUri: unknown): string {
  const uri = String(redirectUri ?? '').trim();
  if (!client.redirectUris.includes(uri)) {
    throw new PortalError(400, 'redirect_uri tidak terdaftar untuk client ini.');
  }
  return uri;
}

export function assertCodeChallenge(value: unknown): string {
  const challenge = String(value ?? '').trim();
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    throw new PortalError(400, 'code_challenge tidak valid.');
  }
  return challenge;
}

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = crypto.createHash('sha256').update(verifier).digest('base64url');
  return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(challenge));
}

// ---------------------------------------------------------------- authorization code

export async function createAuthorizationCode(input: OAuthCodeInput): Promise<{ code: string; expiresIn: number }> {
  const scopes = normalizeMcpScopes(input.scopes);
  const code = generateAuthCode();
  await meta.query(
    `INSERT INTO portal_oauth_codes
       (code_hash, client_id, username, redirect_uri, scopes, resource, code_challenge, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() + ($8::int * interval '1 second'))
     RETURNING code_hash`,
    [
      hashOAuthToken(code),
      input.clientId,
      input.username,
      input.redirectUri,
      scopes,
      input.resource,
      input.codeChallenge,
      CODE_TTL_SECONDS,
    ],
  );
  return { code, expiresIn: CODE_TTL_SECONDS };
}

export interface TokenExchangeInput {
  code: string;
  clientId: string;
  redirectUri: string;
  codeVerifier: string;
  resource?: string | null;
}

export async function exchangeAuthorizationCode(input: TokenExchangeInput): Promise<OAuthTokenSet> {
  const { rows } = await meta.query(
    `UPDATE portal_oauth_codes
     SET used_at = now()
     WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now()
     RETURNING client_id, username, redirect_uri, scopes, resource, code_challenge`,
    [hashOAuthToken(input.code)],
  );
  const row = rows[0];
  if (!row) throw new PortalError(400, 'Kode otorisasi tidak valid atau sudah kedaluwarsa.');
  if (row.client_id !== input.clientId) throw new PortalError(400, 'client_id tidak cocok dengan kode.');
  if (row.redirect_uri !== input.redirectUri) throw new PortalError(400, 'redirect_uri tidak cocok dengan kode.');
  if (input.resource && input.resource !== row.resource) throw new PortalError(400, 'resource tidak cocok dengan kode.');
  if (!verifyPkce(input.codeVerifier, row.code_challenge)) {
    throw new PortalError(400, 'PKCE code_verifier tidak valid.');
  }
  return issueTokens({
    clientId: row.client_id,
    username: row.username,
    scopes: row.scopes,
    resource: row.resource,
  });
}

// ---------------------------------------------------------------- token

interface IssueInput {
  clientId: string;
  username: string;
  scopes: unknown;
  resource: string;
}

async function issueTokens({ clientId, username, scopes, resource }: IssueInput): Promise<OAuthTokenSet> {
  const granted = normalizeMcpScopes(scopes);
  const accessToken = generateAccessToken();
  const refreshToken = generateRefreshToken();
  await meta.query(
    `INSERT INTO portal_oauth_tokens
       (token_hash, kind, client_id, username, scopes, resource, expires_at)
     VALUES ($1, 'access', $2, $3, $4, $5, now() + ($6::int * interval '1 second'))`,
    [hashOAuthToken(accessToken), clientId, username, granted, resource, ACCESS_TTL_SECONDS],
  );
  await meta.query(
    `INSERT INTO portal_oauth_tokens
       (token_hash, kind, client_id, username, scopes, resource, expires_at)
     VALUES ($1, 'refresh', $2, $3, $4, $5, now() + ($6::int * interval '1 second'))`,
    [hashOAuthToken(refreshToken), clientId, username, granted, resource, REFRESH_TTL_SECONDS],
  );
  await meta.query('UPDATE portal_oauth_clients SET last_used_at = now() WHERE client_id = $1', [clientId]).catch(() => {});
  return { accessToken, refreshToken, scopes: granted, expiresIn: ACCESS_TTL_SECONDS, resource };
}

// Rotasi refresh token: token lama langsung dicabut. client_id dicek di dalam UPDATE
// supaya client lain tidak bisa mencabut refresh token milik client ini.
export async function refreshOAuthToken(refreshToken: string, clientId?: string | null): Promise<OAuthTokenSet> {
  const { rows } = await meta.query(
    `UPDATE portal_oauth_tokens
     SET revoked_at = now()
     WHERE token_hash = $1 AND kind = 'refresh' AND revoked_at IS NULL AND expires_at > now()
       AND ($2::text IS NULL OR client_id = $2)
     RETURNING client_id, username, scopes, resource`,
    [hashOAuthToken(refreshToken), clientId || null],
  );
  const row = rows[0];
  if (!row) throw new PortalError(400, 'refresh_token tidak valid, kedaluwarsa, atau bukan milik client_id ini.');
  return issueTokens({ clientId: row.client_id, username: row.username, scopes: row.scopes, resource: row.resource });
}

export async function revokeOAuthToken(token: string): Promise<void> {
  if (!token) return;
  await meta.query(
    'UPDATE portal_oauth_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
    [hashOAuthToken(token)],
  );
}

// Resolver untuk endpoint /mcp. Hanya access token yang diterima di sini.
// `resource` = URL /mcp milik server ini. Token yang diterbitkan untuk resource lain ditolak (audience).
export async function resolveOAuthToken(token: string, resource: string): Promise<McpResolved | null> {
  if (!token.startsWith(OAUTH_ACCESS_PREFIX)) return null;
  const { rows } = await meta.query(
    `SELECT t.id, t.username, t.scopes, t.resource, u.role, u.status
     FROM portal_oauth_tokens t
     JOIN portal_users u ON u.username = t.username
     WHERE t.token_hash = $1 AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > now()
     LIMIT 1`,
    [hashOAuthToken(token)],
  );
  const row = rows[0];
  if (!row || row.status !== 'accepted' || !row.role) return null;
  if (String(row.resource).replace(/\/$/, '') !== resource.replace(/\/$/, '')) return null;
  return {
    id: Number(row.id),
    tokenId: Number(row.id),
    username: row.username,
    scopes: Array.isArray(row.scopes) ? row.scopes : ['read'],
    role: row.role === 'developer' ? 'developer' : 'user',
    ip: null,
    authKind: 'oauth',
  };
}
