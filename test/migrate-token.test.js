// Token scope migrate: aturan scope dan masa berlaku, daftar migrasi, dan eksekusi migrasi terhadap PostgreSQL.
import './helpers/env.js';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { skipIntegration, skipReason, setupDatabase, closePools, meta } from './integration/helpers.js';
import { adminUrlFor, PortalError } from '../src/db.js';
import { createApiToken, parseExpiryDays, parseScope, verifyApiToken } from '../src/api-tokens.js';
import { checksumOf, findProjectMigration, PROJECT_MIGRATION_DIRS, readProjectMigration, runProjectMigration } from '../src/project-migrations.js';

const SLUG = 'migtest';
const OWNER_ROLE = 'migtest_owner';

describe('aturan scope dan masa berlaku', () => {
  test('scope migrate dikenali; scope lain yang tidak dikenal ditolak', () => {
    assert.equal(parseScope('migrate'), 'migrate');
    assert.equal(parseScope(undefined), 'read');
    assert.throws(() => parseScope('admin'), (err) => err instanceof PortalError && err.status === 400);
  });

  test('token migrate maksimal 90 hari, atau lifetime', () => {
    assert.equal(parseExpiryDays(90, 'migrate'), 90);
    assert.equal(parseExpiryDays(undefined, 'migrate'), 90);
    assert.throws(() => parseExpiryDays(91, 'migrate'), /1 sampai 90 hari/);
    assert.equal(parseExpiryDays('lifetime', 'migrate'), null);
  });

  test('scope lain tetap sampai 365 hari dan boleh lifetime', () => {
    assert.equal(parseExpiryDays(365, 'read_write'), 365);
    assert.equal(parseExpiryDays('lifetime', 'read'), null);
    assert.throws(() => parseExpiryDays(366, 'read'), /1 sampai 365 hari/);
  });
});

describe('daftar migrasi project', () => {
  test('hanya versi yang terdaftar untuk project itu yang ditemukan', () => {
    assert.ok(findProjectMigration('dvlup', '001_schema_v1'));
    assert.ok(findProjectMigration('dvlup', '003_course_format_config'));
    // 002 sengaja tidak terdaftar: dijalankan manual oleh owner.
    assert.equal(findProjectMigration('dvlup', '002_migrate_legacy_progress'), null);
    assert.equal(findProjectMigration('projek-lain', '001_schema_v1'), null);
    assert.equal(findProjectMigration('dvlup', '../../etc/passwd'), null);
    assert.equal(findProjectMigration('dvlup', undefined), null);
  });

  test('file migrasi bisa dibaca dan checksum-nya cocok dengan isi file', async () => {
    const m = findProjectMigration('dvlup', '001_schema_v1');
    const { sql, checksum } = await readProjectMigration(m);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS app_schema_migrations/);
    assert.equal(checksum, checksumOf(sql));
    assert.match(checksum, /^[0-9a-f]{64}$/);
  });
});

describe('migrasi terhadap PostgreSQL', { skip: skipIntegration ? skipReason : false }, () => {
  let project;

  before(async () => {
    await setupDatabase();
    const admin = new pg.Client({ connectionString: adminUrlFor('postgres') });
    await admin.connect();
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${SLUG} WITH (FORCE)`);
      await admin.query(`CREATE ROLE ${OWNER_ROLE} NOLOGIN`).catch(() => {});
      // PG16: OWNER hanya bisa diset jika admin anggota role itu (sama dengan createDatabase di src/db.ts).
      await admin.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`);
      await admin.query(`CREATE DATABASE ${SLUG} OWNER ${OWNER_ROLE}`);
    } finally {
      await admin.end();
    }
    // Tabel dasar seperti di produksi (sudah ada sebelum 001): pengguna dan sesi lama.
    const base = new pg.Client({ connectionString: adminUrlFor(SLUG) });
    await base.connect();
    try {
      // Pemilik tabel harus role owner project, sama seperti di produksi (ALTER butuh kepemilikan).
      await base.query(`SET ROLE ${OWNER_ROLE}`);
      await base.query(`CREATE TABLE app_users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE, name text, avatar_url text,
        password_hash text NOT NULL, xp integer NOT NULL DEFAULT 0, streak integer NOT NULL DEFAULT 0,
        completed_lessons integer[] NOT NULL DEFAULT '{}', completed_challenges text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
      await base.query(`CREATE TABLE app_sessions (
        token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
    } finally {
      await base.end();
    }
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, status)
       VALUES ($1, $1, $1 || '_user', 'created', 'owner1', $2, 'active')`,
      [SLUG, OWNER_ROLE],
    );
    project = { slug: SLUG, db_name: SLUG, role_name: `${SLUG}_user`, owner_role: OWNER_ROLE };
    // Daftarkan migtest untuk tes route. Database uji ini sengaja tidak memakai nama project sungguhan (dvlup).
    PROJECT_MIGRATION_DIRS[SLUG] = 'dvlup';
  });

  after(async () => {
    delete PROJECT_MIGRATION_DIRS[SLUG];
    await meta.query('DELETE FROM portal_project_tokens WHERE slug = $1', [SLUG]).catch(() => {});
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]).catch(() => {});
    const admin = new pg.Client({ connectionString: adminUrlFor('postgres') });
    await admin.connect();
    try {
      await admin.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`).catch(() => {});
      await admin.query(`DROP DATABASE IF EXISTS ${SLUG} WITH (FORCE)`);
      await admin.query(`DROP ROLE IF EXISTS ${OWNER_ROLE}`);
    } finally {
      await admin.end();
    }
    await closePools();
  });

  test('token migrate bisa dibuat dan diverifikasi dengan scope-nya', async () => {
    await assert.rejects(
      createApiToken({ slug: SLUG, name: 'terlalu-lama', scope: 'migrate', expiresInDays: 120, actor: 'owner1' }),
      (err) => err instanceof PortalError && err.status === 400,
    );
    const created = await createApiToken({ slug: SLUG, name: 'migrasi-ci', scope: 'migrate', expiresInDays: 30, actor: 'owner1' });
    const verified = await verifyApiToken(created.token);
    assert.equal(verified.scope, 'migrate');
    assert.equal(verified.slug, SLUG);
  });

  test('pertama kali diterapkan, lalu dijalankan ulang dilewati', async () => {
    const m001 = findProjectMigration('dvlup', '001_schema_v1');
    const first = await runProjectMigration(project, m001);
    assert.equal(first.status, 'applied');

    const again = await runProjectMigration(project, m001);
    assert.equal(again.status, 'skipped');
    assert.equal(again.checksum, first.checksum);
  });

  test('file yang checksum-nya berbeda dengan yang tercatat ditolak (409)', async () => {
    const m001 = findProjectMigration('dvlup', '001_schema_v1');
    const admin = new pg.Client({ connectionString: adminUrlFor(SLUG) });
    await admin.connect();
    try {
      // Pemilik tabel (role project), bukan portal_admin: sama seperti jalur produksi (GRANT lalu SET ROLE).
      await admin.query(`GRANT ${OWNER_ROLE} TO CURRENT_USER`);
      await admin.query(`SET ROLE ${OWNER_ROLE}`);
      await admin.query("UPDATE app_schema_migrations SET checksum = 'tidak-cocok' WHERE version = '001_schema_v1'");
      await assert.rejects(runProjectMigration(project, m001), (err) => err instanceof PortalError && err.status === 409);
      await admin.query('UPDATE app_schema_migrations SET checksum = NULL WHERE version = $1', ['001_schema_v1']);
      const adopted = await runProjectMigration(project, m001);
      assert.equal(adopted.status, 'skipped');
    } finally {
      await admin.end();
    }
  });

  test('migrasi kedua (003) diterapkan setelah 001', async () => {
    const m003 = findProjectMigration('dvlup', '003_course_format_config');
    const outcome = await runProjectMigration(project, m003);
    assert.equal(outcome.status, 'applied');
  });

  test('route /migrate: hanya token migrate, hanya versi terdaftar; token migrate tidak masuk /query', async () => {
    const { createApp } = await import('../src/app.js');
    const app = createApp();
    const host = `${SLUG}.db.finlup.id`;
    const read = await createApiToken({ slug: SLUG, name: 'baca', scope: 'read', expiresInDays: 7, actor: 'owner1' });
    const mig = await createApiToken({ slug: SLUG, name: 'migrasi-route', scope: 'migrate', expiresInDays: 7, actor: 'owner1' });
    const post = (path, token, body) =>
      app.request(path, {
        method: 'POST',
        headers: { host, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });

    assert.equal((await post('/migrate', read.token, { version: '001_schema_v1' })).status, 403);
    assert.equal((await post('/migrate', mig.token, { version: '999_tidak_ada' })).status, 404);
    const ok = await post('/migrate', mig.token, { version: '001_schema_v1' });
    const okText = await ok.text();
    assert.equal(ok.status, 200, okText);
    const okBody = JSON.parse(okText);
    assert.equal(okBody.ok, true);
    assert.equal(okBody.status, 'skipped');
    assert.equal((await post('/query', mig.token, { sql: 'select 1' })).status, 403);
  });
});
