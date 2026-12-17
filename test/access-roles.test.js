// Role akses tambahan per project (app: baca dan tulis, visitor: baca saja) dengan database nyata.
import { skipIntegration, skipReason, closePools, meta } from './integration/helpers.js';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

const { admin, ensureSchema, createDatabase, deleteDatabase, revealConnection, resetPassword, addAccessRoles, findProject } =
  await import('../src/db.js');
const { pauseProject, resumeProject } = await import('../src/quota.js');

const SLUG = 'akses_uji';

// Koneksi sebagai role tertentu. Host dan port diambil dari PG_TEST_ADMIN_URL.
function connectAs(role, password, database = SLUG) {
  const url = new URL(process.env.PG_TEST_ADMIN_URL);
  url.username = encodeURIComponent(role);
  url.password = encodeURIComponent(password);
  url.pathname = `/${database}`;
  return new pg.Client({ connectionString: url.toString() });
}

// Memastikan login ditolak, dan menutup klien uji agar tidak ada koneksi yang tertinggal.
async function expectLoginFails(role, password, database = SLUG) {
  const c = connectAs(role, password, database);
  await assert.rejects(c.connect());
  await c.end().catch(() => {});
}

async function withClient(client, fn) {
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function roleExists(name) {
  const { rowCount } = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  return rowCount > 0;
}

async function expectPgError(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, err.message);
    return true;
  });
}

describe('role akses tambahan dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  let owner; // { role, password }
  let access; // { app: {user,password}, visitor: {user,password} }

  before(async () => {
    // Hanya skema registry. Skema saldo tidak diperlukan di sini.
    await ensureSchema();
    await admin.query(`DROP DATABASE IF EXISTS ${SLUG}`).catch(() => {});
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await admin.query(`DROP ROLE IF EXISTS ${SLUG}_user`).catch(() => {});
    const created = await createDatabase({ name: SLUG, note: 'uji' });
    owner = { role: created.user, password: created.password };
    const reveal = await revealConnection(SLUG, 'test');
    access = {
      app: { user: reveal.access.app.user, password: reveal.access.app.password },
      visitor: { user: reveal.access.visitor.user, password: reveal.access.visitor.password },
    };
  });

  after(async () => {
    await deleteDatabase(SLUG, SLUG).catch(() => {});
    await closePools();
  });

  test('registry menyimpan nama role dan koneksi bisa dibuka', async () => {
    const project = await findProject(SLUG);
    assert.equal(project.app_role_name, `${SLUG}_app`);
    assert.equal(project.visitor_role_name, `${SLUG}_visitor`);
    assert.equal(access.app.user, `${SLUG}_app`);
    assert.equal(access.visitor.user, `${SLUG}_visitor`);
  });

  test('owner membuat tabel, lalu app bisa CRUD dan visitor hanya bisa membaca', async () => {
    await withClient(connectAs(owner.role, owner.password), (c) =>
      c.query('CREATE TABLE catatan (id int primary key, isi text)'),
    );
    await withClient(connectAs(access.app.user, access.app.password), async (c) => {
      await c.query("INSERT INTO catatan VALUES (1, 'a')");
      await c.query("UPDATE catatan SET isi = 'b' WHERE id = 1");
      await c.query('DELETE FROM catatan WHERE id = 2');
      const { rows } = await c.query('SELECT isi FROM catatan');
      assert.deepEqual(rows, [{ isi: 'b' }]);
    });
    await withClient(connectAs(access.visitor.user, access.visitor.password), async (c) => {
      const { rows } = await c.query('SELECT count(*)::int AS n FROM catatan');
      assert.equal(rows[0].n, 1);
      await expectPgError(c.query("INSERT INTO catatan VALUES (2, 'x')"), '42501');
      await expectPgError(c.query("DELETE FROM catatan WHERE id = 1"), '42501');
    });
  });

  test('app dan visitor tidak bisa mengubah struktur atau mengakses database lain', async () => {
    await withClient(connectAs(access.app.user, access.app.password), async (c) => {
      await expectPgError(c.query('CREATE TABLE evil (x int)'), '42501');
      await expectPgError(c.query('DROP TABLE catatan'), '42501');
    });
    await withClient(connectAs(access.visitor.user, access.visitor.password), async (c) => {
      await expectPgError(c.query('CREATE TABLE evil2 (x int)'), '42501');
    });
    // Database project lain (dibuat tanpa hak untuk role ini) tidak boleh dimasuki role project ini.
    await admin.query(`CREATE DATABASE ${SLUG}_lain`);
    await admin.query(`REVOKE CONNECT ON DATABASE ${SLUG}_lain FROM PUBLIC`);
    try {
      await expectLoginFails(access.app.user, access.app.password, `${SLUG}_lain`);
      await expectLoginFails(access.visitor.user, access.visitor.password, `${SLUG}_lain`);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${SLUG}_lain`);
    }
  });

  test('pause membekukan ketiga role, dan resume mengembalikannya', async () => {
    const project = await findProject(SLUG);
    await pauseProject(project);
    const frozen = await findProject(SLUG);
    await expectLoginFails(access.app.user, access.app.password);
    await expectLoginFails(access.visitor.user, access.visitor.password);
    await resumeProject(frozen);
    await withClient(connectAs(access.app.user, access.app.password), (c) => c.query('SELECT 1'));
  });

  test('reset password app mengganti password lama dan hanya yang baru yang berlaku', async () => {
    const reset = await resetPassword(SLUG, 'app');
    assert.equal(reset.user, `${SLUG}_app`);
    await expectLoginFails(access.app.user, access.app.password);
    await withClient(connectAs(reset.user, reset.password), (c) => c.query('SELECT 1'));
    access.app.password = reset.password;
  });

  test('addAccessRoles menolak jika role sudah ada', async () => {
    await assert.rejects(addAccessRoles(SLUG, 'test'), (err) => {
      assert.equal(err.status, 409);
      return true;
    });
  });

  test('hapus project menghapus role app dan visitor', async () => {
    assert.equal(await roleExists(`${SLUG}_app`), true);
    await deleteDatabase(SLUG, SLUG);
    assert.equal(await roleExists(`${SLUG}_app`), false);
    assert.equal(await roleExists(`${SLUG}_visitor`), false);
    assert.equal(await roleExists(`${SLUG}_user`), false);
  });
});
