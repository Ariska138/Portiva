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
import { createMcpToken, listMcpTokens, resolveMcpToken, revokeMcpToken } from '../src/mcp.js';

describe('token MCP dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await meta.query('TRUNCATE TABLE portal_mcp_tokens, portal_users RESTART IDENTITY CASCADE');
    await createUser('user_mcp');
  });

  after(async () => {
    await closePools();
  });

  test('token asli hanya tampil sekali, tersimpan sebagai hash, dan bisa dicabut', async () => {
    const created = await createMcpToken('user_mcp', 'Agent uji');
    assert.match(created.token, /^mcp_/);
    assert.equal(created.name, 'Agent uji');

    const listed = await listMcpTokens('user_mcp');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].prefix, created.token.slice(0, 12));
    assert.ok(!('token' in listed[0]));

    const resolved = await resolveMcpToken(created.token);
    assert.equal(resolved?.username, 'user_mcp');
    assert.equal(resolved?.id, created.id);

    await revokeMcpToken('user_mcp', created.id);
    assert.equal((await listMcpTokens('user_mcp')).length, 0);
    assert.equal(await resolveMcpToken(created.token), null);
  });

  test('token kedaluwarsa dan token tidak dikenal ditolak', async () => {
    const created = await createMcpToken('user_mcp', 'Kedaluwarsa');
    await meta.query("UPDATE portal_mcp_tokens SET expires_at = now() - interval '1 day' WHERE id = $1", [created.id]);

    assert.equal(await resolveMcpToken(created.token), null);
    assert.equal(await resolveMcpToken('mcp_tidak_ada'), null);
    assert.equal(await resolveMcpToken('bukan_prefix'), null);
  });

  test('maksimal 10 token aktif per akun', async () => {
    for (let i = 0; i < 10; i += 1) {
      await createMcpToken('user_mcp', `Token ${i}`);
    }
    await assert.rejects(
      () => createMcpToken('user_mcp', 'Token 11'),
      (err) => err.status === 400 && /Maksimal 10 token/.test(err.message),
    );
  });

  test('token hanya bisa dicabut oleh pemiliknya', async () => {
    const created = await createMcpToken('user_mcp', 'Milik user_mcp');
    await assert.rejects(
      () => revokeMcpToken('user_lain', created.id),
      (err) => err.status === 404,
    );
    assert.equal((await listMcpTokens('user_mcp')).length, 1);
  });
});
