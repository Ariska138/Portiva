// Pemakaian traffic per akun user per bulan (UTC), dihitung dari PgBouncer (SHOW STATS).
// total_received + total_sent per database = byte yang lewat pooler untuk database itu.
// Koneksi langsung ke PostgreSQL (tanpa pooler) tidak terhitung, jadi akses project user harus lewat pooler.
import pg from 'pg';
import { config } from './config.js';
import { logProject, meta } from './db.js';
import { sendTelegram, telegramEnabled } from './notify.js';

export const TRAFFIC_LIMIT_BYTES = 10 * 1024 ** 3; // 10 GB per bulan
export const TRAFFIC_WARN_RATIO = 0.8; // peringatan pada 80%

export const currentPeriod = (date = new Date()) => date.toISOString().slice(0, 7);

// Sumber data default: konsol admin PgBouncer. Tidak aktif jika kredensial belum diisi.
export async function readPoolerStats() {
  const { host, port, user, password } = config.pgbouncer;
  if (!user) return null;
  const client = new pg.Client({
    host,
    port,
    user,
    password,
    database: 'pgbouncer',
    connectionTimeoutMillis: 5000,
    // Hanya ke PgBouncer di loopback; sertifikatnya self-signed, jadi verifikasi dilewati.
    ssl: config.pgbouncer.ssl ? { rejectUnauthorized: false } : false,
  });
  await client.connect();
  try {
    const { rows } = await client.query('SHOW STATS');
    return rows.map((r) => ({
      database: String(r.database),
      total: Number(r.total_received) + Number(r.total_sent),
    }));
  } finally {
    await client.end().catch(() => {});
  }
}

// Menambahkan penggunaan sejak pengukuran terakhir ke periode berjalan.
// Jika angka PgBouncer turun (PgBouncer di-restart), angka sekarang dianggap sebagai penggunaan baru.
export async function collectTraffic(readStats = readPoolerStats) {
  const stats = await readStats();
  if (!stats) return { enabled: false };

  const period = currentPeriod();
  const { rows: cursors } = await meta.query('SELECT db_name, last_total FROM portal_traffic_cursor');
  const last = new Map(cursors.map((c) => [c.db_name, Number(c.last_total)]));
  const { rows: projects } = await meta.query('SELECT slug, db_name FROM portal_projects');
  const slugByDb = new Map(projects.map((p) => [p.db_name, p.slug]));

  let added = 0;
  for (const s of stats) {
    const slug = slugByDb.get(s.database);
    if (!slug) continue;
    const prev = last.get(s.database);
    const delta = prev === undefined || s.total < prev ? s.total : s.total - prev;
    if (delta > 0) {
      await meta.query(
        `INSERT INTO portal_traffic (slug, period, bytes) VALUES ($1, $2, $3)
         ON CONFLICT (slug, period) DO UPDATE SET bytes = portal_traffic.bytes + EXCLUDED.bytes`,
        [slug, period, delta],
      );
      added += delta;
    }
    await meta.query(
      `INSERT INTO portal_traffic_cursor (db_name, last_total) VALUES ($1, $2)
       ON CONFLICT (db_name) DO UPDATE SET last_total = EXCLUDED.last_total`,
      [s.database, s.total],
    );
  }
  return { enabled: true, added };
}

// Pemakaian traffic seluruh project milik satu user pada periode berjalan.
export async function userTraffic(username, period = currentPeriod()) {
  const { rows } = await meta.query(
    `SELECT COALESCE(SUM(x.bytes), 0)::bigint AS n
     FROM (
       SELECT t.bytes
       FROM portal_traffic t JOIN portal_projects p ON p.slug = t.slug
       WHERE p.owner_username = $1 AND t.period = $2
       UNION ALL
       SELECT m.bytes
       FROM portal_traffic_mcp m JOIN portal_projects p ON p.slug = m.slug
       WHERE p.owner_username = $1 AND m.period = $2
     ) x`,
    [username, period],
  );
  return Number(rows[0].n);
}

// Peringatan sekali per periode saat pemakaian mencapai 80%.
export async function warnIfNearLimit(account, used, limit) {
  if (used < limit * TRAFFIC_WARN_RATIO) return;
  const period = currentPeriod();
  const { rows } = await meta.query(
    `UPDATE portal_users SET traffic_warned_period = $2
     WHERE username = $1 AND (traffic_warned_period IS DISTINCT FROM $2)
     RETURNING username`,
    [account.username, period],
  );
  if (rows.length === 0) return;
  const pct = Math.floor((used / limit) * 100);
  const text = `Peringatan traffic: ${account.username} sudah memakai ${pct}% kuota ${period} (${(used / 1024 ** 3).toFixed(2)} dari ${(limit / 1024 ** 3).toFixed(0)} GB).`;
  if (telegramEnabled()) await sendTelegram(text).catch(() => {});
  const { rows: projects } = await meta.query('SELECT slug FROM portal_projects WHERE owner_username = $1', [account.username]);
  for (const p of projects) {
    await logProject(p.slug, 'traffic.warning', text, { level: 'warn' });
  }
}
