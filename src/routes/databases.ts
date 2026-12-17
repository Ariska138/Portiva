// Project database: daftar, buat/impor, detail, log, connection string, izin akses, percobaan koneksi, reset, hapus.
// Tabel dan SQL per project ada di sql.js (lewat route di sini). Backup ada di backup.js, editor baris di editor.js.
import { Hono } from 'hono';
import { config } from '../config.js';
import {
  addAccessRoles, createDatabase, deleteDatabase, findProject, importDatabase, listDatabases, listProjectLogs, logProject, meta,
  PortalError, resetPassword, revealConnection,
} from '../db.js';
import { addAccess, grantDefaultLocal, listAccess, removeAccess, syncAccess } from '../access.js';
import { createApiToken, listApiTokens, revokeApiToken } from '../api-tokens.js';
import { deleteStorageForProject } from '../storage.js';
import { listAttempts } from '../attempts.js';
import { syncPooler } from '../pooler.js';
import { createTable, runSql } from '../sql.js';
import { requireDeveloper } from '../http.js';
import { assertBalanceForHour } from '../saldo.js';
import { formatBytes, parsePlan } from '../plans.js';
import { pauseProject, projectSize, resumeProject } from '../quota.js';
import { userTraffic } from '../traffic.js';
import type { AppEnv, ProjectRow } from '../shared/types.js';

const router = new Hono<AppEnv>();

// Paket dan jeda hanya berlaku untuk project yang punya pemilik. Project impor tanpa pemilik (mis. aplikasi lain) tidak dikelola di sini.
async function ownedProject(slug: string): Promise<ProjectRow & { owner_username: string }> {
  const project = await findProject(slug);
  if (!project.owner_username) throw new PortalError(409, 'Project ini tidak memakai paket per project.');
  return project as ProjectRow & { owner_username: string };
}

router.get('/api/databases', async (c) => {
  const account = c.get('account');
  const isDeveloper = account.role === 'developer';
  return c.json(await listDatabases({ owner: isDeveloper ? null : account.username }));
});

router.post('/api/databases', async (c) => {
  const body = c.get('body') ?? {};
  const { name, note } = body;
  const account = c.get('account');
  const isDeveloper = account.role === 'developer';
  const planBytes = parsePlan(body.plan);
  if (!isDeveloper) {
    await assertBalanceForHour(account.username, planBytes);
    // Project yang dijeda tidak menghalangi project baru. Yang dibatasi kuota/traffic/saldo menghalangi.
    const { rows: over } = await meta.query(
      "SELECT 1 FROM portal_projects WHERE owner_username = $1 AND status NOT IN ('active', 'paused') LIMIT 1",
      [account.username],
    );
    if (over.length) {
      return c.json({ error: 'Akses dibatasi (kuota storage atau traffic). Selesaikan dulu sebelum membuat project baru.' }, 409);
    }
  }
  const created = await createDatabase({ name, note, owner: account.username, planBytes });
  await grantDefaultLocal(created.slug, c.get('user') as any);
  await syncPooler();
  return c.json(created, 201);
});

router.post('/api/databases/import', requireDeveloper, async (c) => {
  const body = c.get('body') ?? {};
  const { name, database, note } = body;
  const imported = await importDatabase({ name, database, note, owner: null });
  await grantDefaultLocal(imported.slug, c.get('user') as any);
  await syncPooler();
  return c.json(imported, 201);
});

router.get('/api/databases/:slug', async (c) => {
  const slug = c.req.param('slug');
  const project = await findProject(slug);
  const [item] = (await listDatabases()).filter((d) => d.slug === project.slug);
  // Host publik untuk ditampilkan di perintah psql (password tidak pernah disimpan).
  return c.json({
    ...item,
    host: config.pg.publicHost,
    port: config.pg.publicPort,
    sslmode: config.pg.sslmode,
  });
});

router.get('/api/databases/:slug/logs', async (c) => {
  const slug = c.req.param('slug');
  await findProject(slug);
  return c.json(await listProjectLogs(slug, { limit: c.req.query('limit'), offset: c.req.query('offset') }));
});

// Ubah paket storage. Naik paket butuh saldo satu jam (untuk project aktif). Turun paket hanya bila data muat.
router.put('/api/databases/:slug/plan', async (c) => {
  const project = await ownedProject(c.req.param('slug'));
  const planBytes = parsePlan((c.get('body') ?? {}).plan);
  const current = Number(project.plan_bytes);
  if (planBytes === current) return c.json({ slug: project.slug, planBytes });
  if (planBytes > current && project.status !== 'paused') {
    await assertBalanceForHour(project.owner_username, planBytes);
  }
  const size = await projectSize(project);
  if (size > planBytes) {
    throw new PortalError(409, `Ukuran data saat ini ${formatBytes(size)} melebihi paket ${formatBytes(planBytes)}. Kurangi data dulu.`);
  }
  await meta.query('UPDATE portal_projects SET plan_bytes = $2, size_bytes = $3 WHERE id = $1', [project.id, planBytes, size]);
  await logProject(project.slug, 'plan.changed', `Paket diubah dari ${formatBytes(current)} ke ${formatBytes(planBytes)}`);
  return c.json({ slug: project.slug, planBytes });
});

// Jeda project: login dicabut, sesi diputus, dan tidak ditagih sampai dilanjutkan.
router.post('/api/databases/:slug/pause', async (c) => {
  const project = await ownedProject(c.req.param('slug'));
  if (project.status === 'paused') throw new PortalError(409, 'Project sudah dijeda.');
  await pauseProject(project);
  return c.json({ slug: project.slug, status: 'paused' });
});

// Lanjutkan project yang dijeda. Dicek dulu: saldo satu jam untuk paket, traffic belum habis, dan data muat di paket.
router.post('/api/databases/:slug/resume', async (c) => {
  const project = await ownedProject(c.req.param('slug'));
  if (project.status !== 'paused') throw new PortalError(409, 'Project tidak sedang dijeda.');
  const planBytes = Number(project.plan_bytes);
  await assertBalanceForHour(project.owner_username, planBytes);
  const { rows: owner } = await meta.query('SELECT role, traffic_limit_bytes FROM portal_users WHERE username = $1', [project.owner_username]);
  if (owner[0]?.role === 'user') {
    const traffic = await userTraffic(project.owner_username);
    if (traffic >= Number(owner[0].traffic_limit_bytes)) {
      throw new PortalError(409, 'Batas traffic bulan ini sudah habis. Lanjutkan setelah periode berikutnya.');
    }
  }
  const size = await projectSize(project);
  if (size > planBytes) {
    throw new PortalError(409, `Ukuran data ${formatBytes(size)} melebihi paket ${formatBytes(planBytes)}. Naikkan paket dulu.`);
  }
  await resumeProject(project);
  return c.json({ slug: project.slug, status: 'active' });
});

// Connection string lengkap. Hanya atas permintaan eksplisit (klik Tampilkan / Salin).
router.post('/api/databases/:slug/connection', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await revealConnection(c.req.param('slug'), c.get('user')));
});

router.get('/api/databases/:slug/access', async (c) => {
  return c.json(await listAccess(c.req.param('slug')));
});

router.get('/api/databases/:slug/attempts', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await listAttempts(c.req.param('slug')));
});

router.post('/api/databases/:slug/access', async (c) => {
  const body = c.get('body') ?? {};
  const added = await addAccess(c.req.param('slug'), body.value, c.get('user'));
  await syncPooler();
  return c.json(added, 201);
});

router.delete('/api/databases/:slug/access/:id', async (c) => {
  const removed = await removeAccess(c.req.param('slug'), c.req.param('id'), c.get('user'));
  await syncPooler();
  return c.json(removed);
});

router.post('/api/databases/:slug/tables', async (c) => {
  return c.json(await createTable(c.req.param('slug'), c.get('body'), c.get('user')), 201);
});

// SQL bebas hanya untuk developer. Sesi SQL sementara memakai role admin portal (SET ROLE), dan
// pengguna bisa keluar dari role project di dalamnya (lihat security-review). Sampai diperbaiki, dibatasi.
router.post('/api/databases/:slug/sql', async (c) => {
  if (c.get('account')?.role !== 'developer') {
    throw new PortalError(403, 'SQL bebas hanya untuk developer. Gunakan tab Data untuk mengubah tabel.');
  }
  const body = c.get('body') ?? {};
  c.header('Cache-Control', 'no-store');
  return c.json(await runSql(c.req.param('slug'), body.sql, c.get('user')));
});

// Body opsional { role: "owner" | "app" | "visitor" }. Default owner.
router.post('/api/databases/:slug/reset-password', async (c) => {
  const body = c.get('body') ?? {};
  const role = body.role === undefined ? 'owner' : body.role;
  if (role !== 'owner' && role !== 'app' && role !== 'visitor') {
    throw new PortalError(400, 'Role tidak dikenal. Pilih owner, app, atau visitor.');
  }
  const reset = await resetPassword(c.req.param('slug'), role);
  await syncPooler();
  return c.json(reset);
});

// Membuat role akses tambahan (app, visitor) untuk project lama atau impor. Hanya developer.
router.post('/api/databases/:slug/access-roles', async (c) => {
  if (c.get('account')?.role !== 'developer') throw new PortalError(403, 'Hanya developer yang bisa membuat role akses.');
  c.header('Cache-Control', 'no-store');
  return c.json(await addAccessRoles(c.req.param('slug'), c.get('user')), 201);
});

router.delete('/api/databases/:slug', async (c) => {
  const body = c.get('body') ?? {};
  const slug = c.req.param('slug');
  // Storage dihapus lebih dulu. Konfirmasi dicek dulu supaya permintaan salah tidak menghapus file.
  if (body.confirm !== slug) throw new PortalError(400, `Ketik nama "${slug}" sebagai konfirmasi.`);
  await deleteStorageForProject(slug);
  const result = await deleteDatabase(slug, body.confirm);
  // Bersihkan izin akses dan jadwal backup milik project ini. File backup dibiarkan (lihat CLAUDE.md).
  await meta.query('DELETE FROM portal_access WHERE slug = $1', [result.slug]);
  await meta.query('DELETE FROM portal_backup_schedules WHERE slug = $1', [result.slug]);
  await syncAccess();
  await syncPooler();
  return c.json(result);
});

// ---------------------------------------------------------------- token API project (untuk /v1/projects/:slug)

// Daftar token dan alamat dasar portal. Token asli tidak pernah ikut di daftar.
router.get('/api/databases/:slug/api-tokens', async (c) => {
  const project = await findProject(c.req.param('slug'));
  const items = await listApiTokens(project.slug);
  return c.json({ baseUrl: `${config.publicOrigin || 'https://cloud.finlup.id'}/v1/projects/${project.slug}`, items });
});

// Token ditampilkan sekali di respons ini. Setelah itu hanya prefix yang terlihat.
router.post('/api/databases/:slug/api-tokens', async (c) => {
  const project = await findProject(c.req.param('slug'));
  const body = c.get('body') ?? {};
  const created = await createApiToken({
    slug: project.slug,
    name: body.name,
    scope: body.scope,
    tables: body.tables,
    expiresInDays: body.expiresInDays,
    actor: c.get('account')?.username ?? 'unknown',
  });
  return c.json(created, 201);
});

router.delete('/api/databases/:slug/api-tokens/:id', async (c) => {
  const project = await findProject(c.req.param('slug'));
  return c.json(await revokeApiToken({ slug: project.slug, id: c.req.param('id'), actor: c.get('account')?.username ?? 'unknown' }));
});

export default router;
