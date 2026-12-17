// Jalur token API dengan database nyata: pembatasan tabel, aturan WHERE, pembatas kegagalan token per IP, dan project dijeda.
// Lewat HTTP (app.request) ke /v1 dan /query di subdomain. Butuh PG_TEST_ADMIN_URL (cluster dev), di-skip bila kosong.
import './helpers/env.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

if (process.env.PG_TEST_ADMIN_URL) {
  const url = new URL(process.env.PG_TEST_ADMIN_URL);
  process.env.PG_LOCAL_HOST = url.hostname;
  process.env.PG_LOCAL_PORT = url.port || '5432';
  process.env.PG_BACKUP_DIR = mkdtempSync(join(tmpdir(), 'guard-backup-'));
}
const { skipIntegration, skipReason, setupDatabase, closePools, meta } = await import('./integration/helpers.js');

const { admin, createDatabase, deleteDatabase } = await import('../src/db.js');
const { createApiToken } = await import('../src/api-tokens.js');
const { resetAuthFailures } = await import('../src/api-v1.js');
const { createApp } = await import('../src/app.js');

const SLUG = 'guard_uji';
const HOST = 'guard-uji.db.finlup.id';
const adminUrl = skipIntegration ? null : new URL(process.env.PG_TEST_ADMIN_URL);

function connectAs(role, password) {
  const url = new URL(adminUrl.toString());
  url.username = encodeURIComponent(role);
  url.password = encodeURIComponent(password);
  url.pathname = `/${SLUG}`;
  url.search = '?sslmode=disable';
  return new pg.Client({ connectionString: url.toString() });
}

describe('guardrail token API di database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  const app = createApp();
  let owner;
  const tok = {};

  async function query(token, body, { host = HOST, ip = '192.0.2.10' } = {}) {
    const res = await app.request('/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host, authorization: `Bearer ${token}`, 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  async function v1(path, token, ip = '192.0.2.10') {
    const res = await app.request(path, { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': ip } });
    return { status: res.status, json: await res.json() };
  }

  before(async () => {
    await setupDatabase();
    await (await import('../src/backup.js')).ensureBackupSchema();
    await (await import('../src/staged-migrations.js')).ensureStagedMigrationSchema();
    resetAuthFailures();
    await admin.query(`DROP DATABASE IF EXISTS ${SLUG}`).catch(() => {});
    await meta.query('DELETE FROM portal_project_token_audit WHERE slug = $1', [SLUG]);
    await meta.query('DELETE FROM portal_project_tokens WHERE slug = $1', [SLUG]);
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await admin.query(`DROP ROLE IF EXISTS ${SLUG}_user`).catch(() => {});

    const created = await createDatabase({ name: SLUG, note: 'uji guardrail' });
    owner = { role: created.user, password: created.password };
    const c = connectAs(owner.role, owner.password);
    await c.connect();
    try {
      // Tabel di public mendapat hak default untuk role app dan visitor.
      await c.query('CREATE TABLE produk (id int primary key, nama text)');
      await c.query('CREATE TABLE pelanggan (id int primary key, nama text)');
      await c.query("INSERT INTO produk VALUES (1, 'buku'), (2, 'pena')");
      await c.query("INSERT INTO pelanggan VALUES (1, 'budi')");
    } finally {
      await c.end();
    }

    tok.readAll = (await createApiToken({ slug: SLUG, name: 'baca-semua', scope: 'read', actor: 'test' })).token;
    tok.readProduk = (await createApiToken({ slug: SLUG, name: 'baca-produk', scope: 'read', tables: ['produk'], actor: 'test' })).token;
    tok.writeAll = (await createApiToken({ slug: SLUG, name: 'tulis-semua', scope: 'read_write', actor: 'test' })).token;
    tok.writeProduk = (await createApiToken({ slug: SLUG, name: 'tulis-produk', scope: 'read_write', tables: ['produk'], actor: 'test' })).token;
  });

  async function central(token, endpoint, body, slug = SLUG, host = 'cloud.finlup.id') {
    return app.request(`/v1/projects/${slug}/${endpoint}`, {
      method: 'POST',
      headers: { host, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  test('portal memeriksa host, project, scope, tabel dan kedaluwarsa', async () => {
    const body = { sql: 'select $1::int as ok', params: [1] };
    const result = await central(tok.readAll, 'query', body);
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).rows, [{ ok: 1 }]);
    const positional = await central(tok.readAll, 'query', { sql: 'select 1 as id, 2 as id', rowMode: 'array' });
    assert.deepEqual((await positional.json()).rows, [[1, 2]]);
    assert.equal((await central(tok.readAll, 'query', body, SLUG, HOST)).status, 404);
    assert.equal((await central(tok.readAll, 'query', { sql: 'delete from produk where id=1' })).status, 403);
    assert.equal((await central(tok.readProduk, 'query', { sql: 'select * from pelanggan' })).status, 403);
    const expired = await createApiToken({ slug: SLUG, name: 'expired', scope: 'read', actor: 'test' });
    await meta.query("UPDATE portal_project_tokens SET expires_at=now()-interval '1 day' WHERE slug=$1 AND name='expired'", [SLUG]);
    assert.equal((await central(expired.token, 'query', body)).status, 401);
  });

  test('portal mengisolasi migrasi per project dan scope', async () => {
    const { token } = await createApiToken({ slug: SLUG, name: 'ddl', scope: 'migrate', actor: 'test' });
    for (const endpoint of ['query', 'migrate', 'migrate/stage']) {
      const credential = endpoint === 'query' ? tok.readAll : token;
      assert.equal((await central(credential, endpoint, {}, 'other_project')).status, 403);
      assert.equal((await central(endpoint === 'query' ? token : tok.writeAll, endpoint, {})).status, 403);
    }
    assert.equal((await central(token, 'migrate', { version: 'unknown' })).status, 404);
    const stage = await central(token, 'migrate/stage', { name: 'create_demo', sql: 'CREATE TABLE demo (id integer PRIMARY KEY)' });
    assert.equal(stage.status, 201, await stage.text());
  });

  after(async () => {
    await meta.query('DELETE FROM portal_project_token_audit WHERE slug = $1', [SLUG]).catch(() => {});
    await deleteDatabase(SLUG, SLUG).catch(() => {});
    resetAuthFailures();
    await closePools();
  });

  test('/query: token dengan daftar tabel tidak bisa membaca tabel lain (403)', async () => {
    const r = await query(tok.readProduk, { sql: 'select * from pelanggan', params: [] });
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.match(r.json.error, /"pelanggan"/);
  });

  test('/query: JOIN ke tabel di luar daftar ditolak (403)', async () => {
    const r = await query(tok.readProduk, { sql: 'select p.nama from produk p join pelanggan c on c.id = p.id', params: [] });
    assert.equal(r.status, 403, JSON.stringify(r.json));
  });

  test('/query: tabel di daftar tetap bisa dibaca', async () => {
    const r = await query(tok.readProduk, { sql: 'select id, nama from produk where id = $1', params: [1] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.rows, [{ id: 1, nama: 'buku' }]);
  });

  test('/query: UPDATE tabel di luar daftar token tulis ditolak (403)', async () => {
    const r = await query(tok.writeProduk, { sql: "update pelanggan set nama = 'x' where id = 1", params: [] });
    assert.equal(r.status, 403, JSON.stringify(r.json));
  });

  test('/query: DELETE tanpa WHERE ditolak (400) dan data tetap utuh', async () => {
    const r = await query(tok.writeAll, { sql: 'delete from produk', params: [] });
    assert.equal(r.status, 400, JSON.stringify(r.json));
    const check = await query(tok.readAll, { sql: 'select count(*)::int as n from produk', params: [] });
    assert.equal(check.json.rows[0].n, 2);
  });

  test('/query: DELETE dengan WHERE 1 = 1 ditolak (400) dan data tetap utuh', async () => {
    const r = await query(tok.writeAll, { sql: 'delete from produk where 1 = 1', params: [] });
    assert.equal(r.status, 400, JSON.stringify(r.json));
    const check = await query(tok.readAll, { sql: 'select count(*)::int as n from produk', params: [] });
    assert.equal(check.json.rows[0].n, 2);
  });

  test('/query: DELETE dengan WHERE yang merujuk kolom lolos (rowCount 0 bila tidak cocok)', async () => {
    const r = await query(tok.writeProduk, { sql: 'delete from produk where id = $1', params: [999] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.rowCount, 0);
  });

  test('/query: token read menulis lewat CTE ditolak 403 (tidak sampai database)', async () => {
    const r = await query(tok.readAll, { sql: "with w as (insert into produk values (9, 'x') returning id) select * from w", params: [] });
    assert.equal(r.status, 403, JSON.stringify(r.json));
  });

  test('/v1: daftar tabel hanya menampilkan tabel di daftar token', async () => {
    const r = await v1(`/v1/projects/${SLUG}/tables`, tok.readProduk);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.items.map((t) => t.name), ['produk']);
  });

  test('/v1: baca baris tabel di luar daftar ditolak (403)', async () => {
    const r = await v1(`/v1/projects/${SLUG}/tables/pelanggan/rows`, tok.readProduk);
    assert.equal(r.status, 403, JSON.stringify(r.json));
  });

  test('pembatas kegagalan token: IP yang terus memakai token salah diblokir 429', async () => {
    const ip = '198.51.100.77';
    for (let i = 0; i < 30; i++) {
      const r = await v1(`/v1/projects/${SLUG}/tables`, 'pgp_pj_salah', ip);
      assert.equal(r.status, 401, `percobaan ${i + 1}`);
    }
    const blocked = await v1(`/v1/projects/${SLUG}/tables`, tok.readAll, ip);
    assert.equal(blocked.status, 429, 'IP yang sudah diblokir juga ditolak meski token benar');
    // IP lain tetap bisa.
    const other = await v1(`/v1/projects/${SLUG}/tables`, tok.readAll, '198.51.100.78');
    assert.equal(other.status, 200);
    resetAuthFailures();
  });

  test('project dijeda: token ditolak 403 walau token dan scope benar', async () => {
    await meta.query("UPDATE portal_projects SET status = 'paused' WHERE slug = $1", [SLUG]);
    try {
      const r = await query(tok.readAll, { sql: 'select 1 as x', params: [] });
      assert.equal(r.status, 403, JSON.stringify(r.json));
      const v = await v1(`/v1/projects/${SLUG}/tables`, tok.readAll);
      assert.equal(v.status, 403, JSON.stringify(v.json));
    } finally {
      await meta.query("UPDATE portal_projects SET status = 'active' WHERE slug = $1", [SLUG]);
    }
    const back = await query(tok.readAll, { sql: 'select 1 as x', params: [] });
    assert.equal(back.status, 200);
  });
});
