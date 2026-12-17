// Endpoint POST /query di subdomain dengan database project nyata (role app dan visitor).
import './helpers/env.js';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { skipIntegration, skipReason, closePools, meta } from './integration/helpers.js';

const { admin, ensureSchema, createDatabase, deleteDatabase, revealConnection } = await import('../src/db.js');
const { createApiToken } = await import('../src/api-tokens.js');
const { createApp } = await import('../src/app.js');

const SLUG = 'query_uji';
const HOST = 'query-uji.db.finlup.id';

// Host dan port dari PG_TEST_ADMIN_URL. Klien uji memakai sslmode=disable (cluster lokal tanpa TLS).
const adminUrl = skipIntegration ? null : new URL(process.env.PG_TEST_ADMIN_URL);

function connectAs(role, password) {
  const url = new URL(adminUrl.toString());
  url.username = encodeURIComponent(role);
  url.password = encodeURIComponent(password);
  url.pathname = `/${SLUG}`;
  url.search = '?sslmode=disable';
  return new pg.Client({ connectionString: url.toString() });
}

async function withClient(client, fn) {
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

describe('POST /query di subdomain dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  const app = createApp();
  let owner;
  let readToken;
  let writeToken;

  before(async () => {
    await ensureSchema();
    await admin.query(`DROP DATABASE IF EXISTS ${SLUG}`).catch(() => {});
    await meta.query('DELETE FROM portal_project_token_audit WHERE slug = $1', [SLUG]);
    await meta.query('DELETE FROM portal_project_tokens WHERE slug = $1', [SLUG]);
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await admin.query(`DROP ROLE IF EXISTS ${SLUG}_user`).catch(() => {});

    const created = await createDatabase({ name: SLUG, note: 'uji query' });
    owner = { role: created.user, password: created.password };
    const reveal = await revealConnection(SLUG, 'test');
    // Tabel dibuat owner. Role app dan visitor hanya mendapat hak sesuai provisioning.
    await withClient(connectAs(owner.role, owner.password), (c) =>
      c.query('CREATE TABLE catatan (id int primary key, isi text)'),
    );
    // Schema bernama sama dengan slug (seperti it_learning di dvlup). Tabel di dalamnya diakses tanpa nama schema.
    await withClient(connectAs(owner.role, owner.password), async (c) => {
      await c.query(`CREATE SCHEMA ${SLUG}`);
      await c.query(`CREATE TABLE ${SLUG}.isi_skema (id int primary key, v text)`);
      await c.query(`GRANT USAGE ON SCHEMA ${SLUG} TO ${SLUG}_app, ${SLUG}_visitor`);
      await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${SLUG} TO ${SLUG}_app`);
      await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${SLUG} TO ${SLUG}_visitor`);
    });
    readToken = (await createApiToken({ slug: SLUG, name: 'baca', scope: 'read', actor: 'test' })).token;
    writeToken = (await createApiToken({ slug: SLUG, name: 'tulis', scope: 'read_write', actor: 'test' })).token;
    assert.equal(reveal.access.app.user, `${SLUG}_app`);
  });

  after(async () => {
    await meta.query('DELETE FROM portal_project_token_audit WHERE slug = $1', [SLUG]).catch(() => {});
    await deleteDatabase(SLUG, SLUG).catch(() => {});
    await closePools();
  });

  async function query(token, body, host = HOST) {
    const res = await app.request('/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host, authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  }

  test('token read_write bisa menulis lewat role app', async () => {
    const r = await query(writeToken, { sql: "insert into catatan values ($1, $2)", params: [1, 'halo'] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.equal(r.json.rowCount, 1);
  });

  test('tabel di schema bernama slug bisa diakses tanpa nama schema (search_path)', async () => {
    const w = await query(writeToken, { sql: 'insert into isi_skema values ($1, $2)', params: [7, 'skema'] });
    assert.equal(w.status, 200, JSON.stringify(w.json));
    const r = await query(readToken, { sql: 'select v from isi_skema where id = $1', params: [7] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.rows, [{ v: 'skema' }]);
  });

  test('token read bisa membaca lewat role visitor', async () => {
    const r = await query(readToken, { sql: 'select id, isi from catatan where id = $1', params: [1] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.rows, [{ id: 1, isi: 'halo' }]);
  });

  test('token read ditolak untuk tulis sebelum menyentuh database', async () => {
    const r = await query(readToken, { sql: "insert into catatan values (2, 'x')", params: [] });
    assert.equal(r.status, 403);
  });

  test('token read tetap tidak bisa menulis walau SQL disamarkan (role visitor dibatasi database)', async () => {
    const r = await query(readToken, { sql: 'with x as (select 1) delete from catatan', params: [] });
    assert.equal(r.status, 403, JSON.stringify(r.json));
  });

  test('duplikat primary key menjadi 409', async () => {
    const r = await query(writeToken, { sql: 'insert into catatan values ($1, $2)', params: [1, 'lagi'] });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, '23505');
  });

  test('DDL oleh role app ditolak database (403, tidak punya hak)', async () => {
    const r = await query(writeToken, { sql: 'drop table catatan', params: [] });
    assert.equal(r.status, 403);
  });

  test('lebih dari satu statement ditolak sebelum database', async () => {
    const r = await query(writeToken, { sql: 'select 1; select 2', params: [] });
    assert.equal(r.status, 400);
  });

  test('token project lain di host ini ditolak 403', async () => {
    const r = await query(writeToken, { sql: 'select 1', params: [] }, 'lain-proyek.db.finlup.id');
    assert.equal(r.status, 403);
  });
});
