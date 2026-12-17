// Validasi migrasi yang di-stage (AST allowlist, tanpa database). Setiap kasus penolakan adalah jalur yang biasanya
// lolos dari daftar kata terlarang: komentar, huruf besar-kecil, DO, skema lain, TEMP, fungsi bernama lengkap.
import './helpers/env.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { validateStagedSql, isValidStageName, STAGE_MAX_SQL_BYTES } from '../src/staged-migrations.ts';

const ok = async (sql) => {
  const r = await validateStagedSql(sql);
  assert.deepEqual(r.errors, [], `seharusnya lolos: ${sql}\n${r.errors.join('\n')}`);
  return r;
};
const rejected = async (sql, pattern) => {
  const r = await validateStagedSql(sql);
  assert.ok(r.errors.length > 0, `seharusnya ditolak: ${sql}`);
  if (pattern) assert.match(r.errors.join('\n'), pattern);
  return r;
};

describe('statement yang diizinkan', () => {
  test('DDL dan DML aditif lolos', async () => {
    await ok(`CREATE TABLE t_ok (id bigserial PRIMARY KEY, name text NOT NULL DEFAULT 'x', created_at timestamptz DEFAULT now());`);
    await ok('ALTER TABLE app_users ADD COLUMN nick text;');
    await ok('CREATE INDEX idx_x ON app_users (name);');
    await ok("UPDATE app_users SET name = 'a' WHERE id = 1;");
    await ok("INSERT INTO app_users (name) VALUES ('a');");
  });

  test('operasi yang bisa menghilangkan data lolos tetapi diberi peringatan', async () => {
    const drop = await ok('ALTER TABLE app_users DROP COLUMN nick;');
    assert.equal(drop.warnings.length, 1);
    const table = await ok('DROP TABLE t_old;');
    assert.match(table.warnings.join('\n'), /menghapus objek/);
  });

  test('nama kolom atau tabel di schema public tetap lolos', async () => {
    await ok('CREATE TABLE public.t_pub (id int);');
  });
});

describe('statement yang ditolak', () => {
  test('blok DO (termasuk dengan komentar dan huruf kecil)', async () => {
    await rejected(`DO $$ BEGIN EXECUTE 'GRANT ALL ON app_users TO public'; END $$;`, /"DoStmt"/);
    await rejected(`/* tidak ada apa-apa */ do $$ begin null; end $$;`, /"DoStmt"/);
  });

  test('fungsi, trigger, GRANT, SET ROLE, COPY, extension, transaksi', async () => {
    await rejected("CREATE FUNCTION f() RETURNS int AS 'select 1' LANGUAGE sql;", /CreateFunctionStmt/);
    await rejected('CREATE TRIGGER tr BEFORE INSERT ON app_users FOR EACH ROW EXECUTE FUNCTION f();', /CreateTrigStmt/);
    await rejected('GRANT ALL ON app_users TO public;', /GrantStmt/);
    await rejected('SET ROLE postgres;', /VariableSetStmt/);
    await rejected("COPY app_users TO PROGRAM 'id';", /CopyStmt/);
    await rejected('CREATE EXTENSION dblink;', /CreateExtensionStmt/);
    await rejected('BEGIN; DROP TABLE x; COMMIT;', /TransactionStmt/);
  });

  test('SELECT tingkat atas dan DROP SCHEMA ditolak', async () => {
    await rejected('SELECT pg_sleep(1);', /SelectStmt/);
    await rejected('DROP SCHEMA x CASCADE;', /OBJECT_SCHEMA/);
  });

  test('skema selain public ditolak di setiap tempat nama tabel muncul', async () => {
    await rejected('CREATE TABLE other.t (id int);', /skema "other"/);
    await rejected('ALTER TABLE app_users ADD COLUMN x int REFERENCES other.t(id);', /skema "other"/);
    await rejected('DROP TABLE other.t;', /DROP pada skema "other"/);
    await rejected('CREATE TABLE t (id int, c other.mytype);', /tipe dari skema "other"/);
  });

  test('tabel TEMP dan UNLOGGED ditolak', async () => {
    await rejected('CREATE TEMP TABLE t (id int);', /TEMP atau UNLOGGED/);
    await rejected('CREATE UNLOGGED TABLE t (id int);', /TEMP atau UNLOGGED/);
  });

  test('UPDATE dan DELETE tanpa WHERE ditolak', async () => {
    await rejected("UPDATE app_users SET name = 'x';", /wajib memakai WHERE/);
    await rejected('DELETE FROM app_users;', /wajib memakai WHERE/);
  });

  test('pemanggilan fungsi bernama lengkap ditolak', async () => {
    await rejected('CREATE TABLE t (x text DEFAULT pg_catalog.now()::text);', /bernama lengkap/);
    await rejected('INSERT INTO app_users (name) VALUES (other.fn());', /bernama lengkap/);
  });

  test('CREATE INDEX CONCURRENTLY ditolak', async () => {
    await rejected('CREATE INDEX CONCURRENTLY i ON app_users (name);', /CONCURRENTLY/);
  });

  test('sintaks salah, kosong, terlalu banyak statement, dan melebihi 5 MB', async () => {
    await rejected('CREATE TABL x (id int);', /Sintaks SQL tidak valid/);
    await rejected('   ', /kosong/);
    const many = 'INSERT INTO t (id) VALUES (1);'.repeat(201);
    await rejected(many, /Melebihi 200 statement/);
    await rejected('x'.repeat(STAGE_MAX_SQL_BYTES + 1), /melebihi 5 MB/);
  });

  test('satu statement terlarang di tengah membuat seluruh SQL ditolak', async () => {
    await rejected('CREATE TABLE t_a (id int);\nDO $$ BEGIN null; END $$;\nCREATE TABLE t_b (id int);', /DoStmt/);
  });
});

describe('nama migrasi', () => {
  test('hanya huruf kecil, angka, underscore; maks 80 karakter', () => {
    assert.ok(isValidStageName('012_tambah_kolom'));
    assert.equal(isValidStageName('../etc'), false);
    assert.equal(isValidStageName('Huruf-Besar'), false);
    assert.equal(isValidStageName('a'.repeat(81)), false);
    assert.equal(isValidStageName(undefined), false);
  });
});
