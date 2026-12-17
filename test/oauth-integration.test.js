// Alur OAuth penuh dengan database nyata: register → authorize → token → /mcp (lewat HTTP sungguhan).
// Langkah persetujuan (consent) memakai createAuthorizationCode langsung karena POST /api/oauth/authorize
// memerlukan sesi Clerk; halaman consent SPA diuji manual di browser.
import './helpers/env.js';
import {
  skipIntegration,
  skipReason,
  setupDatabase,
  createUser,
  closePools,
  meta,
} from './integration/helpers.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApp } from '../src/app.js';
import { createAuthorizationCode } from '../src/oauth.js';

const REDIRECT = 'http://localhost:9999/cb';

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

describe('OAuth MCP dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  let server;
  let base;

  before(async () => {
    await setupDatabase();
    const app = createApp();
    await new Promise((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => {
        base = `http://127.0.0.1:${info.port}`;
        resolve();
      });
    });
  });

  beforeEach(async () => {
    await meta.query(
      'TRUNCATE TABLE portal_oauth_tokens, portal_oauth_codes, portal_oauth_clients, portal_mcp_tokens, portal_users RESTART IDENTITY CASCADE',
    );
    await createUser('user_oauth');
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await closePools();
  });

  async function registerClient(name = 'Klien uji') {
    const res = await fetch(`${base}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT] }),
    });
    assert.equal(res.status, 201);
    return res.json();
  }

  // Meniru persetujuan user: kode dibuat untuk akun user_oauth dengan scope dan resource tertentu.
  async function approve(clientId, { scopes = 'read write', challenge, resource = `${base}/mcp` }) {
    const { code } = await createAuthorizationCode({
      clientId,
      username: 'user_oauth',
      redirectUri: REDIRECT,
      scopes: scopes.split(' '),
      resource,
      codeChallenge: challenge,
    });
    return code;
  }

  function tokenRequest(params) {
    return fetch(`${base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
  }

  async function exchange(clientId, code, verifier) {
    return tokenRequest({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier });
  }

  const mcpInit = (token) =>
    fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'uji', version: '1.0.0' } },
      }),
    });

  async function mcpClient(token) {
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: 'uji-oauth', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  test('alur penuh: register → persetujuan → token → /mcp dengan tool sesuai scope', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge });

    const res = await exchange(client.client_id, code, verifier);
    assert.equal(res.status, 200);
    const tokens = await res.json();
    assert.match(tokens.access_token, /^pgp_oa_/);
    assert.match(tokens.refresh_token, /^pgp_or_/);
    assert.equal(tokens.token_type, 'Bearer');
    assert.equal(tokens.expires_in, 3600);
    assert.equal(tokens.scope, 'read write');
    assert.equal(tokens.resource, `${base}/mcp`);

    const mcp = await mcpClient(tokens.access_token);
    try {
      const { tools } = await mcp.listTools();
      const names = tools.map((t) => t.name);
      assert.ok(names.includes('list_projects'));
      // Akun user: tidak ada tool SQL bebas, meski scope write.
      assert.ok(!names.includes('run_write_query'));
      const listed = await mcp.callTool({ name: 'list_projects', arguments: {} });
      assert.notEqual(listed.isError, true);
    } finally {
      await mcp.close().catch(() => {});
    }
  });

  test('scope read saja tidak mendapat tool tulis (dan akun user tidak mendapat tool SQL)', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { scopes: 'read', challenge });
    const tokens = await (await exchange(client.client_id, code, verifier)).json();

    const mcp = await mcpClient(tokens.access_token);
    try {
      const names = (await mcp.listTools()).tools.map((t) => t.name);
      assert.ok(!names.includes('run_read_query'));
      assert.ok(!names.includes('run_write_query'));
    } finally {
      await mcp.close().catch(() => {});
    }
  });

  test('tanpa token atau dengan token tidak dikenal: 401 dengan challenge', async () => {
    const none = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(none.status, 401);
    assert.equal(none.headers.get('www-authenticate'), `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);

    const bogus = await mcpInit('pgp_oa_tidak_ada');
    assert.equal(bogus.status, 401);
    assert.match(bogus.headers.get('www-authenticate'), /error="invalid_token"/);
  });

  test('PKCE salah ditolak, dan kode tetap tidak bisa dipakai ulang', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge });

    const wrong = await exchange(client.client_id, code, crypto.randomBytes(32).toString('base64url'));
    assert.equal(wrong.status, 400);
    assert.equal((await wrong.json()).error, 'invalid_grant');

    // Kode sudah ditandai terpakai pada percobaan pertama.
    const again = await exchange(client.client_id, code, verifier);
    assert.equal(again.status, 400);
  });

  test('client_id atau redirect_uri yang tidak cocok dengan kode ditolak', async () => {
    const client = await registerClient();
    const other = await registerClient('Klien lain');
    const { verifier, challenge } = pkcePair();

    const code1 = await approve(client.client_id, { challenge });
    const wrongClient = await exchange(other.client_id, code1, verifier);
    assert.equal(wrongClient.status, 400);

    const code2 = await approve(client.client_id, { challenge });
    const wrongRedirect = await tokenRequest({
      grant_type: 'authorization_code',
      code: code2,
      client_id: client.client_id,
      redirect_uri: 'http://localhost:9998/cb',
      code_verifier: verifier,
    });
    assert.equal(wrongRedirect.status, 400);
  });

  test('refresh token dirotasi; token lama dan refresh milik client lain ditolak', async () => {
    const client = await registerClient();
    const other = await registerClient('Klien lain');
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge });
    const first = await (await exchange(client.client_id, code, verifier)).json();

    // Client lain tidak boleh mencabut refresh token client ini.
    const foreign = await tokenRequest({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: other.client_id });
    assert.equal(foreign.status, 400);

    const rotated = await tokenRequest({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: client.client_id });
    assert.equal(rotated.status, 200);
    const second = await rotated.json();
    assert.notEqual(second.refresh_token, first.refresh_token);
    assert.match(second.access_token, /^pgp_oa_/);

    const reused = await tokenRequest({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: client.client_id });
    assert.equal(reused.status, 400);

    const mcpOk = await mcpInit(second.access_token);
    assert.equal(mcpOk.status, 200);
  });

  test('revoke membuat access token tidak berlaku di /mcp', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge });
    const tokens = await (await exchange(client.client_id, code, verifier)).json();
    assert.equal((await mcpInit(tokens.access_token)).status, 200);

    const revoked = await fetch(`${base}/oauth/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.access_token }),
    });
    assert.equal(revoked.status, 200);
    assert.equal((await mcpInit(tokens.access_token)).status, 401);
  });

  test('akun yang di-suspend kehilangan akses OAuth meski token belum kedaluwarsa', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge });
    const tokens = await (await exchange(client.client_id, code, verifier)).json();

    await meta.query("UPDATE portal_users SET status = 'suspended' WHERE username = 'user_oauth'");
    assert.equal((await mcpInit(tokens.access_token)).status, 401);
  });

  test('token untuk resource lain (audience berbeda) ditolak di /mcp', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge, resource: 'https://contoh.lain/mcp' });
    const tokens = await (await exchange(client.client_id, code, verifier)).json();
    assert.equal(tokens.resource, 'https://contoh.lain/mcp');
    assert.equal((await mcpInit(tokens.access_token)).status, 401);
  });

  test('access token kedaluwarsa ditolak di /mcp', async () => {
    const client = await registerClient();
    const { verifier, challenge } = pkcePair();
    const code = await approve(client.client_id, { challenge });
    const tokens = await (await exchange(client.client_id, code, verifier)).json();
    await meta.query("UPDATE portal_oauth_tokens SET expires_at = now() - interval '1 minute' WHERE kind = 'access'");
    assert.equal((await mcpInit(tokens.access_token)).status, 401);
  });

  test('token PAT tetap berfungsi berdampingan dengan OAuth', async () => {
    const { createMcpToken } = await import('../src/mcp.js');
    const pat = await createMcpToken('user_oauth', 'PAT uji');
    assert.equal((await mcpInit(pat.token)).status, 200);
  });
});
