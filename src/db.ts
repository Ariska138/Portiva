import crypto from 'node:crypto';
import pg from 'pg';
import { config } from './config.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import type { ProjectRow } from './shared/types.js';

// Paket default per project: 256 MB (sama dengan kuota storage akun sebelum paket per project).
export const DEFAULT_PLAN_BYTES = 256 * 1024 * 1024;

// Nama project: huruf kecil, angka, underscore; diawali huruf; 3-31 karakter.
// Dibatasi ketat supaya aman dipakai sebagai identifier SQL (sudah di-quote juga).
const NAME_RE = /^[a-z][a-z0-9_]{2,30}$/;
// Nama database yang sudah ada (untuk impor): identifier PostgreSQL biasa.
const EXISTING_DB_RE = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const RESERVED = new Set(['postgres', 'template0', 'template1', 'public', 'admin', 'root']);

// Koneksi admin: hanya untuk operasi server (CREATE ROLE, CREATE DATABASE, dll).
export const admin = new pg.Pool({ connectionString: config.adminUrl, max: 4 });

const META_DB = config.metaDb;
// Registry portal (tabel portal_projects dan portal_users) disimpan di database terpisah,
// supaya tidak pernah masuk ke database aplikasi (misalnya quran insight).
export const meta = new pg.Pool({ connectionString: adminUrlFor(META_DB), max: 4 });

// Koneksi idle yang diputus server (mis. saat restart PostgreSQL) memicu event 'error' pada pool.
// Tanpa handler, proses Node berhenti. Cukup dicatat; pool akan membuat koneksi baru saat dipakai.
for (const [name, pool] of [['admin', admin], ['meta', meta]] as const) {
  pool.on('error', (err: Error) => console.error(`[pg ${name}] koneksi idle terputus:`, err.message));
}

export class PortalError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// Quoting identifier & literal. Input sudah divalidasi, quoting ini cadangan.
export const qi = (s: unknown): string => '"' + String(s).replace(/"/g, '""') + '"';
const ql = (s: unknown): string => "'" + String(s).replace(/'/g, "''") + "'";

export function validateName(name: unknown): string {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new PortalError(
      400,
      'Nama harus 3-31 karakter: huruf kecil, angka, atau underscore, dan diawali huruf.',
    );
  }
  if (RESERVED.has(name) || name.startsWith('pg_')) {
    throw new PortalError(400, 'Nama ini dicadangkan, pilih nama lain.');
  }
  return name;
}

function generatePassword(): string {
  return crypto.randomBytes(24).toString('base64url');
}

// ---------- role akses tambahan ----------
// Selain role owner (`<nama>_user`, pemilik database dan satu-satunya yang bisa mengubah struktur),
// setiap project punya dua role akses di schema public:
// - `<nama>_app`: SELECT, INSERT, UPDATE, DELETE. Untuk aplikasi yang membaca dan menulis data.
// - `<nama>_visitor`: SELECT saja. Untuk pemakaian yang hanya membaca.
// Kedua role bisa login hanya ke database project ini, dan tidak bisa membuat atau mengubah tabel.
export const ACCESS_KINDS = ['app', 'visitor'] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];

export function accessRoleName(slug: string, kind: AccessKind): string {
  return `${slug}_${kind}`;
}

// Role yang membuat tabel: owner portal untuk project buatan, atau owner_role untuk database impor.
export function tableCreatorRole(project: { role_name: string; owner_role: string | null }): string {
  return project.owner_role ?? project.role_name;
}

// Membuat role akses dan memberinya hak di database project. Admin harus sudah menjadi anggota
// role pembuat tabel (asProjectOwner atau langkah pembuatan database), karena ALTER DEFAULT PRIVILEGES memerlukannya.
async function provisionAccessRolesAsOwner(project: {
  slug: string;
  db_name: string;
  role_name: string;
  owner_role: string | null;
}): Promise<Record<AccessKind, string>> {
  const passwords = { app: generatePassword(), visitor: generatePassword() } as Record<AccessKind, string>;
  for (const kind of ACCESS_KINDS) {
    await admin.query(
      `CREATE ROLE ${qi(accessRoleName(project.slug, kind))} LOGIN PASSWORD ${ql(passwords[kind])} NOSUPERUSER NOCREATEDB NOCREATEROLE`,
    );
  }
  const app = qi(accessRoleName(project.slug, 'app'));
  const visitor = qi(accessRoleName(project.slug, 'visitor'));
  const creator = qi(tableCreatorRole(project));
  await withDatabase(project.db_name, async (c) => {
    await c.query(`GRANT CONNECT ON DATABASE ${qi(project.db_name)} TO ${app}, ${visitor}`);
    await c.query(`GRANT USAGE ON SCHEMA public TO ${app}, ${visitor}`);
    await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app}`);
    await c.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${visitor}`);
    await c.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`);
    // Tabel dan sequence yang dibuat role pembuat di kemudian hari mendapat hak yang sama.
    await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${creator} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${app}`);
    await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${creator} IN SCHEMA public GRANT SELECT ON TABLES TO ${visitor}`);
    await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${creator} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${app}`);
  });
  return passwords;
}

async function roleExists(name: string): Promise<boolean> {
  const { rowCount } = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  return !!rowCount;
}

// Menghapus role akses. Untuk database impor (`dropOwnedIn`), hak role dicabut dulu di database itu.
// Untuk database buatan, database sudah dihapus sebelumnya, jadi tidak perlu.
async function dropAccessRoles(
  project: { slug: string; db_name: string; role_name: string; owner_role: string | null },
  names: Array<string | null>,
  { dropOwnedIn }: { dropOwnedIn: boolean },
): Promise<void> {
  for (const name of names) {
    if (!name) continue;
    if (dropOwnedIn && (await roleExists(name))) {
      const creator = qi(tableCreatorRole(project));
      await asProjectOwner(tableCreatorRole(project), () =>
        withDatabase(project.db_name, async (c) => {
          await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${creator} IN SCHEMA public REVOKE ALL ON TABLES FROM ${qi(name)}`);
          await c.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${creator} IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${qi(name)}`);
          await c.query(`DROP OWNED BY ${qi(name)}`);
        }),
      );
    }
    await admin.query(`DROP ROLE IF EXISTS ${qi(name)}`);
  }
}

// Connection string untuk role akses yang tersimpan. Null bila project dibuat sebelum fitur ini.
export function accessConnections(project: ProjectRow): Partial<Record<AccessKind, ConnectionDetails>> | null {
  const result: Partial<Record<AccessKind, ConnectionDetails>> = {};
  const passwordColumn: Record<AccessKind, 'app_password_enc' | 'visitor_password_enc'> = {
    app: 'app_password_enc',
    visitor: 'visitor_password_enc',
  };
  for (const kind of ACCESS_KINDS) {
    const enc = project[passwordColumn[kind]];
    if (!enc) continue;
    result[kind] = buildConnection({
      role: accessRoleName(project.slug, kind),
      password: decryptSecret(enc),
      database: project.db_name,
    });
  }
  return Object.keys(result).length ? result : null;
}

export function adminUrlFor(database: string): string {
  const url = new URL(config.adminUrl);
  url.pathname = '/' + encodeURIComponent(database);
  return url.toString();
}

// Jalankan query di database tertentu (dibutuhkan untuk ALTER SCHEMA public).
async function withDatabase<T>(database: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrlFor(database) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

// Admin menjadi anggota sementara role project agar bisa DROP DATABASE / terminate sesi.
// Membership dicabut lagi setelah selesai. Membership otomatis dari CREATE ROLE tidak ikut dicabut.
async function asProjectOwner<T>(roleName: string, fn: () => Promise<T>): Promise<T> {
  await admin.query(`GRANT ${qi(roleName)} TO CURRENT_USER`);
  try {
    return await fn();
  } finally {
    await admin.query(`REVOKE ${qi(roleName)} FROM CURRENT_USER`).catch(() => {});
  }
}

export interface ConnectionParts {
  role: string;
  password: string;
  database: string;
}

export interface ConnectionDetails {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslmode: string;
  connectionString: string;
}

export function buildConnection({ role, password, database }: ConnectionParts): ConnectionDetails {
  const { publicHost, publicPort, sslmode } = config.pg;
  const user = encodeURIComponent(role);
  const pass = encodeURIComponent(password);
  const db = encodeURIComponent(database);
  return {
    host: publicHost,
    port: publicPort,
    database,
    user: role,
    password,
    sslmode,
    connectionString: `postgresql://${user}:${pass}@${publicHost}:${publicPort}/${db}?sslmode=${sslmode}`,
  };
}

export async function ensureSchema(): Promise<void> {
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [META_DB]);
  if (!rowCount) await admin.query(`CREATE DATABASE ${qi(META_DB)}`);

  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_projects (
      id                  bigserial PRIMARY KEY,
      slug                text NOT NULL UNIQUE,
      db_name             text NOT NULL,
      role_name           text NOT NULL,
      managed             text NOT NULL DEFAULT 'created',  -- 'created' | 'imported'
      owner_role          text,                             -- role pemilik database (impor)
      note                text NOT NULL DEFAULT '',
      created_at          timestamptz NOT NULL DEFAULT now(),
      password_rotated_at timestamptz
    )
  `);
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS password_enc text');
  // Role akses tambahan: `<slug>_app` (baca dan tulis data) dan `<slug>_visitor` (baca saja).
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS app_role_name text');
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS app_password_enc text');
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS visitor_role_name text');
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS visitor_password_enc text');
  // Pemilik project (username akun user). NULL = milik developer (project lama dan Quran).
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS owner_username text');
  // active | over_quota (login role dicabut sampai storage kembali di bawah kuota) | over_traffic | no_balance (saldo habis)
  // | paused (dijeda pemilik: login dicabut, tidak ditagih, tidak diperiksa kuota)
  await meta.query("ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'");
  // Paket storage project (byte): batas storage dan dasar tarif per jam. Default 256 MB.
  await meta.query(`ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS plan_bytes bigint NOT NULL DEFAULT ${DEFAULT_PLAN_BYTES}`);
  // Waktu project dijeda. NULL = tidak dijeda.
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS paused_at timestamptz');
  // Ukuran terakhir yang diukur oleh pemeriksa kuota (byte).
  await meta.query('ALTER TABLE portal_projects ADD COLUMN IF NOT EXISTS size_bytes bigint');
  // Traffic per project per periode (YYYY-MM, UTC), dan angka PgBouncer terakhir untuk menghitung selisih.
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_traffic (
      slug   text NOT NULL,
      period text NOT NULL,
      bytes  bigint NOT NULL DEFAULT 0,
      PRIMARY KEY (slug, period)
    )
  `);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_traffic_cursor (
      db_name    text PRIMARY KEY,
      last_total bigint NOT NULL
    )
  `);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_logs (
      id          bigserial PRIMARY KEY,
      slug        text NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      level       text NOT NULL DEFAULT 'info',   -- info | warn | error
      action      text NOT NULL,
      message     text NOT NULL DEFAULT '',
      actor       text
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_logs_slug_idx ON portal_logs (slug, id DESC)');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_activities (
      id           bigserial PRIMARY KEY,
      created_at   timestamptz NOT NULL DEFAULT now(),
      event        text NOT NULL,                  -- login_success | login_failed | login_blocked | bot_rejected | logout | password_changed | password_change_failed
      success      boolean NOT NULL,
      username     text,
      ip           text,
      browser      text,
      os           text,
      device       text,
      user_agent   text,
      reason       text
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_activities_created_idx ON portal_activities (created_at DESC)');
}

// Log proses per project. Dipakai di halaman Log project.
export async function logProject(
  slug: string,
  action: string,
  message: unknown,
  { level = 'info', actor = null }: { level?: string; actor?: string | null } = {},
): Promise<void> {
  await meta.query(
    'INSERT INTO portal_logs (slug, level, action, message, actor) VALUES ($1, $2, $3, $4, $5)',
    [slug, level, action, String(message).slice(0, 500), actor],
  );
}

export interface ProjectLogItem {
  id: number;
  createdAt: Date;
  level: string;
  action: string;
  message: string;
  actor: string | null;
}

export async function listProjectLogs(slug: string, { limit = 100, offset = 0 }: { limit?: number | string; offset?: number | string } = {}): Promise<ProjectLogItem[]> {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const { rows } = await meta.query(
    'SELECT id, created_at, level, action, message, actor FROM portal_logs WHERE slug = $1 ORDER BY id DESC LIMIT $2 OFFSET $3',
    [slug, lim, off],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    createdAt: r.created_at,
    level: r.level,
    action: r.action,
    message: r.message,
    actor: r.actor,
  }));
}

// Hapus catatan yang sudah terlalu lama (aktivitas 180 hari, log proses 365 hari).
export async function pruneRecords(): Promise<void> {
  await meta.query("DELETE FROM portal_activities WHERE created_at < now() - interval '180 days'");
  await meta.query("DELETE FROM portal_logs WHERE created_at < now() - interval '365 days'");
}

export async function findProject(slug: string): Promise<ProjectRow> {
  const { rows } = await meta.query<ProjectRow>('SELECT * FROM portal_projects WHERE slug = $1', [slug]);
  if (rows.length === 0) throw new PortalError(404, `Database "${slug}" tidak ditemukan.`);
  return rows[0];
}

// dbMustBeFree: true untuk membuat baru; false untuk impor (database memang sudah ada).
async function assertNameFree(slug: string, dbName: string, roleName: string, { dbMustBeFree }: { dbMustBeFree: boolean }): Promise<void> {
  const { rowCount: regCount } = await meta.query(
    'SELECT 1 FROM portal_projects WHERE slug = $1 OR db_name = $2',
    [slug, dbName],
  );
  if (regCount) throw new PortalError(409, `Nama "${slug}" sudah terdaftar di portal.`);

  const { rowCount } = await admin.query(
    dbMustBeFree
      ? `SELECT 1 FROM pg_roles WHERE rolname = $1
         UNION ALL SELECT 1 FROM pg_database WHERE datname = $2`
      : 'SELECT 1 FROM pg_roles WHERE rolname = $1',
    dbMustBeFree ? [roleName, dbName] : [roleName],
  );
  if (rowCount) throw new PortalError(409, `Nama "${slug}" sudah dipakai di server.`);
}

export interface CreateDatabaseResult extends ConnectionDetails {
  slug: string;
  note: string;
}

// ---------- membuat database baru ----------
export async function createDatabase({ name, note = '', owner = null, planBytes = DEFAULT_PLAN_BYTES }: { name: unknown; note?: string; owner?: string | null; planBytes?: number }): Promise<CreateDatabaseResult> {
  const slug = validateName(name);
  const dbName = slug;
  const roleName = `${slug}_user`;
  const cleanNote = String(note ?? '').slice(0, 200);

  await assertNameFree(slug, dbName, roleName, { dbMustBeFree: true });

  const password = generatePassword();
  const dropAll = async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${qi(dbName)}`).catch(() => {});
    for (const kind of ACCESS_KINDS) {
      await admin.query(`DROP ROLE IF EXISTS ${qi(accessRoleName(slug, kind))}`).catch(() => {});
    }
    await admin.query(`DROP ROLE IF EXISTS ${qi(roleName)}`).catch(() => {});
  };

  // 1. Role login khusus untuk project ini.
  await logProject(slug, 'create.start', `Membuat database "${dbName}" dan role "${roleName}"`);
  await admin.query(
    `CREATE ROLE ${qi(roleName)} LOGIN PASSWORD ${ql(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE`,
  );
  await logProject(slug, 'create.role', `Role "${roleName}" dibuat`);

  // PG16: OWNER hanya bisa diset jika admin anggota role tersebut.
  // Keanggotaan sementara ini dicabut lagi di finally.
  try {
    await admin.query(`GRANT ${qi(roleName)} TO CURRENT_USER`);

    // 2. Database dengan owner role tersebut. Tidak bisa di dalam transaksi.
    await admin.query(`CREATE DATABASE ${qi(dbName)} OWNER ${qi(roleName)}`);

    // 3. Tutup akses CONNECT untuk PUBLIC; hanya owner yang bisa masuk.
    await admin.query(`REVOKE CONNECT ON DATABASE ${qi(dbName)} FROM PUBLIC`);

    // 4. PG15+: schema public tidak lagi dimiliki owner database. Serahkan ke role project.
    await withDatabase(dbName, (c) =>
      c.query(`ALTER SCHEMA public OWNER TO ${qi(roleName)}`),
    );

    // 5. Role akses tambahan (app dan visitor) di database ini.
    const accessPasswords = await provisionAccessRolesAsOwner({ slug, db_name: dbName, role_name: roleName, owner_role: null });

    // 6. Catat di registry.
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, note, password_enc, owner_username, plan_bytes,
                                    app_role_name, app_password_enc, visitor_role_name, visitor_password_enc)
       VALUES ($1, $2, $3, 'created', $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        slug, dbName, roleName, cleanNote, encryptSecret(password), owner, planBytes,
        accessRoleName(slug, 'app'), encryptSecret(accessPasswords.app),
        accessRoleName(slug, 'visitor'), encryptSecret(accessPasswords.visitor),
      ],
    );
  } catch (err) {
    await logProject(slug, 'create.failed', `Gagal (${(err as any).code ?? 'error'}), perubahan dibatalkan`, { level: 'error' });
    await dropAll();
    throw err;
  } finally {
    await admin.query(`REVOKE ${qi(roleName)} FROM CURRENT_USER`).catch(() => {});
  }

  await logProject(slug, 'create.ok', `Database "${dbName}" siap, owner "${roleName}"`);
  return {
    slug,
    note: cleanNote,
    ...buildConnection({ role: roleName, password, database: dbName }),
  };
}

// ---------- mendaftarkan database yang sudah ada ----------
// Database tidak dibuat ulang dan tidak diubah. Hanya role login baru yang dibuat,
// lalu dijadikan anggota role owner database tersebut. Password role aplikasi tidak disentuh.
export async function importDatabase({ name, database, note = '', owner = null }: { name: unknown; database: unknown; note?: string; owner?: string | null }): Promise<CreateDatabaseResult> {
  const slug = validateName(name);
  const cleanNote = String(note ?? '').slice(0, 200);
  if (typeof database !== 'string' || !EXISTING_DB_RE.test(database)) {
    throw new PortalError(400, 'Nama database tidak valid.');
  }
  if (RESERVED.has(database) || database === META_DB || database.startsWith('template')) {
    throw new PortalError(400, 'Database ini tidak boleh didaftarkan.');
  }

  const { rows: dbRows } = await admin.query<{ owner: string }>(
    `SELECT pg_get_userbyid(d.datdba) AS owner
     FROM pg_database d WHERE d.datname = $1`,
    [database],
  );
  if (dbRows.length === 0) {
    throw new PortalError(404, `Database "${database}" tidak ada di server.`);
  }
  const ownerRole = dbRows[0].owner;

  const roleName = `${slug}_user`;
  await assertNameFree(slug, database, roleName, { dbMustBeFree: false });

  const password = generatePassword();
  await admin.query(
    `CREATE ROLE ${qi(roleName)} LOGIN PASSWORD ${ql(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE`,
  );

  try {
    // Butuh ADMIN OPTION pada role owner (atau superuser).
    await admin.query(`GRANT ${qi(ownerRole)} TO ${qi(roleName)}`);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_role, note, password_enc, owner_username)
       VALUES ($1, $2, $3, 'imported', $4, $5, $6, $7)`,
      [slug, database, roleName, ownerRole, cleanNote, encryptSecret(password), owner],
    );
  } catch (err) {
    await admin.query(`DROP ROLE IF EXISTS ${qi(roleName)}`).catch(() => {});
    if ((err as any).code === '42501') {
      throw new PortalError(
        403,
        `Portal belum punya hak memberi akses ke role "${ownerRole}". ` +
          `Jalankan di PostgreSQL: GRANT ${ownerRole} TO portal_admin WITH ADMIN OPTION;`,
      );
    }
    throw err;
  }

  await logProject(slug, 'import.ok', `Database "${database}" didaftarkan (owner "${ownerRole}", login "${roleName}")`);
  return {
    slug,
    note: cleanNote,
    ...buildConnection({ role: roleName, password, database }),
  };
}

// ---------- daftar, reset, hapus ----------
export interface ProjectListItem {
  slug: string;
  database: string;
  role: string;
  managed: 'created' | 'imported';
  ownerRole: string | null;
  owner: string | null;
  status: string;
  planBytes: number;
  pausedAt: Date | null;
  hasPassword: boolean;
  hasAccessRoles: boolean;
  note: string;
  createdAt: Date;
  passwordRotatedAt: Date | null;
  exists: boolean;
  sizeBytes: number | null;
}

// owner: jika diisi, hanya project milik username itu (untuk akun user).
export async function listDatabases({ owner = null }: { owner?: string | null } = {}): Promise<ProjectListItem[]> {
  const { rows } = owner === null
    ? await meta.query<ProjectRow>('SELECT * FROM portal_projects ORDER BY created_at DESC')
    : await meta.query<ProjectRow>('SELECT * FROM portal_projects WHERE owner_username = $1 ORDER BY created_at DESC', [owner]);
  const names = rows.map((r) => r.db_name);
  const { rows: dbRows } = names.length
    ? await admin.query<{ datname: string; size_bytes: string | null }>(
        `SELECT datname,
                CASE WHEN has_database_privilege(datname, 'CONNECT')
                     THEN pg_database_size(datname) END AS size_bytes
         FROM pg_database WHERE datname = ANY($1)`,
        [names],
      )
    : { rows: [] as Array<{ datname: string; size_bytes: string | null }> };
  const byName = new Map(dbRows.map((r) => [r.datname, r]));

  return rows.map((r) => {
    const info = byName.get(r.db_name);
    return {
      slug: r.slug,
      database: r.db_name,
      role: r.role_name,
      managed: r.managed,
      ownerRole: r.owner_role,
      owner: r.owner_username,
      status: r.status,
      planBytes: Number(r.plan_bytes),
      pausedAt: r.paused_at,
      hasPassword: Boolean(r.password_enc),
      hasAccessRoles: Boolean(r.app_role_name && r.visitor_role_name),
      note: r.note,
      createdAt: r.created_at,
      passwordRotatedAt: r.password_rotated_at,
      exists: Boolean(info),
      sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : info?.size_bytes == null ? null : Number(info.size_bytes),
    };
  });
}

export interface ResetPasswordResult extends ConnectionDetails {
  slug: string;
}

// kind: 'owner' (default, role `<nama>_user`) atau 'app' / 'visitor' (role akses tambahan).
export async function resetPassword(slug: string, kind: 'owner' | AccessKind = 'owner'): Promise<ResetPasswordResult> {
  const project = await findProject(validateName(slug));
  const password = generatePassword();
  if (kind === 'owner') {
    await admin.query(`ALTER ROLE ${qi(project.role_name)} PASSWORD ${ql(password)}`);
    await meta.query('UPDATE portal_projects SET password_rotated_at = now(), password_enc = $2 WHERE slug = $1', [
      project.slug,
      encryptSecret(password),
    ]);
    await logProject(project.slug, 'password.reset', `Password role "${project.role_name}" diganti`, { level: 'warn' });
    return {
      slug: project.slug,
      ...buildConnection({ role: project.role_name, password, database: project.db_name }),
    };
  }

  if (!(ACCESS_KINDS as readonly string[]).includes(kind)) {
    throw new PortalError(400, 'Role tidak dikenal. Pilih owner, app, atau visitor.');
  }
  const roleName = accessRoleName(project.slug, kind);
  const { rowCount } = await meta.query(
    `SELECT 1 FROM portal_projects WHERE slug = $1 AND ${kind === 'app' ? 'app_role_name' : 'visitor_role_name'} IS NOT NULL`,
    [project.slug],
  );
  if (!rowCount) throw new PortalError(409, 'Role akses ini belum dibuat. Buat dulu lewat "Tambah role akses".');
  await admin.query(`ALTER ROLE ${qi(roleName)} PASSWORD ${ql(password)}`);
  await meta.query(
    `UPDATE portal_projects SET ${kind}_password_enc = $2 WHERE slug = $1`,
    [project.slug, encryptSecret(password)],
  );
  await logProject(project.slug, 'password.reset', `Password role "${roleName}" diganti`, { level: 'warn' });
  return {
    slug: project.slug,
    ...buildConnection({ role: roleName, password, database: project.db_name }),
  };
}

// Membuat role akses tambahan untuk project yang belum punya (project lama atau impor).
export async function addAccessRoles(slug: string, actor: string | null = null): Promise<{ slug: string; access: Partial<Record<AccessKind, ConnectionDetails>> }> {
  const project = await findProject(validateName(slug));
  if (project.app_role_name) throw new PortalError(409, 'Role akses sudah ada untuk project ini.');
  let passwords: Record<AccessKind, string>;
  try {
    passwords = await asProjectOwner(tableCreatorRole(project), () => provisionAccessRolesAsOwner(project));
  } catch (err) {
    // Bersihkan role yang sempat dibuat, termasuk hak di database impor.
    await dropAccessRoles(project, [accessRoleName(project.slug, 'app'), accessRoleName(project.slug, 'visitor')], { dropOwnedIn: true })
      .catch(() => {});
    await logProject(project.slug, 'access.roles.failed', 'Gagal membuat role akses, perubahan dibatalkan', { level: 'error', actor });
    throw err;
  }
  await meta.query(
    `UPDATE portal_projects SET app_role_name = $2, app_password_enc = $3, visitor_role_name = $4, visitor_password_enc = $5 WHERE slug = $1`,
    [
      project.slug,
      accessRoleName(project.slug, 'app'), encryptSecret(passwords.app),
      accessRoleName(project.slug, 'visitor'), encryptSecret(passwords.visitor),
    ],
  );
  await logProject(project.slug, 'access.roles.added', 'Role akses "app" dan "visitor" dibuat', { level: 'info', actor });
  const updated = await findProject(project.slug);
  return { slug: project.slug, access: accessConnections(updated) ?? {} };
}

export interface DeleteDatabaseResult {
  slug: string;
  deleted: true;
  databaseDropped: boolean;
}

export async function deleteDatabase(slug: string, confirm: unknown): Promise<DeleteDatabaseResult> {
  const project = await findProject(validateName(slug));
  if (confirm !== project.slug) {
    throw new PortalError(400, `Ketik nama "${project.slug}" sebagai konfirmasi.`);
  }

  if (project.managed === 'imported') {
    // Database milik aplikasi: JANGAN di-drop, dan sesi aplikasi jangan diputus.
    // Hanya role login yang dibuat portal yang dicabut.
    await asProjectOwner(project.role_name, () =>
      admin.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()',
        [project.role_name],
      ),
    );
    await dropAccessRoles(project, [project.app_role_name, project.visitor_role_name], { dropOwnedIn: true });
    await admin.query(`DROP ROLE IF EXISTS ${qi(project.role_name)}`);
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [project.slug]);
    await logProject(project.slug, 'access.revoked', `Akses portal dicabut (database "${project.db_name}" tetap ada)`, { level: 'warn' });
    return { slug: project.slug, deleted: true, databaseDropped: false };
  }

  await asProjectOwner(project.role_name, async () => {
    // Putuskan koneksi yang masih aktif sebelum DROP.
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [project.db_name],
    );
    await admin.query(`DROP DATABASE IF EXISTS ${qi(project.db_name)}`);
  });
  await dropAccessRoles(project, [project.app_role_name, project.visitor_role_name], { dropOwnedIn: false });
  await admin.query(`DROP ROLE IF EXISTS ${qi(project.role_name)}`);
  await meta.query('DELETE FROM portal_projects WHERE slug = $1', [project.slug]);
  await logProject(project.slug, 'database.deleted', `Database "${project.db_name}" dan role dihapus`, { level: 'warn' });
  return { slug: project.slug, deleted: true, databaseDropped: true };
}

export interface RevealConnectionResult {
  slug: string;
  database: string;
  user: string;
  password: string;
  // Role akses tambahan. Null bila belum dibuat (project lama), kosong per role bila hanya salah satu.
  access: Partial<Record<AccessKind, ConnectionDetails>> | null;
  server: {
    host: string;
    port: number;
    sslmode: string;
    connectionString: string;
  };
  local: {
    host: string;
    port: number;
    sslmode: 'disable';
    connectionString: string;
  };
}

// Membuka connection string lengkap (dengan password) untuk ditampilkan atau disalin.
// Hanya dipanggil atas permintaan eksplisit pengguna. Setiap pemanggilan dicatat di log project.
export async function revealConnection(slug: string, actor: string | null = null): Promise<RevealConnectionResult> {
  const project = await findProject(validateName(slug));
  if (!project.password_enc) {
    throw new PortalError(409, 'Password project ini belum tersimpan (dibuat sebelum fitur ini). Reset password untuk mengaktifkannya.');
  }
  const password = decryptSecret(project.password_enc);
  await logProject(project.slug, 'connection.reveal', 'Connection string ditampilkan atau disalin', { level: 'warn', actor });

  const user = encodeURIComponent(project.role_name);
  const pass = encodeURIComponent(password);
  const db = encodeURIComponent(project.db_name);
  const { publicHost, publicPort, sslmode, localHost, localCopyPort } = config.pg;
  return {
    slug: project.slug,
    database: project.db_name,
    user: project.role_name,
    password,
    access: accessConnections(project),
    server: {
      host: publicHost,
      port: publicPort,
      sslmode,
      connectionString: `postgresql://${user}:${pass}@${publicHost}:${publicPort}/${db}?sslmode=${sslmode}`,
    },
    local: {
      host: localHost,
      port: localCopyPort,
      sslmode: 'disable',
      connectionString: `postgresql://${user}:${pass}@${localHost}:${localCopyPort}/${db}?sslmode=disable`,
    },
  };
}
