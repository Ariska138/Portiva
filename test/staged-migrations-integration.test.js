// Tes integrasi migrasi staging (stage, apply, rollback) terhadap PostgreSQL sungguhan.
// Sebagian besar tes memakai backup palsu; satu tes memakai backup lokal sungguhan (pg_dump, terenkripsi).
import './helpers/env.js';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

// Backup lokal membaca PG_LOCAL_* dan PG_BACKUP_DIR saat config dimuat, jadi di-set sebelum impor helper.
const testAdminUrl = process.env.PG_TEST_ADMIN_URL;
if (testAdminUrl) {
  const u = new URL(testAdminUrl);
  process.env.PG_LOCAL_HOST = u.hostname;
  process.env.PG_LOCAL_PORT = u.port || '5432';
}
const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stg-backup-'));
process.env.PG_BACKUP_DIR = backupRoot;

const { skipIntegration, skipReason, setupDatabase, closePools, meta } = await import('./integration/helpers.js');

// Impor modul src setelah env uji siap (config.ts membaca env saat dimuat).
const { adminUrlFor, PortalError } = await import('../src/db.js');
const { encryptSecret } = await import('../src/crypto.js');
const { ensureBackupSchema } = await import('../src/backup.js');
const {
  ensureStagedMigrationSchema,
  getStaged,
  listStaged,
  rollbackStaged,
  setBackupRunnerForTests,
  stageMigration,
} = await import('../src/staged-migrations.ts');

const SLUG = 'stgtest';
const OWNER_ROLE = 'stgtest_owner';
const ACTOR = 'dev1';

let backupCalls = 0;
let backupMode = 'ok';

async function tableExists(name) {
  const c = new pg.Client({ connectionString: adminUrlFor(SLUG) });
  await c.connect();
  try {
    const { rows } = await c.query("SELECT to_regclass($1) AS t", [`public.${name}`]);
    return rows[0].t !== null;
  } finally {
    await c.end();
  }
}

async function registryVersions() {
  const c = new pg.Client({ connectionString: adminUrlFor(SLUG) });
  await c.connect();
  try {
    // Tabel dimiliki role project: GRANT lalu SET ROLE, sama seperti jalur produksi.
    await c.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`);
    await c.query(`SET ROLE ${OWNER_ROLE}`);
    const { rows } = await c.query('SELECT version FROM app_schema_migrations ORDER BY version');
    return rows.map((r) => r.version);
  } finally {
    await c.end();
  }
}

describe('migrasi staging terhadap PostgreSQL', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
    await ensureBackupSchema(); // sama seperti main() di server.ts
    await ensureStagedMigrationSchema();
    const admin = new pg.Client({ connectionString: adminUrlFor('postgres') });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${SLUG} WITH (FORCE)`);
      await admin.query(`CREATE ROLE ${OWNER_ROLE} NOLOGIN`).catch(() => {});
      await admin.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`);
      await admin.query(`CREATE DATABASE ${SLUG} OWNER ${OWNER_ROLE}`);
    } finally {
      await admin.end();
    }
    // Skema registry versi seperti di project sungguhan (dibuat oleh pemilik tabel).
    const base = new pg.Client({ connectionString: adminUrlFor(SLUG) });
    await base.connect();
    try {
      await base.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`);
      await base.query(`SET ROLE ${OWNER_ROLE}`);
      await base.query(`CREATE TABLE app_schema_migrations (
        version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
      await base.query('CREATE TABLE app_users (id serial PRIMARY KEY, name text)');
    } finally {
      await base.end();
    }
    // Role project yang bisa login (untuk pg_dump): mewarisi hak owner, seperti role akses project.
    const role = new pg.Client({ connectionString: adminUrlFor('postgres') });
    await role.connect();
    try {
      await role.query(`DROP ROLE IF EXISTS ${SLUG}_user`);
      await role.query(`CREATE ROLE ${SLUG}_user LOGIN PASSWORD 'stg-test-pw' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
      await role.query(`GRANT ${OWNER_ROLE} TO ${SLUG}_user`);
    } finally {
      await role.end();
    }
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, status, password_enc)
       VALUES ($1, $1, $1 || '_user', 'created', 'owner1', $2, 'active', $3)`,
      [SLUG, OWNER_ROLE, encryptSecret('stg-test-pw')],
    );
    setBackupRunnerForTests(async () => {
      backupCalls += 1;
      if (backupMode === 'fail') return { id: null, status: 'failed' };
      return { id: 900 + backupCalls, status: 'ok' };
    });
  });

  after(async () => {
    setBackupRunnerForTests(null);
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]).catch(() => {});
    fs.rmSync(backupRoot, { recursive: true, force: true });
    const admin = new pg.Client({ connectionString: adminUrlFor('postgres') });
    await admin.connect();
    try {
      await admin.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`).catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS ${SLUG} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${SLUG}_user`);
      await admin.query(`DROP ROLE IF EXISTS ${OWNER_ROLE}`);
    } finally {
      await admin.end();
    }
    await closePools();
  });

  test('stage yang valid langsung diterapkan, dengan backup dan catatan versi', async () => {
    backupMode = 'ok';
    const r = await stageMigration(SLUG, {
      name: 'tambah_kolom',
      sql: 'ALTER TABLE app_users ADD COLUMN nick text;',
      down: 'ALTER TABLE app_users DROP COLUMN nick;',
      actor: ACTOR,
    });
    assert.equal(r.status, 'applied');
    assert.ok(r.backupId, 'backup pengaman harus dicatat');
    assert.equal(r.errors.length, 0);
    const row = await getStaged(SLUG, r.id);
    assert.equal(row.status, 'applied');
    assert.equal(row.has_down, true);
    assert.equal(row.backup_id, r.backupId);
    assert.deepEqual(await registryVersions(), [`stage:${r.id}:tambah_kolom`]);
  });

  test('SQL yang berisi DO ditolak: status rejected dan tidak ada perubahan pada database', async () => {
    const before = backupCalls;
    const r = await stageMigration(SLUG, {
      name: 'jahat',
      sql: "DO $$ BEGIN EXECUTE 'CREATE TABLE bocor (id int)'; END $$;",
      actor: ACTOR,
    });
    assert.equal(r.status, 'rejected');
    assert.match(r.errors.join('\n'), /DoStmt/);
    assert.equal(backupCalls, before, 'tidak boleh ada backup untuk SQL yang ditolak');
    assert.equal(await tableExists('bocor'), false);
  });

  test('dry-run gagal membuat stage ditolak tanpa mengubah database', async () => {
    const r = await stageMigration(SLUG, {
      name: 'tabel_tidak_ada',
      sql: 'ALTER TABLE tidak_ada ADD COLUMN x int;',
      actor: ACTOR,
    });
    assert.equal(r.status, 'rejected');
    assert.match(r.errors.join('\n'), /Dry-run gagal/);
    const row = await getStaged(SLUG, r.id);
    assert.equal(row.status, 'rejected');
  });

  test('backup pengaman gagal: migrasi tidak dijalankan dan baris ditandai failed', async () => {
    backupMode = 'fail';
    try {
      await assert.rejects(
        stageMigration(SLUG, { name: 'backup_gagal', sql: 'CREATE TABLE t_backup_gagal (id int);', actor: ACTOR }),
        (err) => err instanceof PortalError && err.status === 502,
      );
    } finally {
      backupMode = 'ok';
    }
    assert.equal(await tableExists('t_backup_gagal'), false);
    const rows = await listStaged(SLUG);
    const failed = rows.find((x) => x.name === 'backup_gagal');
    assert.equal(failed.status, 'failed');
  });

  test('rollback tanpa SQL pembalik ditolak dan mengarahkan ke backup', async () => {
    const r = await stageMigration(SLUG, { name: 'tanpa_down', sql: 'CREATE TABLE t_tanpa_down (id int);', actor: ACTOR });
    assert.equal(r.status, 'applied');
    await assert.rejects(rollbackStaged(SLUG, r.id, ACTOR), (err) => err instanceof PortalError && err.status === 409 && /backup pengaman/.test(err.message));
    assert.equal(await tableExists('t_tanpa_down'), true);
  });

  test('rollback hanya untuk migrasi terbaru: yang lebih lama ditolak', async () => {
    const older = await stageMigration(SLUG, {
      name: 'lama',
      sql: 'CREATE TABLE t_lama (id int);',
      down: 'DROP TABLE t_lama;',
      actor: ACTOR,
    });
    await stageMigration(SLUG, { name: 'baru', sql: 'CREATE TABLE t_baru (id int);', down: 'DROP TABLE t_baru;', actor: ACTOR });
    await assert.rejects(rollbackStaged(SLUG, older.id, ACTOR), (err) => err instanceof PortalError && err.status === 409 && /lebih baru/.test(err.message));
    assert.equal(await tableExists('t_lama'), true);
  });

  test('rollback migrasi terbaru menjalankan SQL pembalik dan menghapus catatan versinya', async () => {
    const latest = await stageMigration(SLUG, {
      name: 'terbaru_rollback',
      sql: 'CREATE TABLE t_rb (id int);',
      down: 'DROP TABLE t_rb;',
      actor: ACTOR,
    });
    assert.equal(await tableExists('t_rb'), true);
    const out = await rollbackStaged(SLUG, latest.id, ACTOR);
    assert.equal(out.status, 'rolled_back');
    assert.equal(await tableExists('t_rb'), false);
    const row = await getStaged(SLUG, latest.id);
    assert.equal(row.status, 'rolled_back');
    assert.equal(
      (await registryVersions()).includes(`stage:${latest.id}:terbaru_rollback`),
      false,
    );
  });

  test('SQL pembalik yang gagal: transaksi di-rollback dan status kembali applied', async () => {
    const r = await stageMigration(SLUG, {
      name: 'down_rusak',
      sql: 'CREATE TABLE t_down_rusak (id int);',
      down: 'DROP TABLE tidak_ada_sama_sekali;',
      actor: ACTOR,
    });
    assert.equal(r.status, 'applied');
    await assert.rejects(rollbackStaged(SLUG, r.id, ACTOR), (err) => err instanceof PortalError && err.status === 422);
    assert.equal(await tableExists('t_down_rusak'), true);
    const row = await getStaged(SLUG, r.id);
    assert.equal(row.status, 'applied');
    assert.match(row.error, /Rollback gagal/);
  });

  test('log project mencatat stage, apply, dan rollback', async () => {
    const { rows } = await meta.query(
      "SELECT action FROM portal_logs WHERE slug = $1 AND action LIKE 'migration.%' ORDER BY id",
      [SLUG],
    );
    const actions = rows.map((r) => r.action);
    assert.ok(actions.includes('migration.stage'));
    assert.ok(actions.includes('migration.apply'));
    assert.ok(actions.includes('migration.rollback'));
    assert.ok(actions.includes('migration.failed'));
  });

  test('backup pengaman lokal sungguhan: pg_dump terenkripsi tersimpan di server, tanpa R2', async () => {
    setBackupRunnerForTests(null);
    try {
      const r = await stageMigration(SLUG, { name: 'backup_lokal', sql: 'CREATE TABLE t_backup_lokal (id int);', actor: ACTOR });
      assert.equal(r.status, 'applied');
      assert.ok(r.backupId, 'backup lokal harus tercatat');
      const { rows } = await meta.query('SELECT status, remote_key, file_path FROM portal_backups WHERE id = $1', [r.backupId]);
      assert.equal(rows[0].status, 'ok');
      assert.equal(rows[0].remote_key, null, 'backup lokal tidak diunggah ke R2');
      assert.ok(rows[0].file_path.startsWith(backupRoot), 'file backup berada di PG_BACKUP_DIR');
      assert.ok(fs.statSync(rows[0].file_path).size > 0, 'file backup tidak kosong');
      assert.equal(await tableExists('t_backup_lokal'), true);
    } finally {
      setBackupRunnerForTests(async () => ({ id: 0, status: 'ok' }));
    }
  });
});
