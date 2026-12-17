// Endpoint MCP untuk agent AI eksternal + pengelolaan token di halaman Akun.
// /mcp memakai token MCP (bukan sesi Clerk), jadi berada di luar requireAuth /api.
import { Hono, type Context } from 'hono';
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import { mcpResourceUrl, protectedResourceMetadataUrl, resolveOAuthToken, OAUTH_ACCESS_PREFIX } from '../oauth.js';
import {
  buildMcpServer,
  createMcpToken,
  listMcpTokens,
  resolveMcpToken,
  revokeMcpToken,
  type McpPrincipal,
  type McpRole,
} from '../mcp.js';
import type { AppEnv } from '../shared/types.js';

interface McpAuthExtra {
  username?: string;
  tokenId?: number;
  role?: McpRole;
  ip?: string | null;
  authKind?: 'pat' | 'oauth';
}

const handler = createMcpHandler(
  (ctx) => {
    const extra = (ctx.authInfo?.extra ?? {}) as McpAuthExtra;
    if (!extra.username || !extra.tokenId) throw new Error('Konteks autentikasi MCP hilang.');
    const principal: McpPrincipal = {
      username: extra.username,
      tokenId: Number(extra.tokenId),
      scopes: ctx.authInfo?.scopes ?? ['read', 'write'],
      role: extra.role === 'developer' ? 'developer' : 'user',
      ip: extra.ip ?? null,
      authKind: extra.authKind ?? 'pat',
    };
    return buildMcpServer(principal);
  },
  { legacy: 'stateless', onerror: (err) => console.error('[mcp]', err.message) },
);

const router = new Hono<AppEnv>();

function bearer(header: string | undefined): string {
  if (!header || !header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

// 401 dengan challenge RFC 9728: klien OAuth (mis. mcp-remote) membaca resource_metadata untuk mulai login.
function unauthorized(c: Context<AppEnv>, token: string): Response {
  const parts = [`resource_metadata="${protectedResourceMetadataUrl(c)}"`];
  if (token) parts.push('error="invalid_token"');
  c.header('WWW-Authenticate', `Bearer ${parts.join(', ')}`);
  c.header('Cache-Control', 'no-store');
  return c.json({ error: 'Token MCP atau OAuth tidak valid, kedaluwarsa, atau sudah dicabut.' }, 401);
}

// Endpoint agent. Stateless: satu instance MCP per request, token menentukan akun.
// Dua jenis token: token PAT (mcp_...) dari halaman Akun, dan access token OAuth (pgp_oa_...).
router.all('/mcp', async (c) => {
  const token = bearer(c.req.header('authorization'));
  const resolved = !token
    ? null
    : token.startsWith(OAUTH_ACCESS_PREFIX)
      ? await resolveOAuthToken(token, mcpResourceUrl(c))
      : await resolveMcpToken(token);
  if (!resolved) return unauthorized(c, token);
  const ip =
    c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
    c.req.header('x-real-ip') ||
    null;
  const authInfo: AuthInfo = {
    token,
    clientId: resolved.username,
    scopes: resolved.scopes,
    expiresAt: undefined,
    extra: {
      username: resolved.username,
      tokenId: resolved.id,
      role: resolved.role,
      ip,
      authKind: resolved.authKind ?? 'pat',
    },
  };
  const response = await handler.fetch(c.req.raw, { authInfo });
  response.headers.set('cache-control', 'no-store');
  return response;
});

// ---------------------------------------------------------------- token UI

router.get('/api/mcp/tokens', async (c) => {
  return c.json(await listMcpTokens(c.get('user')));
});

router.post('/api/mcp/tokens', async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await createMcpToken(c.get('user'), body.name), 201);
});

router.delete('/api/mcp/tokens/:id', async (c) => {
  return c.json(await revokeMcpToken(c.get('user'), c.req.param('id')));
});

export default router;
