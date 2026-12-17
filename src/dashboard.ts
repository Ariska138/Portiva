// Ringkasan dashboard untuk akun user biasa: kuota, traffic, saldo, project, tabel, dan aktivitas terbaru.
// Hanya membaca data milik akun yang login. Developer memakai /api/summary dan /api/monitor (lihat admin.ts).
import { meta } from './db.js';
import { listTables } from './editor.js';
import { currentPeriod, userTraffic } from './traffic.js';
import type { UserDashboardProject } from './shared/dto.js';
import type { Account } from './shared/types.js';

const TABLE_PREVIEW = 6;
const ACTIVITY_LIMIT = 15;

// Jumlah perkiraan baris semua tabel. Null bila semua tabel belum pernah di-ANALYZE.
function sumEstimatedRows(tables: { estimatedRows: number | null }[]): number | null {
  let total: number | null = null;
  for (const t of tables) {
    if (t.estimatedRows === null) continue;
    total = (total ?? 0) + t.estimatedRows;
  }
  return total;
}

export async function userDashboard(account: Account) {
  const username = account.username;
  const { rows: accRows } = await meta.query(
    'SELECT traffic_limit_bytes, max_projects, balance_idr FROM portal_users WHERE username = $1',
    [username],
  );
  const acc = accRows[0];
  if (!acc) return null;

  const { rows: projRows } = await meta.query(
    `SELECT p.slug, p.db_name, p.status, p.size_bytes, p.plan_bytes, p.created_at,
            (SELECT max(b.created_at) FROM portal_backups b WHERE b.slug = p.slug AND b.status = 'ok') AS last_backup_at
     FROM portal_projects p
     WHERE p.owner_username = $1
     ORDER BY p.created_at DESC`,
    [username],
  );

  // Tabel per project. Project yang tidak bisa dibuka (mis. dibekukan) ditampilkan tanpa daftar tabel.
  const tablesPerProject = await Promise.all(
    projRows.map((p) => listTables(p.slug).catch(() => null)),
  );

  const slugs = projRows.map((p) => p.slug);
  const { rows: logRows } = slugs.length
    ? await meta.query(
        `SELECT slug, created_at, level, action, message
         FROM portal_logs
         WHERE slug = ANY($1::text[])
         ORDER BY id DESC
         LIMIT $2`,
        [slugs, ACTIVITY_LIMIT],
      )
    : { rows: [] };

  const projects = projRows.map((p, i) => {
    const tables = tablesPerProject[i];
    return {
      slug: p.slug,
      dbName: p.db_name,
      status: p.status as UserDashboardProject['status'],
      sizeBytes: Number(p.size_bytes ?? 0),
      planBytes: Number(p.plan_bytes),
      createdAt: new Date(p.created_at).toISOString(),
      lastBackupAt: p.last_backup_at ? new Date(p.last_backup_at).toISOString() : null,
      tableCount: tables ? tables.length : null,
      estimatedRows: tables ? sumEstimatedRows(tables) : null,
      tables: tables ? tables.slice(0, TABLE_PREVIEW).map((t) => ({ name: t.name, editable: t.editable })) : [],
    };
  });

  const storageUsed = projects.reduce((sum, p) => sum + p.sizeBytes, 0);
  const activeCount = projects.filter((p) => p.status === 'active').length;

  return {
    account: {
      username,
      balance: Number(acc.balance_idr),
      maxProjects: Number(acc.max_projects),
    },
    quota: {
      storageUsed,
      // Batas storage = jumlah paket semua project (setiap project punya paketnya sendiri).
      storageLimit: projects.reduce((sum, p) => sum + p.planBytes, 0),
      trafficUsed: await userTraffic(username),
      trafficLimit: Number(acc.traffic_limit_bytes),
      trafficPeriod: currentPeriod(),
    },
    projects: { total: projects.length, active: activeCount, items: projects },
    activity: logRows.map((r) => ({
      slug: r.slug,
      createdAt: new Date(r.created_at).toISOString(),
      level: r.level as 'info' | 'warn' | 'error',
      action: r.action,
      message: r.message,
    })),
  };
}
