// Endpoint "ask" untuk Caddy (on-demand TLS): aturan akses lokal dan jawaban per host.
import './helpers/env.js';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
// Helper integrasi harus di-import sebelum src/db.ts: pool meta dibuat saat modul itu dimuat.
import { skipIntegration, skipReason, setupDatabase, closePools, meta } from './integration/helpers.js';
import { isLocalAskRequest } from '../src/caddy-ask.ts';
import { createApp } from '../src/app.ts';

const NO_HEADERS = {};
const LOCAL_ENV = { incoming: { socket: { remoteAddress: '127.0.0.1' } } };
const REMOTE_ENV = { incoming: { socket: { remoteAddress: '203.0.113.7' } } };

describe('isLocalAskRequest', () => {
  test('loopback tanpa header penerusan diizinkan', () => {
    assert.equal(isLocalAskRequest('127.0.0.1', NO_HEADERS), true);
    assert.equal(isLocalAskRequest('::1', NO_HEADERS), true);
    assert.equal(isLocalAskRequest('::ffff:127.0.0.1', NO_HEADERS), true);
  });

  test('alamat lain ditolak, termasuk jika alamatnya tidak diketahui', () => {
    assert.equal(isLocalAskRequest('203.0.113.7', NO_HEADERS), false);
    assert.equal(isLocalAskRequest(undefined, NO_HEADERS), false);
    assert.equal(isLocalAskRequest('', NO_HEADERS), false);
  });

  test('permintaan yang diteruskan (ada header penerusan) ditolak meski dari loopback', () => {
    assert.equal(isLocalAskRequest('127.0.0.1', { forwardedFor: '203.0.113.7' }), false);
    assert.equal(isLocalAskRequest('127.0.0.1', { realIp: '203.0.113.7' }), false);
    assert.equal(isLocalAskRequest('127.0.0.1', { forwarded: 'for=203.0.113.7' }), false);
  });
});

describe('GET /internal/caddy-ask (tanpa database)', () => {
  const app = createApp();

  test('dari alamat luar: 403', async () => {
    const res = await app.request('/internal/caddy-ask?domain=dvlup.db.finlup.id', {}, REMOTE_ENV);
    assert.equal(res.status, 403);
  });

  test('tanpa info koneksi (tidak diketahui): 403', async () => {
    const res = await app.request('/internal/caddy-ask?domain=dvlup.db.finlup.id');
    assert.equal(res.status, 403);
  });

  test('loopback dengan header X-Forwarded-For: 403', async () => {
    const res = await app.request(
      '/internal/caddy-ask?domain=dvlup.db.finlup.id',
      { headers: { 'x-forwarded-for': '203.0.113.7' } },
      LOCAL_ENV,
    );
    assert.equal(res.status, 403);
  });

  test('host di luar bentuk <label>.<base> ditolak tanpa menyentuh database: 404', async () => {
    for (const domain of ['db.finlup.id', 'evil.com', 'a.b.db.finlup.id', 'x.db.finlup.id.evil.com', '', undefined]) {
      const url = domain === undefined ? '/internal/caddy-ask' : `/internal/caddy-ask?domain=${encodeURIComponent(domain)}`;
      const res = await app.request(url, {}, LOCAL_ENV);
      assert.equal(res.status, 404, `domain ${JSON.stringify(domain)} seharusnya 404`);
    }
  });
});

describe('GET /internal/caddy-ask (dengan database)', { skip: skipIntegration ? skipReason : false }, () => {
  const app = createApp();
  const SLUG = 'askuji';

  before(async () => {
    await setupDatabase();
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, status)
       VALUES ($1, $1, $1 || '_user', 'created', 'owner1', NULL, 'active')`,
      [SLUG],
    );
  });

  after(async () => {
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]).catch(() => {});
    await closePools();
  });

  test('project terdaftar: 200', async () => {
    const res = await app.request('/internal/caddy-ask?domain=askuji.db.finlup.id', {}, LOCAL_ENV);
    assert.equal(res.status, 200);
  });

  test('label valid tapi project belum terdaftar: 404 (tidak dibuatkan sertifikat)', async () => {
    const res = await app.request('/internal/caddy-ask?domain=acak-tidak-ada.db.finlup.id', {}, LOCAL_ENV);
    assert.equal(res.status, 404);
  });

  test('project terdaftar tetap dijawab 200 walau statusnya dijeda (sertifikat tidak berganti)', async () => {
    await meta.query("UPDATE portal_projects SET status = 'paused' WHERE slug = $1", [SLUG]);
    const res = await app.request('/internal/caddy-ask?domain=askuji.db.finlup.id', {}, LOCAL_ENV);
    assert.equal(res.status, 200);
    await meta.query("UPDATE portal_projects SET status = 'active' WHERE slug = $1", [SLUG]);
  });
});
