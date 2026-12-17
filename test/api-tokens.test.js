// Token API per project: format, hash, validasi input, dan siklus hidup (dengan database nyata bila PG_TEST_ADMIN_URL diset).
import './helpers/env.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { skipIntegration, skipReason, setupDatabase, resetTables, closePools, meta } from './integration/helpers.js';
import {
  API_TOKEN_MAX_ACTIVE, API_TOKEN_PREFIX, apiTokenStatus, createApiToken, generateApiToken, hashApiToken,
  listApiTokens, parseExpiryDays, parseScope, parseTables, revokeApiToken, verifyApiToken,
} from '../src/api-tokens.js';

test('token: prefix, panjang, dan acak', () => {
  const a = generateApiToken();
  const b = generateApiToken();
  assert.ok(a.startsWith(API_TOKEN_PREFIX));
  assert.ok(a.length >= 50);
  assert.notEqual(a, b);
});

test('hashApiToken deterministik dan bukan token asli', () => {
  const t = generateApiToken();
  assert.equal(hashApiToken(t), hashApiToken(t));
  assert.equal(hashApiToken(t).length, 64);
  assert.notEqual(hashApiToken(t), t);
});

test('apiTokenStatus: dicabut lebih dulu, lalu kedaluwarsa', () => {
  const future = new Date(Date.now() + 60_000);
  const past = new Date(Date.now() - 60_000);
  assert.equal(apiTokenStatus({ revoked_at: new Date(), expires_at: future }), 'revoked');
  assert.equal(apiTokenStatus({ revoked_at: null, expires_at: past }), 'expired');
  assert.equal(apiTokenStatus({ revoked_at: null, expires_at: future }), 'active');
});

test('parseScope: default read, hanya nilai yang dikenal', () => {
  assert.equal(parseScope(undefined), 'read');
  assert.equal(parseScope('read_write'), 'read_write');
  assert.throws(() => parseScope('write'), (e) => e.status === 400);
  assert.throws(() => parseScope(['read']), (e) => e.status === 400);
});

test('parseExpiryDays: default 90, batas 1 sampai 365', () => {
  assert.equal(parseExpiryDays(undefined), 90);
  assert.equal(parseExpiryDays(365), 365);
  assert.throws(() => parseExpiryDays(0), (e) => e.status === 400);
  assert.throws(() => parseExpiryDays(366), (e) => e.status === 400);
  assert.throws(() => parseExpiryDays(1.5), (e) => e.status === 400);
});

test('parseTables: null untuk semua tabel, nama harus valid dan unik', () => {
  assert.equal(parseTables(undefined), null);
  assert.equal(parseTables([]), null);
  assert.deepEqual(parseTables(['orders', 'orders', 'items']), ['orders', 'items']);
  assert.throws(() => parseTables(['orders; drop']), (e) => e.status === 400);
  assert.throws(() => parseTables('orders'), (e) => e.status === 400);
  assert.throws(() => parseTables(Array.from({ length: 51 }, (_, i) => `t${i}`)), (e) => e.status === 400);
});

describe('token API dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  const SLUG = 'proj_api1';

  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
    await meta.query('DELETE FROM portal_project_token_audit');
    await meta.query('DELETE FROM portal_project_tokens');
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, status)
       VALUES ($1, $1, $1 || '_user', 'created', 'owner1', 'user', 'active')`,
      [SLUG],
    );
  });

  after(async () => {
    await closePools();
  });

  test('buat token: token asli hanya di respons, database hanya simpan hash', async () => {
    const created = await createApiToken({ slug: SLUG, name: 'Vercel', actor: 'owner1' });
    assert.ok(created.token.startsWith(API_TOKEN_PREFIX));
    const { rows } = await meta.query('SELECT token_hash, prefix FROM portal_project_tokens WHERE id = $1', [created.id]);
    assert.equal(rows[0].token_hash, hashApiToken(created.token));
    assert.ok(!JSON.stringify(rows[0]).includes(created.token));
    const listed = await listApiTokens(SLUG);
    assert.equal(listed.length, 1);
    assert.ok(!('token' in listed[0]));
    assert.equal(listed[0].status, 'active');
  });

  test('verifikasi token aktif mengembalikan project dan scope', async () => {
    const created = await createApiToken({ slug: SLUG, name: 'baca', scope: 'read', tables: ['orders'], actor: 'owner1' });
    const v = await verifyApiToken(created.token);
    assert.equal(v.slug, SLUG);
    assert.equal(v.scope, 'read');
    assert.deepEqual(v.tables, ['orders']);
    assert.equal(v.projectStatus, 'active');
  });

  test('token dicabut langsung ditolak', async () => {
    const created = await createApiToken({ slug: SLUG, name: 'x', actor: 'owner1' });
    await revokeApiToken({ slug: SLUG, id: created.id, actor: 'owner1' });
    assert.equal(await verifyApiToken(created.token), null);
    await assert.rejects(revokeApiToken({ slug: SLUG, id: created.id, actor: 'owner1' }), (e) => e.status === 404);
  });

  test('token kedaluwarsa ditolak', async () => {
    const created = await createApiToken({ slug: SLUG, name: 'lama', actor: 'owner1' });
    await meta.query("UPDATE portal_project_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1", [created.id]);
    assert.equal(await verifyApiToken(created.token), null);
    const [row] = await listApiTokens(SLUG);
    assert.equal(row.status, 'expired');
  });

  test('token tidak dikenal atau salah prefix ditolak', async () => {
    assert.equal(await verifyApiToken(generateApiToken()), null);
    assert.equal(await verifyApiToken('mcp_abcdefghijklmnopqrstuvwxyz'), null);
  });

  test('batas token aktif per project', async () => {
    for (let i = 0; i < API_TOKEN_MAX_ACTIVE; i += 1) {
      await createApiToken({ slug: SLUG, name: `t${i}`, actor: 'owner1' });
    }
    await assert.rejects(createApiToken({ slug: SLUG, name: 'ke-enam', actor: 'owner1' }), (e) => e.status === 400);
  });

  test('token project lain tidak bisa dicabut dari project ini', async () => {
    const created = await createApiToken({ slug: SLUG, name: 'x', actor: 'owner1' });
    await assert.rejects(revokeApiToken({ slug: 'proj_lain', id: created.id, actor: 'owner1' }), (e) => e.status === 404);
  });

  test('hapus project ikut menghapus token (ON DELETE CASCADE)', async () => {
    await createApiToken({ slug: SLUG, name: 'x', actor: 'owner1' });
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    const { rows } = await meta.query('SELECT count(*)::int AS n FROM portal_project_tokens WHERE slug = $1', [SLUG]);
    assert.equal(rows[0].n, 0);
  });
});
