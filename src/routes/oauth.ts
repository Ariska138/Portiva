// OAuth 2.1 untuk MCP: metadata discovery, dynamic client registration,
// authorization code + PKCE, token exchange/refresh, dan revoke.
// Endpoint /oauth/* dan /.well-known/* publik (tanpa sesi Clerk).
// Endpoint /api/oauth/authorize memakai sesi Clerk untuk consent user.
import { Hono, type Context } from 'hono';
import { PortalError } from '../db.js';
import { normalizeMcpScopes } from '../mcp.js';
import {
  assertCodeChallenge,
  assertRedirectUri,
  createAuthorizationCode,
  createOAuthClient,
  exchangeAuthorizationCode,
  getOAuthClient,
  mcpResourceUrl,
  publicOrigin,
  refreshOAuthToken,
  revokeOAuthToken,
} from '../oauth.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();
const MAX_BODY = 16 * 1024;

function cors(c: Context): void {
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Access-Control-Allow-Headers', 'content-type, authorization');
  c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  c.header('Access-Control-Max-Age', '600');
}

function noStore(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
}

function oauthError(c: Context, status: 400 | 401, error: string, description: string): Response {
  noStore(c);
  return c.json({ error, error_description: description }, status);
}

function messageOf(err: unknown): string {
  return err instanceof PortalError ? err.message : 'Permintaan OAuth tidak valid.';
}

async function readJson(c: Context): Promise<Record<string, unknown>> {
  const text = await c.req.text();
  if (Buffer.byteLength(text) > MAX_BODY) throw new PortalError(413, 'Body terlalu besar.');
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new PortalError(400, 'Body JSON tidak valid.');
  }
}

async function readForm(c: Context): Promise<URLSearchParams> {
  const text = await c.req.text();
  if (Buffer.byteLength(text) > MAX_BODY) throw new PortalError(413, 'Body terlalu besar.');
  const type = c.req.header('content-type') ?? '';
  if (type.includes('application/json')) {
    const data = text.trim() ? JSON.parse(text) : {};
    return new URLSearchParams(Object.entries(data).map(([k, v]) => [k, String(v ?? '')]));
  }
  return new URLSearchParams(text);
}

function redirectWithError(redirectUri: string, state: string, error: string, description: string): string {
  const url = new URL(redirectUri);
  url.searchParams.set('error', error);
  url.searchParams.set('error_description', description);
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

function redirectWithCode(redirectUri: string, state: string, code: string): string {
  const url = new URL(redirectUri);
  url.searchParams.set('code', code);
  if (state) url.searchParams.set('state', state);
  return url.toString();
}

// ---------------------------------------------------------------- metadata

function protectedResource(c: Context) {
  const origin = publicOrigin(c);
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: ['read', 'write'],
    bearer_methods_supported: ['header'],
    resource_name: 'finlupDB MCP',
  };
}

function authorizationServer(c: Context) {
  const origin = publicOrigin(c);
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: ['read', 'write'],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
  };
}

for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
  router.get(path, (c) => {
    cors(c);
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(protectedResource(c));
  });
  router.options(path, (c) => {
    cors(c);
    return c.body(null, 204);
  });
}

router.get('/.well-known/oauth-authorization-server', (c) => {
  cors(c);
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(authorizationServer(c));
});
router.options('/.well-known/oauth-authorization-server', (c) => {
  cors(c);
  return c.body(null, 204);
});

// ---------------------------------------------------------------- dynamic client registration

router.post('/oauth/register', async (c) => {
  cors(c);
  try {
    const body = await readJson(c);
    if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') {
      throw new PortalError(400, 'Hanya public client (token_endpoint_auth_method=none) yang didukung.');
    }
    if (body.response_types && !(Array.isArray(body.response_types) && body.response_types.every((v) => v === 'code'))) {
      throw new PortalError(400, 'response_types hanya boleh ["code"].');
    }
    if (body.grant_types && !(Array.isArray(body.grant_types) && body.grant_types.every((v) => v === 'authorization_code' || v === 'refresh_token'))) {
      throw new PortalError(400, 'grant_types tidak didukung.');
    }
    const client = await createOAuthClient(body);
    return c.json(
      {
        client_id: client.clientId,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope: 'read write',
      },
      201,
    );
  } catch (err) {
    if (err instanceof PortalError) return oauthError(c, 400, 'invalid_client_metadata', err.message);
    throw err;
  }
});
router.options('/oauth/register', (c) => {
  cors(c);
  return c.body(null, 204);
});

// ---------------------------------------------------------------- authorize

interface AuthorizeInput {
  clientId: string;
  redirectUri: string;
  scopes: ReturnType<typeof normalizeMcpScopes>;
  resource: string;
  challenge: string;
  state: string;
}

function readAuthorizeParams(source: URLSearchParams): Record<string, string> {
  const get = (k: string) => source.get(k) ?? '';
  return {
    client_id: get('client_id'),
    redirect_uri: get('redirect_uri'),
    response_type: get('response_type'),
    scope: get('scope'),
    state: get('state').slice(0, 512),
    code_challenge: get('code_challenge'),
    code_challenge_method: get('code_challenge_method'),
    resource: get('resource'),
  };
}

async function validateAuthorize(c: Context, params: Record<string, string>): Promise<AuthorizeInput> {
  const client = await getOAuthClient(params.client_id);
  if (!client) throw new PortalError(400, 'client_id tidak dikenal.');
  const redirectUri = assertRedirectUri(client, params.redirect_uri);
  if (params.response_type !== 'code') throw new PortalError(400, 'response_type harus "code".');
  if (params.code_challenge_method !== 'S256') throw new PortalError(400, 'code_challenge_method harus S256.');
  const challenge = assertCodeChallenge(params.code_challenge);
  const expected = mcpResourceUrl(c);
  const resource = params.resource || expected;
  if (resource.replace(/\/$/, '') !== expected.replace(/\/$/, '')) {
    throw new PortalError(400, 'resource tidak valid untuk server ini.');
  }
  return {
    clientId: client.clientId,
    redirectUri,
    scopes: normalizeMcpScopes(params.scope),
    resource,
    challenge,
    state: params.state,
  };
}

// Browser agent membuka endpoint ini. Setelah validasi, arahkan ke halaman consent SPA.
router.get('/oauth/authorize', async (c) => {
  const params = readAuthorizeParams(new URL(c.req.url).searchParams);
  let redirectUri = '';
  try {
    const client = await getOAuthClient(params.client_id);
    if (!client) throw new PortalError(400, 'client_id tidak dikenal.');
    redirectUri = assertRedirectUri(client, params.redirect_uri);
  } catch (err) {
    return oauthError(c, 400, 'invalid_request', messageOf(err));
  }
  try {
    await validateAuthorize(c, params);
  } catch (err) {
    return c.redirect(redirectWithError(redirectUri, params.state, 'invalid_request', messageOf(err)), 302);
  }
  const url = new URL(`${publicOrigin(c)}/mcp/authorize`);
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v);
  }
  return c.redirect(url.toString(), 302);
});

// Consent page meminta detail client (sesi Clerk).
router.get('/api/oauth/authorize', async (c) => {
  const params = readAuthorizeParams(new URL(c.req.url).searchParams);
  try {
    const input = await validateAuthorize(c, params);
    const client = await getOAuthClient(input.clientId);
    return c.json({
      client: { id: input.clientId, name: client?.name ?? 'MCP Client' },
      scopes: input.scopes,
      redirectUri: input.redirectUri,
      resource: input.resource,
      state: input.state,
    });
  } catch (err) {
    throw err instanceof PortalError ? err : new PortalError(400, messageOf(err));
  }
});

// User menyetujui atau menolak. Body berisi parameter authorize + decision.
router.post('/api/oauth/authorize', async (c) => {
  const body = (c.get('body') ?? {}) as Record<string, unknown>;
  const source = new URLSearchParams(
    Object.entries(body)
      .filter(([k]) => k !== 'decision')
      .map(([k, v]) => [k, String(v ?? '')]),
  );
  const params = readAuthorizeParams(source);
  const input = await validateAuthorize(c, params);
  if (body.decision !== 'approve') {
    return c.json({ redirect: redirectWithError(input.redirectUri, input.state, 'access_denied', 'Akses ditolak pengguna.') });
  }
  const code = await createAuthorizationCode({
    clientId: input.clientId,
    username: c.get('user'),
    redirectUri: input.redirectUri,
    scopes: input.scopes,
    resource: input.resource,
    codeChallenge: input.challenge,
  });
  return c.json({ redirect: redirectWithCode(input.redirectUri, input.state, code.code) });
});

// ---------------------------------------------------------------- token & revoke

router.post('/oauth/token', async (c) => {
  cors(c);
  noStore(c);
  let form: URLSearchParams;
  try {
    form = await readForm(c);
  } catch (err) {
    return oauthError(c, 400, 'invalid_request', messageOf(err));
  }
  const grantType = form.get('grant_type') ?? '';
  try {
    if (grantType === 'authorization_code') {
      const code = form.get('code') ?? '';
      const clientId = form.get('client_id') ?? '';
      const redirectUri = form.get('redirect_uri') ?? '';
      const verifier = form.get('code_verifier') ?? '';
      if (!code || !clientId || !redirectUri || !verifier) {
        return oauthError(c, 400, 'invalid_request', 'code, client_id, redirect_uri, dan code_verifier wajib diisi.');
      }
      const tokens = await exchangeAuthorizationCode({
        code,
        clientId,
        redirectUri,
        codeVerifier: verifier,
        resource: form.get('resource'),
      });
      return c.json({
        access_token: tokens.accessToken,
        token_type: 'Bearer',
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        scope: tokens.scopes.join(' '),
        resource: tokens.resource,
      });
    }
    if (grantType === 'refresh_token') {
      const refreshToken = form.get('refresh_token') ?? '';
      if (!refreshToken) return oauthError(c, 400, 'invalid_request', 'refresh_token wajib diisi.');
      const tokens = await refreshOAuthToken(refreshToken, form.get('client_id'));
      return c.json({
        access_token: tokens.accessToken,
        token_type: 'Bearer',
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        scope: tokens.scopes.join(' '),
        resource: tokens.resource,
      });
    }
    return oauthError(c, 400, 'unsupported_grant_type', 'grant_type tidak didukung.');
  } catch (err) {
    return oauthError(c, 400, 'invalid_grant', messageOf(err));
  }
});
router.options('/oauth/token', (c) => {
  cors(c);
  return c.body(null, 204);
});

router.post('/oauth/revoke', async (c) => {
  cors(c);
  noStore(c);
  try {
    const form = await readForm(c);
    await revokeOAuthToken(form.get('token') ?? '');
  } catch {
    // RFC 7009: token tidak dikenal tetap dijawab 200.
  }
  return c.json({});
});
router.options('/oauth/revoke', (c) => {
  cors(c);
  return c.body(null, 204);
});

export default router;
