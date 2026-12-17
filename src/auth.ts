import { meta, PortalError } from './db.js';
import { parseUserAgent } from './ua.js';
import type { Account, Role, UserStatus } from './shared/types.js';

// ---------- akun ----------
export const ROLES = ['developer', 'user'] as const;

// Status akun. "waiting" adalah default pendaftar lewat daftar tunggu.
// "suspended" sementara, "blocked" permanen. Semua selain "accepted" ditolak requireAuth.
export const USER_STATUSES = ['waiting', 'accepted', 'suspended', 'blocked'] as const satisfies readonly UserStatus[];

export function isUserStatus(value: unknown): value is UserStatus {
  return typeof value === 'string' && (USER_STATUSES as readonly string[]).includes(value);
}

const STATUS_MESSAGES: Record<Exclude<UserStatus, 'accepted'>, string> = {
  waiting: 'Akun masih menunggu persetujuan developer.',
  suspended: 'Akun ditangguhkan. Hubungi developer.',
  blocked: 'Akun diblokir. Hubungi developer.',
};

// Alasan penolakan untuk status selain accepted. Null berarti akun boleh memakai portal.
export function statusMessage(status: UserStatus): string | null {
  return status === 'accepted' ? null : STATUS_MESSAGES[status];
}

export const DEFAULT_QUOTA_BYTES = 256 * 1024 * 1024; // 256 MB untuk semua project milik satu user
export const DEFAULT_MAX_PROJECTS = 10;

// Akun baru memakai email sebagai username. Akun lama boleh memakai username biasa.
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/;
export function validateUsername(username: unknown): boolean {
  if (typeof username !== 'string' || username.length > 254) return false;
  return EMAIL_RE.test(username) || /^[a-z0-9_.]{3,32}$/.test(username);
}

export async function ensureUserSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_users (
      username      text PRIMARY KEY,
      password_hash text NOT NULL,
      created_at    timestamptz NOT NULL DEFAULT now()
    )
  `);
  // Login sekarang lewat Clerk. Kolom password_hash lama tidak dipakai lagi.
  await meta.query('ALTER TABLE portal_users ALTER COLUMN password_hash DROP NOT NULL');
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS email text');
  // Akun yang sudah ada sebelum ada role adalah admin, jadi default-nya developer.
  // Setelah kolom dibuat, default untuk akun baru diubah menjadi user.
  await meta.query("ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'developer'");
  await meta.query("ALTER TABLE portal_users ALTER COLUMN role SET DEFAULT 'user'");
  await meta.query(`ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS quota_bytes bigint NOT NULL DEFAULT ${DEFAULT_QUOTA_BYTES}`);
  await meta.query(`ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS max_projects integer NOT NULL DEFAULT ${DEFAULT_MAX_PROJECTS}`);
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS traffic_limit_bytes bigint NOT NULL DEFAULT 10737418240');
  // Periode (YYYY-MM) saat peringatan 80% terakhir dikirim, supaya tidak berulang dalam satu bulan.
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS traffic_warned_period text');
  // Status akun: waiting | accepted | suspended | blocked. Default akun lama = accepted.
  await meta.query("ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'accepted'");
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS status_changed_at timestamptz');
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS status_changed_by text');
  await meta.query('CREATE UNIQUE INDEX IF NOT EXISTS portal_users_email_idx ON portal_users (lower(email)) WHERE email IS NOT NULL');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_waitlist (
      email      text PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  // Daftar tunggu lama ikut tampil di manajemen pengguna sebagai status "waiting".
  // ON CONFLICT tanpa target aman untuk bentrok username maupun email (akun yang sudah ada tidak diubah).
  await meta.query(`
    INSERT INTO portal_users (username, password_hash, email, role, status)
    SELECT email, NULL, email, 'user', 'waiting' FROM portal_waitlist
    ON CONFLICT DO NOTHING
  `);
}

// Membuat atau memperbarui daftar akun portal. Akun harus sudah ada di Clerk dengan username atau email yang sama.
// Dipanggil dari skrip developer, jadi status default-nya "accepted" (akun yang sengaja dibuat admin).
export async function upsertUser(
  login: unknown,
  { role = 'user', status = 'accepted' }: { role?: Role; status?: UserStatus } = {},
): Promise<void> {
  const id = String(login ?? '').trim().toLowerCase();
  if (!validateUsername(id)) {
    throw new Error('Gunakan email yang valid, atau username 3-32 karakter (huruf kecil, angka, titik, underscore).');
  }
  if (!ROLES.includes(role)) throw new Error(`Role harus salah satu dari: ${ROLES.join(', ')}.`);
  if (!isUserStatus(status)) throw new Error(`Status harus salah satu dari: ${USER_STATUSES.join(', ')}.`);
  const isEmail = EMAIL_RE.test(id);
  await meta.query(
    `INSERT INTO portal_users (username, password_hash, email, role, status)
     VALUES ($1, NULL, $2, $3, $4)
     ON CONFLICT (username) DO UPDATE SET role = EXCLUDED.role,
       email = COALESCE(EXCLUDED.email, portal_users.email),
       status = EXCLUDED.status`,
    [id, isEmail ? id : null, role, status],
  );
  // Akun yang langsung diterima admin tidak perlu tersisa di daftar tunggu.
  if (status === 'accepted' && isEmail) {
    await meta.query('DELETE FROM portal_waitlist WHERE email = $1', [id]);
  }
}

// Mendaftarkan email ke daftar tunggu. Entri juga dibuat sebagai akun portal berstatus "waiting"
// supaya muncul di manajemen pengguna. Akun yang sudah ada tidak diturunkan statusnya.
export async function addToWaitlist(email: unknown): Promise<void> {
  const id = String(email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(id)) throw new PortalError(400, 'Masukkan email yang valid.');
  await meta.query('INSERT INTO portal_waitlist (email) VALUES ($1) ON CONFLICT (email) DO NOTHING', [id]);
  await meta.query(
    `INSERT INTO portal_users (username, password_hash, email, role, status)
     VALUES ($1, NULL, $1, 'user', 'waiting')
     ON CONFLICT DO NOTHING`,
    [id],
  );
}

// Mencari akun portal dari username atau email Clerk (sudah terverifikasi). Null jika belum terdaftar.
export async function findAccount({ usernames = [], emails = [] }: { usernames?: string[]; emails?: string[] }): Promise<Account | null> {
  const ids = [...new Set([...usernames, ...emails])];
  if (ids.length === 0) return null;
  const { rows } = await meta.query(
    `SELECT username, email, role, status FROM portal_users
     WHERE username = ANY($1::text[]) OR lower(email) = ANY($1::text[])
     ORDER BY (username = ANY($1::text[])) DESC
     LIMIT 1`,
    [ids],
  );
  return (rows[0] as Account | undefined) ?? null;
}

// ---------- catatan aktivitas ----------
const EVENTS = new Set([
  'login_success', 'login_failed', 'login_blocked', 'bot_rejected',
  'logout', 'password_changed', 'password_change_failed',
]);

export interface RecordActivityInput {
  event: string;
  success: boolean;
  username?: string | null;
  ip?: string | null;
  userAgent?: string;
  reason?: string | null;
}

// Pencatatan gagal tidak boleh membatalkan proses utama.
export async function recordActivity({ event, success, username = null, ip = null, userAgent = '', reason = null }: RecordActivityInput): Promise<void> {
  if (!EVENTS.has(event)) return;
  const ua = parseUserAgent(userAgent);
  const safeUser = typeof username === 'string' ? username.slice(0, 64) : null;
  try {
    await meta.query(
      `INSERT INTO portal_activities
         (event, success, username, ip, browser, os, device, user_agent, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [event, success, safeUser, ip, ua.browser, ua.os, ua.device, String(userAgent).slice(0, 512), reason],
    );
  } catch (err) {
    console.error('[activity] gagal mencatat:', (err as Error).message);
  }
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (m) => '\\' + m);

export interface ActivityItem {
  id: number;
  createdAt: Date;
  event: string;
  success: boolean;
  username: string | null;
  ip: string | null;
  browser: string | null;
  os: string | null;
  device: string | null;
  userAgent: string | null;
  reason: string | null;
}

export interface ActivityList {
  total: number;
  items: ActivityItem[];
}

export async function listActivities({ limit = 50, offset = 0, result = '', username = '' }: { limit?: number | string; offset?: number | string; result?: string; username?: string } = {}): Promise<ActivityList> {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (result === 'success') where.push('success = true');
  if (result === 'failed') where.push("success = false AND event <> 'login_blocked'");
  if (result === 'blocked') where.push("event IN ('login_blocked', 'bot_rejected')");
  if (typeof username === 'string' && username.trim()) {
    params.push(`%${likeEscape(username.trim().slice(0, 64))}%`);
    where.push(`username ILIKE $${params.length}`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ rows }, { rows: countRows }] = await Promise.all([
    meta.query(
      `SELECT * FROM portal_activities ${whereSql} ORDER BY id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, lim, off],
    ),
    meta.query(`SELECT count(*)::int AS n FROM portal_activities ${whereSql}`, params),
  ]);
  return {
    total: countRows[0].n,
    items: rows.map((r: any) => ({
      id: Number(r.id),
      createdAt: r.created_at,
      event: r.event,
      success: r.success,
      username: r.username,
      ip: r.ip,
      browser: r.browser,
      os: r.os,
      device: r.device,
      userAgent: r.user_agent,
      reason: r.reason,
    })),
  };
}

// ---------- manajemen pengguna (developer) ----------
export interface UserRecord {
  username: string;
  email: string | null;
  role: Role;
  status: UserStatus;
  quotaBytes: number;
  maxProjects: number;
  balance: number;
  createdAt: Date;
  statusChangedAt: Date | null;
  statusChangedBy: string | null;
}

export interface UserList {
  total: number;
  counts: Record<UserStatus, number>;
  items: UserRecord[];
}

function mapUser(r: any): UserRecord {
  return {
    username: r.username,
    email: r.email,
    role: r.role,
    status: r.status,
    quotaBytes: Number(r.quota_bytes),
    maxProjects: Number(r.max_projects),
    balance: Number(r.balance_idr),
    createdAt: r.created_at,
    statusChangedAt: r.status_changed_at,
    statusChangedBy: r.status_changed_by,
  };
}

const USER_COLUMNS = `username, email, role, status, quota_bytes, max_projects, balance_idr,
  created_at, status_changed_at, status_changed_by`;

export async function listUsers({
  status = '',
  q = '',
  limit = 50,
  offset = 0,
}: {
  status?: string;
  q?: string;
  limit?: number | string;
  offset?: number | string;
} = {}): Promise<UserList> {
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const off = Math.max(Number(offset) || 0, 0);
  const where: string[] = [];
  const params: unknown[] = [];
  if (isUserStatus(status)) {
    params.push(status);
    where.push(`status = $${params.length}`);
  }
  const term = typeof q === 'string' ? q.trim().slice(0, 254) : '';
  if (term) {
    params.push(`%${likeEscape(term)}%`);
    where.push(`(username ILIKE $${params.length} OR email ILIKE $${params.length})`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ rows }, { rows: countRows }, { rows: statusRows }] = await Promise.all([
    meta.query(
      `SELECT ${USER_COLUMNS} FROM portal_users ${whereSql}
       ORDER BY CASE status
         WHEN 'waiting' THEN 0 WHEN 'accepted' THEN 1 WHEN 'suspended' THEN 2 ELSE 3 END,
         created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, lim, off],
    ),
    meta.query(`SELECT count(*)::int AS n FROM portal_users ${whereSql}`, params),
    meta.query('SELECT status, count(*)::int AS n FROM portal_users GROUP BY status'),
  ]);
  const counts: Record<UserStatus, number> = { waiting: 0, accepted: 0, suspended: 0, blocked: 0 };
  for (const r of statusRows as any[]) {
    if (isUserStatus(r.status)) counts[r.status] = Number(r.n);
  }
  return { total: countRows[0].n, counts, items: (rows as any[]).map(mapUser) };
}

// Mengubah status akun. Menerima akun juga menghapusnya dari daftar tunggu.
export async function setUserStatus(username: unknown, status: unknown, actor: string): Promise<UserRecord> {
  if (!isUserStatus(status)) {
    throw new PortalError(400, `Status harus salah satu dari: ${USER_STATUSES.join(', ')}.`);
  }
  const id = String(username ?? '').trim().toLowerCase();
  if (!validateUsername(id)) throw new PortalError(400, 'Akun tidak valid.');
  const { rows } = await meta.query(
    `UPDATE portal_users
     SET status = $2, status_changed_at = now(), status_changed_by = $3
     WHERE username = $1
     RETURNING ${USER_COLUMNS}`,
    [id, status, actor],
  );
  if (!rows[0]) throw new PortalError(404, `Akun "${id}" tidak ditemukan.`);
  if (status === 'accepted') {
    await meta.query('DELETE FROM portal_waitlist WHERE email = $1', [id]);
  }
  return mapUser(rows[0]);
}
