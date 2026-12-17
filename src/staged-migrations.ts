// Migrasi SQL yang dikirim lewat API (POST /migrate/stage) lalu disetujui developer di portal.
//
// Alur: token scope migrate men-stage SQL -> server mem-parse dengan parser PostgreSQL asli (libpg-query),
// memeriksa setiap statement terhadap allowlist, dan menjalankan dry-run (BEGIN ... ROLLBACK) -> developer
// menyetujui di portal (sesi Clerk, bukan token) -> server membuat backup pengaman -> SQL dijalankan dalam
// satu transaksi bersama pencatatan versi di app_schema_migrations.
//
// Token migrate tidak pernah bisa mengeksekusi: ia hanya bisa men-stage. Eksekusi butuh persetujuan manusia.
// Daftar kata terlarang sengaja tidak dipakai: pemeriksaan dilakukan pada AST, bukan teks.
import crypto from 'node:crypto';
import { parse } from 'libpg-query';
import { runBackup } from './backup.js';
import { findProject, logProject, meta, PortalError, tableCreatorRole } from './db.js';
import { withProjectRole } from './editor.js';
import type { ProjectRow } from './shared/types.js';

export const STAGE_MAX_SQL_BYTES = 5 * 1024 * 1024;
export const STAGE_MAX_STATEMENTS = 200;
const STATEMENT_TIMEOUT_MS = 120_000;
const NAME_RE = /^[a-z0-9][a-z0-9_]{0,79}$/;

// Jenis statement tingkat atas yang diizinkan. Di luar daftar ini ditolak: DO, CREATE FUNCTION, GRANT, SET,
// COPY, CREATE EXTENSION, transaksi (BEGIN/COMMIT), dan lainnya.
const ALLOWED_STATEMENTS = new Set(['CreateStmt', 'AlterTableStmt', 'IndexStmt', 'InsertStmt', 'UpdateStmt', 'DeleteStmt', 'DropStmt']);
const ALLOWED_ALTER = new Set([
  'AT_AddColumn',
  'AT_ColumnDefault',
  'AT_SetNotNull',
  'AT_DropNotNull',
  'AT_AddConstraint',
  'AT_DropColumn',
  'AT_DropConstraint',
  'AT_AlterColumnType',
]);
// Diizinkan, tetapi ditandai peringatan karena bisa menghilangkan atau mengubah data.
const WARNED_ALTER = new Set(['AT_DropColumn', 'AT_DropConstraint', 'AT_AlterColumnType']);
const ALLOWED_DROP = new Set(['OBJECT_TABLE', 'OBJECT_INDEX']);
const ALLOWED_SCHEMAS = new Set(['public']);
const ALLOWED_TYPE_SCHEMAS = new Set(['public', 'pg_catalog']);

export interface StageReport {
  statements: number;
  errors: string[];
  warnings: string[];
}

interface Node {
  [key: string]: unknown;
}

// Mengunjungi setiap pasangan kunci-nilai di pohon AST, termasuk di dalam array.
function visit(node: unknown, fn: (key: string, value: Node) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) visit(item, fn);
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Node)) {
      if (value && typeof value === 'object') fn(key, value as Node);
      visit(value, fn);
    }
  }
}

const strOf = (part: unknown): string | null => {
  const s = (part as { String?: { sval?: string } })?.String?.sval;
  return typeof s === 'string' ? s : null;
};

function checkStatement(stmt: Node, n: number, report: StageReport): void {
  const type = Object.keys(stmt)[0];
  const body = stmt[type] as Node;
  if (!ALLOWED_STATEMENTS.has(type)) {
    report.errors.push(`Statement ${n}: jenis "${type}" tidak diizinkan.`);
    return;
  }

  if (type === 'AlterTableStmt') {
    for (const cmd of (body.cmds as { AlterTableCmd: { subtype: string } }[]) ?? []) {
      const sub = cmd.AlterTableCmd.subtype;
      if (!ALLOWED_ALTER.has(sub)) report.errors.push(`Statement ${n}: ALTER TABLE (${sub}) tidak diizinkan.`);
      else if (WARNED_ALTER.has(sub)) report.warnings.push(`Statement ${n}: ALTER TABLE (${sub}) bisa mengubah atau menghapus data.`);
    }
  }

  if (type === 'DropStmt') {
    const removeType = String(body.removeType);
    if (!ALLOWED_DROP.has(removeType)) report.errors.push(`Statement ${n}: DROP ${removeType} tidak diizinkan.`);
    else report.warnings.push(`Statement ${n}: ${removeType.replace('OBJECT_', 'DROP ')} menghapus objek dan datanya.`);
    // Nama objek DROP tidak memakai RangeVar, jadi skemanya diperiksa di sini.
    for (const obj of (body.objects as unknown[]) ?? []) {
      const parts = ((obj as { List?: { items?: unknown[] } }).List?.items ?? [obj]) as unknown[];
      if (parts.length > 1 && !ALLOWED_SCHEMAS.has(strOf(parts[0]) ?? '')) {
        report.errors.push(`Statement ${n}: DROP pada skema "${strOf(parts[0])}" tidak diizinkan.`);
      }
    }
  }

  if ((type === 'UpdateStmt' || type === 'DeleteStmt') && !body.whereClause) {
    report.errors.push(`Statement ${n}: ${type === 'UpdateStmt' ? 'UPDATE' : 'DELETE'} wajib memakai WHERE.`);
  }

  if (type === 'IndexStmt' && body.concurrent) {
    report.errors.push(`Statement ${n}: CREATE INDEX CONCURRENTLY tidak bisa dijalankan dalam transaksi.`);
  }

  // Pemeriksaan di seluruh statement: nama tabel, tipe, dan pemanggilan fungsi tidak boleh keluar dari public.
  visit(body, (key, value) => {
    // Node RangeVar kadang dibungkus {RangeVar: ...} dan kadang langsung (mis. CreateStmt.relation): kenali dari bentuknya.
    if (key === 'RangeVar' || typeof value.relname === 'string') {
      const schema = value.schemaname as string | undefined;
      if (schema && !ALLOWED_SCHEMAS.has(schema)) report.errors.push(`Statement ${n}: skema "${schema}" tidak diizinkan (hanya public).`);
      if (value.relpersistence && value.relpersistence !== 'p') {
        report.errors.push(`Statement ${n}: tabel TEMP atau UNLOGGED tidak diizinkan.`);
      }
    }
    if ((key === 'TypeName' || key === 'typeName') && Array.isArray(value.names) && value.names.length > 1) {
      const schema = strOf(value.names[0]) ?? '';
      if (!ALLOWED_TYPE_SCHEMAS.has(schema)) report.errors.push(`Statement ${n}: tipe dari skema "${schema}" tidak diizinkan.`);
    }
    if (key === 'FuncCall' && Array.isArray(value.funcname) && value.funcname.length > 1) {
      const name = value.funcname.map((p) => strOf(p)).join('.');
      report.errors.push(`Statement ${n}: pemanggilan fungsi bernama lengkap "${name}" tidak diizinkan.`);
    }
  });
}

// Pemeriksaan murni (tanpa database): parse dengan parser PostgreSQL, lalu cocokkan setiap statement.
export async function validateStagedSql(sql: string): Promise<StageReport> {
  const report: StageReport = { statements: 0, errors: [], warnings: [] };
  if (Buffer.byteLength(sql, 'utf8') > STAGE_MAX_SQL_BYTES) {
    report.errors.push(`SQL melebihi ${STAGE_MAX_SQL_BYTES / 1024 / 1024} MB.`);
    return report;
  }
  if (!sql.trim()) {
    report.errors.push('SQL kosong.');
    return report;
  }
  let tree: { stmts: { stmt: Node }[] };
  try {
    tree = (await parse(sql)) as { stmts: { stmt: Node }[] };
  } catch (err) {
    report.errors.push(`Sintaks SQL tidak valid: ${(err as Error).message}`.slice(0, 300));
    return report;
  }
  report.statements = tree.stmts.length;
  if (tree.stmts.length === 0) report.errors.push('Tidak ada statement.');
  if (tree.stmts.length > STAGE_MAX_STATEMENTS) report.errors.push(`Melebihi ${STAGE_MAX_STATEMENTS} statement.`);
  if (report.errors.length === 0) tree.stmts.forEach((s, i) => checkStatement(s.stmt, i + 1, report));
  return report;
}

export function isValidStageName(name: unknown): name is string {
  return typeof name === 'string' && NAME_RE.test(name);
}

export function sha256Of(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export async function ensureStagedMigrationSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_migration_staging (
      id           bigserial PRIMARY KEY,
      slug         text NOT NULL REFERENCES portal_projects(slug) ON DELETE CASCADE,
      name         text NOT NULL,
      sha256       text NOT NULL,
      sql_text     text NOT NULL,
      status       text NOT NULL CHECK (status IN ('applying', 'applied', 'rolling_back', 'rolled_back', 'rejected', 'failed')),
      down_sql     text,
      report       jsonb NOT NULL DEFAULT '{}'::jsonb,
      submitted_by text,
      submitted_at timestamptz NOT NULL DEFAULT now(),
      decided_by   text,
      decided_at   timestamptz,
      applied_at   timestamptz,
      backup_id    bigint,
      error        text
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_migration_staging_slug_idx ON portal_migration_staging (slug, status)');
}

// Mengunci migrasi per project, sama dengan /migrate, supaya dua jalur tidak berjalan bersamaan.
async function withMigrationLock<T>(client: { query: (sql: string, params?: unknown[]) => Promise<any> }, slug: string, fn: () => Promise<T>): Promise<T> {
  const lockKey = `migrate:${slug}`;
  const lock = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [lockKey]);
  if (!lock.rows[0].ok) throw new PortalError(409, 'Migrasi project ini sedang berjalan. Coba lagi nanti.');
  try {
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]).catch(() => {});
  }
}

// Menjalankan SQL dalam transaksi lalu selalu ROLLBACK. Tidak mengubah apa pun.
export async function dryRunSql(project: ProjectRow, sql: string): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRole({ role_name: tableCreatorRole(project), db_name: project.db_name }, async (client) => {
    await client.query('SET search_path TO public');
    await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await client.query("SET lock_timeout = '5s'");
    return withMigrationLock(client, project.slug, async () => {
      await client.query('BEGIN');
      try {
        await client.query(sql);
        return { ok: true as const };
      } catch (err) {
        return { ok: false as const, error: (err as Error).message.slice(0, 500) };
      } finally {
        await client.query('ROLLBACK').catch(() => {});
      }
    });
  });
}

export interface StagedRow {
  id: string;
  slug: string;
  name: string;
  sha256: string;
  sql_text: string;
  down_sql: string | null;
  status: 'applying' | 'applied' | 'rolling_back' | 'rolled_back' | 'rejected' | 'failed';
  report: { statements?: number; errors?: string[]; warnings?: string[]; dryRun?: { ok: boolean; error?: string } | null };
  submitted_by: string | null;
  submitted_at: Date;
  decided_by: string | null;
  decided_at: Date | null;
  applied_at: Date | null;
  backup_id: string | null;
  error: string | null;
}

const SUMMARY_COLUMNS =
  'id, slug, name, sha256, status, report, submitted_by, submitted_at, decided_by, decided_at, applied_at, backup_id, error, (down_sql IS NOT NULL) AS has_down';

async function setStatus(id: string, status: string, extra: { error?: string | null; backupId?: string | null; appliedAt?: boolean } = {}) {
  await meta.query(
    `UPDATE portal_migration_staging
        SET status = $2,
            error = COALESCE($3, error),
            backup_id = COALESCE($4, backup_id),
            applied_at = CASE WHEN $5 THEN now() ELSE applied_at END
      WHERE id = $1`,
    [id, status, extra.error ?? null, extra.backupId ?? null, extra.appliedAt === true],
  );
}

// Backup pengaman sebelum setiap perubahan skema. Gagal = tidak ada perubahan pada database.
type BackupRunner = (slug: string, actor: string | null) => Promise<{ id: unknown; status: string }>;
// Backup pengaman migrasi disimpan lokal di server (tanpa R2), sampai R2 tersedia.
let backupRunner: BackupRunner = (slug, actor) => runBackup(slug, 'manual', actor, { localOnly: true });

// Hanya untuk tes integrasi: backup sungguhan butuh R2 dan pg_dump. Panggil dengan null untuk mengembalikan default.
export function setBackupRunnerForTests(fn: BackupRunner | null): void {
  backupRunner = fn ?? ((slug, actor) => runBackup(slug, 'manual', actor, { localOnly: true }));
}

async function safetyBackup(slug: string, actor: string | null): Promise<string | null> {
  const backup = await backupRunner(slug, actor);
  if (backup.status === 'failed') throw new PortalError(502, 'Backup pengaman gagal. Perubahan tidak dijalankan.');
  return backup.id === null || backup.id === undefined ? null : String(backup.id);
}

// Menjalankan SQL dan mencatat versinya dalam satu transaksi. Gagal = ROLLBACK, tidak ada yang berubah.
async function applyToDatabase(project: ProjectRow, row: { id: string; name: string; sha256: string; sql_text: string }): Promise<void> {
  const version = `stage:${row.id}:${row.name}`;
  await withProjectRole({ role_name: tableCreatorRole(project), db_name: project.db_name }, async (client) => {
    await client.query('SET search_path TO public');
    await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await client.query("SET lock_timeout = '5s'");
    await withMigrationLock(client, project.slug, async () => {
      await client.query('BEGIN');
      try {
        // Project baru belum memiliki riwayat migrasi. Buat dalam transaksi yang sama.
        await client.query(`CREATE TABLE IF NOT EXISTS public.app_schema_migrations (
          version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now(), checksum text
        )`);
        await client.query(row.sql_text);
        await client.query('ALTER TABLE app_schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
        await client.query('INSERT INTO app_schema_migrations (version, checksum) VALUES ($1, $2)', [version, row.sha256]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  });
}

// Rollback: menjalankan SQL pembalik dan menghapus catatan versinya, dalam satu transaksi.
async function rollbackInDatabase(project: ProjectRow, row: { id: string; name: string; down_sql: string }): Promise<void> {
  const version = `stage:${row.id}:${row.name}`;
  await withProjectRole({ role_name: tableCreatorRole(project), db_name: project.db_name }, async (client) => {
    await client.query('SET search_path TO public');
    await client.query(`SET statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await client.query("SET lock_timeout = '5s'");
    await withMigrationLock(client, project.slug, async () => {
      await client.query('BEGIN');
      try {
        await client.query(row.down_sql);
        await client.query('DELETE FROM app_schema_migrations WHERE version = $1', [version]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  });
}

// Menjalankan SQL migrasi (dengan backup pengaman dulu). Dipakai saat stage. Kegagalan menandai baris "failed".
async function applyStaged(project: ProjectRow, row: { id: string; name: string; sha256: string; sql_text: string }, actor: string | null): Promise<string | null> {
  let backupId: string | null;
  try {
    backupId = await safetyBackup(project.slug, actor);
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    await setStatus(row.id, 'failed', { error: `Backup pengaman gagal: ${message}`.slice(0, 500) });
    await logProject(project.slug, 'migration.failed', `#${row.id} ${row.name}: backup pengaman gagal`, { level: 'error', actor });
    throw err;
  }
  try {
    await applyToDatabase(project, row);
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    await setStatus(row.id, 'failed', { error: message.slice(0, 500), backupId });
    await logProject(project.slug, 'migration.failed', `#${row.id} ${row.name}: ${message.slice(0, 200)}`, { level: 'error', actor });
    if (err instanceof PortalError) throw err;
    throw new PortalError(422, 'Migrasi gagal dan dibatalkan (transaksi di-rollback). Lihat detail di portal.');
  }
  await setStatus(row.id, 'applied', { backupId, appliedAt: true });
  await logProject(project.slug, 'migration.apply', `#${row.id} ${row.name} diterapkan`, { actor });
  return backupId;
}

function checkSqlPayload(name: unknown, sql: unknown, down: unknown): { name: string; sql: string; down: string | null } {
  if (!isValidStageName(name)) {
    throw new PortalError(400, 'Nama migrasi: huruf kecil, angka, atau underscore, diawali huruf atau angka, maks 80 karakter.');
  }
  if (typeof sql !== 'string') throw new PortalError(400, 'Field "sql" wajib berupa teks.');
  if (down !== undefined && down !== null && typeof down !== 'string') throw new PortalError(400, 'Field "down" harus berupa teks.');
  return { name, sql, down: typeof down === 'string' ? down : null };
}

// Men-stage SQL lalu langsung menerapkannya (tanpa persetujuan). Validasi atau dry-run gagal = "rejected", tidak ada perubahan.
export async function stageMigration(slug: string, { name, sql, down, actor }: { name: unknown; sql: unknown; down?: unknown; actor: string | null }) {
  const payload = checkSqlPayload(name, sql, down);
  const migrationName = payload.name;
  const report = await validateStagedSql(payload.sql);
  if (payload.down !== null) {
    const downReport = await validateStagedSql(payload.down);
    report.errors.push(...downReport.errors.map((e) => `SQL rollback: ${e}`));
    report.warnings.push(...downReport.warnings.map((w) => `SQL rollback: ${w}`));
  }

  const project = await findProject(slug);
  if (project.status !== 'active') throw new PortalError(409, 'Project tidak aktif. Migrasi tidak dijalankan.');

  let dryRun: { ok: boolean; error?: string } | null = null;
  if (report.errors.length === 0) {
    dryRun = await dryRunSql(project, payload.sql);
    if (!dryRun.ok) report.errors.push(`Dry-run gagal: ${dryRun.error}`);
  }

  const reportJson = JSON.stringify({ ...report, dryRun });
  if (report.errors.length > 0) {
    const { rows } = await meta.query(
      `INSERT INTO portal_migration_staging (slug, name, sha256, sql_text, down_sql, status, report, submitted_by)
       VALUES ($1, $2, $3, $4, $5, 'rejected', $6, $7) RETURNING id`,
      [slug, migrationName, sha256Of(payload.sql), payload.sql, payload.down, reportJson, actor],
    );
    const id = String(rows[0].id);
    await logProject(slug, 'migration.stage', `${migrationName} #${id}: ditolak validasi`, { level: 'warn', actor });
    return { id, name: migrationName, status: 'rejected' as const, errors: report.errors, warnings: report.warnings, statements: report.statements, dryRun, backupId: null };
  }

  const { rows } = await meta.query(
    `INSERT INTO portal_migration_staging (slug, name, sha256, sql_text, down_sql, status, report, submitted_by)
     VALUES ($1, $2, $3, $4, $5, 'applying', $6, $7) RETURNING id`,
    [slug, migrationName, sha256Of(payload.sql), payload.sql, payload.down, reportJson, actor],
  );
  const row = { id: String(rows[0].id), name: migrationName, sha256: sha256Of(payload.sql), sql_text: payload.sql };
  await logProject(slug, 'migration.stage', `${migrationName} #${row.id}: menerapkan`, { actor });
  const backupId = await applyStaged(project, row, actor);
  return { id: row.id, name: migrationName, status: 'applied' as const, errors: [], warnings: report.warnings, statements: report.statements, dryRun, backupId };
}

export async function listStaged(slug: string) {
  const { rows } = await meta.query(
    `SELECT ${SUMMARY_COLUMNS} FROM portal_migration_staging WHERE slug = $1 ORDER BY id DESC LIMIT 100`,
    [slug],
  );
  return rows;
}

export async function getStaged(slug: string, id: string) {
  const { rows } = await meta.query(
    `SELECT ${SUMMARY_COLUMNS}, sql_text, down_sql FROM portal_migration_staging WHERE slug = $1 AND id = $2`,
    [slug, id],
  );
  if (rows.length === 0) throw new PortalError(404, 'Migrasi tidak ditemukan.');
  return rows[0];
}

// Rollback: hanya migrasi terbaru yang berstatus applied, dan harus punya SQL pembalik.
// Urutan dijaga supaya skema tidak kehilangan migrasi yang lebih baru di tengah.
export async function rollbackStaged(slug: string, id: string, actor: string | null) {
  const row = (await getStaged(slug, id)) as StagedRow;
  if (row.status !== 'applied') throw new PortalError(409, 'Hanya migrasi berstatus applied yang bisa di-rollback.');
  if (!row.down_sql) {
    throw new PortalError(409, `Migrasi ini tidak punya SQL rollback. Pulihkan dari backup pengaman #${row.backup_id ?? '-'} lewat menu backup.`);
  }
  const { rows: later } = await meta.query(
    "SELECT 1 FROM portal_migration_staging WHERE slug = $1 AND status = 'applied' AND id > $2 LIMIT 1",
    [slug, id],
  );
  if (later.length > 0) throw new PortalError(409, 'Ada migrasi lebih baru yang masih berlaku. Rollback dari yang terbaru dulu.');

  const { rowCount } = await meta.query(
    "UPDATE portal_migration_staging SET status = 'rolling_back', decided_by = $3, decided_at = now() WHERE slug = $1 AND id = $2 AND status = 'applied'",
    [slug, id, actor],
  );
  if (!rowCount) throw new PortalError(409, 'Migrasi tidak dalam status applied.');

  const revert = () => setStatus(id, 'applied');
  try {
    const project = await findProject(slug);
    if (project.status !== 'active') throw new PortalError(409, 'Project tidak aktif. Rollback tidak dijalankan.');
    const backupId = await safetyBackup(slug, actor);
    try {
      await rollbackInDatabase(project, row as StagedRow & { down_sql: string });
    } catch (err) {
      const message = (err as Error).message ?? String(err);
      await setStatus(id, 'applied', { error: `Rollback gagal: ${message}`.slice(0, 500) });
      await logProject(slug, 'migration.rollback_failed', `#${id} ${row.name}: ${message.slice(0, 200)}`, { level: 'error', actor });
      if (err instanceof PortalError) throw err;
      throw new PortalError(422, 'Rollback gagal dan dibatalkan (transaksi di-rollback). Lihat detail di log.');
    }
    await setStatus(id, 'rolled_back', { backupId });
    await logProject(slug, 'migration.rollback', `#${id} ${row.name} di-rollback`, { level: 'warn', actor });
    return { id, status: 'rolled_back', backupId };
  } catch (err) {
    await revert();
    throw err;
  }
}
