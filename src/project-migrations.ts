// Migrasi project yang boleh dijalankan lewat POST /migrate (token scope migrate).
// Klien hanya menyebut nama versi, tidak pernah mengirim SQL. File-nya disalin dari repo aplikasi
// ke migrations/<slug>/ saat deploy (lihat .github/workflows/deploy.yml).
//
// Dijalankan sebagai role pembuat tabel project (tableCreatorRole), supaya ALTER pada tabel milik
// owner diizinkan. Token migrate karena itu tidak bisa menjalankan SQL bebas: hanya file di daftar ini.
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PortalError, tableCreatorRole } from './db.js';
import { withProjectRole } from './editor.js';

export interface ProjectMigration {
  version: string;
  file: string;
  // Folder di bawah migrations/ tempat file berada.
  dir: string;
  runner: 'auto' | 'manual';
}

// Project -> folder di bawah migrations/. Daftar migrasinya dibaca dari manifest.json di folder itu,
// yang disalin dari repo aplikasi (db/migrations/manifest.json) saat deploy. Tidak ada daftar kedua di kode.
export const PROJECT_MIGRATION_DIRS: Record<string, string> = {
  dvlup: 'dvlup',
};

const manifestCache = new Map<string, readonly ProjectMigration[]>();

function loadManifest(dir: string): readonly ProjectMigration[] {
  const cached = manifestCache.get(dir);
  if (cached) return cached;
  const raw = JSON.parse(readFileSync(path.resolve(process.cwd(), 'migrations', dir, 'manifest.json'), 'utf8')) as {
    migrations?: unknown;
  };
  if (!Array.isArray(raw.migrations)) throw new Error(`manifest.json ${dir}: "migrations" harus berupa array.`);
  const list = raw.migrations.map((m): ProjectMigration => {
    const item = m as Partial<ProjectMigration>;
    if (typeof item.version !== 'string' || typeof item.file !== 'string') {
      throw new Error(`manifest.json ${dir}: setiap migrasi wajib punya version dan file.`);
    }
    if (item.runner !== 'auto' && item.runner !== 'manual') {
      throw new Error(`manifest.json ${dir}: runner ${item.version} harus auto atau manual.`);
    }
    return { version: item.version, file: item.file, dir, runner: item.runner };
  });
  manifestCache.set(dir, list);
  return list;
}

// Hanya migrasi runner "auto" yang bisa dijalankan lewat /migrate. Migrasi "manual" (mis. 002) dijalankan
// owner lewat psql, jadi di sini ia dianggap tidak terdaftar.
export function findProjectMigration(slug: string, version: unknown): ProjectMigration | null {
  if (typeof version !== 'string') return null;
  const dir = PROJECT_MIGRATION_DIRS[slug];
  if (!dir) return null;
  const found = loadManifest(dir).find((m) => m.version === version);
  return found && found.runner === 'auto' ? found : null;
}

// Sama dengan scripts/migrate.mjs di repo aplikasi: sha256 dari teks file asli.
export function checksumOf(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

export async function readProjectMigration(m: ProjectMigration): Promise<{ sql: string; checksum: string }> {
  const sql = await readFile(path.resolve(process.cwd(), 'migrations', m.dir, m.file), 'utf8');
  return { sql, checksum: checksumOf(sql) };
}

export interface MigrationOutcome {
  version: string;
  status: 'applied' | 'skipped';
  checksum: string;
}

interface MigrationProject {
  slug: string;
  db_name: string;
  role_name: string;
  owner_role: string | null;
}

// Kolom checksum ditambahkan jika belum ada. 001 membuat tabel pencatatan tanpa kolom ini.
async function ensureChecksumColumn(client: { query: (sql: string) => Promise<unknown> }): Promise<void> {
  await client.query('ALTER TABLE app_schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
}

export async function runProjectMigration(project: MigrationProject, m: ProjectMigration): Promise<MigrationOutcome> {
  const { sql, checksum } = await readProjectMigration(m);
  const lockKey = `migrate:${project.slug}`;

  return withProjectRole({ role_name: tableCreatorRole(project), db_name: project.db_name }, async (client) => {
    const lock = (await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [lockKey])) as { rows: { ok: boolean }[] };
    if (!lock.rows[0].ok) throw new PortalError(409, 'Migrasi project ini sedang berjalan. Coba lagi nanti.');
    try {
      await client.query('SET search_path TO public');
      await client.query('SET statement_timeout = 120000');

      const reg = (await client.query("SELECT to_regclass('app_schema_migrations') AS t")) as { rows: { t: string | null }[] };
      if (reg.rows[0].t) {
        await ensureChecksumColumn(client);
        const row = (await client.query('SELECT checksum FROM app_schema_migrations WHERE version = $1', [m.version])) as {
          rows: { checksum: string | null }[];
        };
        if (row.rows.length > 0) {
          const stored = row.rows[0].checksum;
          if (stored === null) {
            // Dicatat sebelum fitur checksum ada: isi dengan file yang sekarang.
            await client.query('UPDATE app_schema_migrations SET checksum = $2 WHERE version = $1', [m.version, checksum]);
          } else if (stored !== checksum) {
            throw new PortalError(409, `File ${m.version} tidak sama dengan yang sudah diterapkan. Jangan ubah migrasi lama.`);
          }
          return { version: m.version, status: 'skipped', checksum };
        }
      }

      await client.query(sql);
      await ensureChecksumColumn(client);
      await client.query('UPDATE app_schema_migrations SET checksum = $2 WHERE version = $1', [m.version, checksum]);
      return { version: m.version, status: 'applied', checksum };
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]).catch(() => {});
    }
  });
}
