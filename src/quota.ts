// Pemeriksaan kuota per project dan traffic per akun user.
// Storage: setiap project dibatasi paketnya sendiri (plan_bytes). Traffic: per akun per bulan.
// Status project:
//   active       : boleh diakses
//   over_quota   : storage project melewati paketnya
//   over_traffic : traffic akun bulan ini melewati batas
//   no_balance   : saldo akun habis (ada project aktif, saldo <= 0). Dibuka lagi setelah top-up atau tukar token
//   paused       : dijeda pemilik. Tidak ditagih, tidak diperiksa kuota, dibuka lagi lewat resumeProject
// Status selain active dan paused: login role project dicabut (NOLOGIN), koneksi aktif diputus, dan penulisan
// lewat portal ditolak. Pemeriksaan berjalan periodik, jadi ada kelebihan beberapa menit.
import { admin, logProject, meta, qi } from './db.js';
import { withProjectRole } from './editor.js';
import { collectTraffic, userTraffic, warnIfNearLimit } from './traffic.js';
import { chargeHourly } from './saldo.js';

// Ukuran data sebuah project: tabel, index, dan materialized view di schema public (termasuk TOAST).
// Katalog sistem (sekitar 7,5 MB per database kosong) tidak dihitung, supaya project kosong tidak memakan kuota.
export async function projectSize(project) {
  return withProjectRole(project, async (c) => {
    const { rows } = await c.query(`
      SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0)::bigint AS n
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'm')`);
    return Number(rows[0].n);
  });
}

async function setLogin(project, allowed) {
  // Role akses tambahan (app, visitor) ikut dibekukan agar tidak ada jalur masuk lain.
  const roles = [project.role_name, project.app_role_name, project.visitor_role_name].filter(Boolean);
  for (const role of roles) {
    await admin.query(`ALTER ROLE ${qi(role)} ${allowed ? 'LOGIN' : 'NOLOGIN'}`);
    if (!allowed) {
      // Putuskan sesi yang sudah terbuka. Butuh pg_signal_backend (lihat postgres-setup.sql).
      await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [role]);
    }
  }
}

// Jeda: login dicabut dan sesi diputus. Status paused membuat project tidak ditagih dan tidak diperiksa kuota.
export async function pauseProject(project) {
  await setLogin(project, false);
  await meta.query("UPDATE portal_projects SET status = 'paused', paused_at = now() WHERE id = $1", [project.id]);
  await logProject(project.slug, 'project.paused', 'Project dijeda. Tidak ditagih dan akses dihentikan sampai dilanjutkan.', { level: 'warn' });
}

// Lanjutkan: login dibuka lagi. Syarat (saldo, ukuran, traffic) dicek pemanggil sebelum fungsi ini.
export async function resumeProject(project) {
  await setLogin(project, true);
  await meta.query("UPDATE portal_projects SET status = 'active', paused_at = NULL WHERE id = $1", [project.id]);
  await logProject(project.slug, 'project.resumed', 'Project dilanjutkan. Akses dibuka lagi.');
}

const REASON = {
  over_quota: (total, plan) =>
    `Paket storage terlampaui (${total} byte dari ${plan}). Akses dihentikan sampai data dikurangi atau paket dinaikkan.`,
  over_traffic: (used, limit) =>
    `Batas traffic bulanan terlampaui (${used} byte dari ${limit}). Akses dihentikan sampai bulan berikutnya.`,
  no_balance: () => 'Saldo habis. Akses dihentikan sampai saldo diisi (top-up atau tukar token).',
  active: () => 'Akses dibuka lagi.',
};

export async function enforceQuotas() {
  // Tagihan per jam dulu, supaya saldo yang habis langsung membekukan akun di putaran yang sama.
  await chargeHourly().catch((err) => console.error('[billing] gagal:', err.message));
  await collectTraffic().catch((err) => console.error('[traffic] gagal:', err.message));

  const { rows: users } = await meta.query(
    "SELECT username, traffic_limit_bytes, balance_idr FROM portal_users WHERE role = 'user'",
  );
  for (const user of users) {
    // Project yang dijeda dilewati: tidak diukur dan statusnya tidak diubah.
    const { rows: projects } = await meta.query(
      "SELECT * FROM portal_projects WHERE owner_username = $1 AND status <> 'paused' ORDER BY id",
      [user.username],
    );
    if (projects.length === 0) continue;

    const measured: Array<{ p: any; size: number | null }> = [];
    for (const p of projects) {
      try {
        const size = await projectSize(p);
        await meta.query('UPDATE portal_projects SET size_bytes = $2 WHERE id = $1', [p.id, size]);
        measured.push({ p, size });
      } catch (err) {
        // Database belum bisa diukur. Jangan ikut membatasi akun ini dengan angka yang tidak lengkap.
        console.error(`[quota] ukur ${p.slug} gagal:`, err.message);
        measured.push({ p, size: null });
      }
    }
    if (measured.some((m) => m.size === null)) continue;

    const traffic = await userTraffic(user.username);
    const limit = Number(user.traffic_limit_bytes);
    await warnIfNearLimit({ username: user.username }, traffic, limit);

    // Traffic dan saldo berlaku untuk seluruh project aktif milik akun. Storage dicek per project.
    const accountDesired = traffic >= limit
      ? 'over_traffic'
      : Number(user.balance_idr) <= 0
        ? 'no_balance'
        : 'active';
    for (const { p, size } of measured) {
      const plan = Number(p.plan_bytes);
      const desired = (size as number) > plan ? 'over_quota' : accountDesired;
      if (p.status === desired) continue;
      const allowed = desired === 'active';
      await setLogin(p, allowed);
      await meta.query('UPDATE portal_projects SET status = $2 WHERE id = $1', [p.id, desired]);
      const message = desired === 'over_quota'
        ? REASON.over_quota(size, plan)
        : desired === 'over_traffic'
          ? REASON.over_traffic(traffic, limit)
          : desired === 'no_balance'
            ? REASON.no_balance()
            : REASON.active();
      await logProject(p.slug, `status.${desired}`, message, { level: allowed ? 'info' : 'warn' });
    }
  }
}
