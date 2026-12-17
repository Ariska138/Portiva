// Backup per project: pg_dump (format custom) → enkripsi (PORTAL_SECRET_KEY) → simpan lokal + upload R2.
// Indeks informasi backup (pemilik, project, waktu, ukuran) ditulis ke D1. Status dan retensi tetap di portal_backups.
//
// - Koneksi ke localhost sebagai role project, jadi tidak butuh port 5432 terbuka ke luar.
// - Jadwal tetap: 00:00 dan 12:00 WIB (UTC+7, tanpa DST). Retensi 7 hari (lokal, R2, dan D1).
// - Satu backup berjalan dalam satu waktu di server (menghindari beban ganda di 2 vCPU).
// - Backup tidak dibuat bila penyimpanan off-site belum dikonfigurasi (tidak ada backup yang hanya lokal).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import pg from 'pg';
import { config } from './config.js';
import { decryptSecret, encryptStreamToFile, openBackupStream } from './crypto.js';
import { sendTelegram } from './notify.js';
import { PortalError, findProject, logProject, meta, validateName } from './db.js';
import { d1IndexDelete, d1IndexUpsert, offsiteReady, r2Delete, r2UploadFile, sha256File } from './offsite.js';

// Jam UTC untuk 12:00 WIB dan 00:00 WIB.
const SLOT_HOURS_UTC = [5, 17];
// interval_hours menjadi penanda aktif: 0 = nonaktif, selain itu = aktif (dua slot sehari).
const ENABLED_VALUE = 12;
const RETENTION_DAYS = 7;
const RUN_TIMEOUT_MS = 15 * 60 * 1000;
const PRUNE_BATCH = 200;
let busy = false;

export function nextSlot(from: Date = new Date()): Date {
  for (let dayOffset = 0; dayOffset <= 1; dayOffset++) {
    for (const h of SLOT_HOURS_UTC) {
      const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + dayOffset, h));
      if (d.getTime() > from.getTime()) return d;
    }
  }
  throw new Error('slot backup tidak ditemukan');
}

export async function ensureBackupSchema() {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_backup_schedules (
      slug           text PRIMARY KEY,
      interval_hours integer NOT NULL DEFAULT 0,
      retention      integer NOT NULL DEFAULT 7,
      next_run_at    timestamptz,
      last_run_at    timestamptz,
      last_status    text
    )
  `);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_backups (
      id         bigserial PRIMARY KEY,
      slug       text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      trigger    text NOT NULL,              -- manual | schedule
      status     text NOT NULL,              -- running | ok | failed
      file_path  text,
      size_bytes bigint,
      error      text
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_backups_slug_idx ON portal_backups (slug, id DESC)');
  // Kolom off-site: kunci objek di R2 dan SHA-256 file terenkripsi.
  await meta.query('ALTER TABLE portal_backups ADD COLUMN IF NOT EXISTS remote_key text');
  await meta.query('ALTER TABLE portal_backups ADD COLUMN IF NOT EXISTS sha256 text');
  // Jadwal lama (6/12/24/168 jam) dinormalkan ke dua slot sehari. Hanya baris yang belum dinormalkan.
  await meta.query(
    'UPDATE portal_backup_schedules SET interval_hours = $1, next_run_at = $2 WHERE interval_hours <> 0 AND interval_hours <> $1',
    [ENABLED_VALUE, nextSlot()],
  );
}

async function getSchedule(slug) {
  const { rows } = await meta.query('SELECT * FROM portal_backup_schedules WHERE slug = $1', [slug]);
  const r = rows[0];
  return {
    enabled: (r?.interval_hours ?? 0) > 0,
    retentionDays: RETENTION_DAYS,
    nextRunAt: r?.next_run_at ?? null,
    lastRunAt: r?.last_run_at ?? null,
    lastStatus: r?.last_status ?? null,
  };
}

export async function getBackupState(slug) {
  const project = await findProject(validateName(slug));
  const schedule = await getSchedule(project.slug);
  const { rows } = await meta.query(
    'SELECT id, created_at, trigger, status, size_bytes, error, remote_key FROM portal_backups WHERE slug = $1 ORDER BY id DESC LIMIT 100',
    [project.slug],
  );
  return {
    offsiteReady: offsiteReady(),
    schedule,
    backups: rows.map((r) => ({
      id: Number(r.id),
      createdAt: r.created_at,
      trigger: r.trigger,
      status: r.status,
      sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
      remote: Boolean(r.remote_key),
      error: r.error,
    })),
  };
}

export async function setSchedule(slug, { enabled }, actor) {
  const project = await findProject(validateName(slug));
  if (typeof enabled !== 'boolean') throw new PortalError(400, 'Nilai aktif harus true atau false.');
  if (enabled && !offsiteReady()) {
    throw new PortalError(503, 'Penyimpanan R2 belum dikonfigurasi di server. Jadwal tidak bisa diaktifkan.');
  }
  const nextRunAt = enabled ? nextSlot() : null;
  await meta.query(
    `INSERT INTO portal_backup_schedules (slug, interval_hours, retention, next_run_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (slug) DO UPDATE SET interval_hours = EXCLUDED.interval_hours, next_run_at = EXCLUDED.next_run_at`,
    [project.slug, enabled ? ENABLED_VALUE : 0, RETENTION_DAYS, nextRunAt],
  );
  await logProject(
    project.slug,
    'backup.schedule',
    enabled ? `Jadwal backup: 00:00 dan 12:00 WIB, disimpan ${RETENTION_DAYS} hari` : 'Jadwal backup dinonaktifkan',
    { actor },
  );
  return getSchedule(project.slug);
}

// Jalankan backup sekarang (manual) atau dari scheduler.
// localOnly: backup hanya disimpan di server (tanpa R2), dipakai untuk backup pengaman migrasi bila R2 belum tersedia.
export async function runBackup(slug, trigger, actor, { localOnly = false }: { localOnly?: boolean } = {}) {
  const project = await findProject(validateName(slug));
  // Project dijeda: login role dicabut, jadi pg_dump pasti gagal. Scheduler juga melewatinya.
  if (project.status === 'paused') {
    throw new PortalError(409, 'Project sedang dijeda. Lanjutkan project dulu untuk menjalankan backup.');
  }
  if (!localOnly && !offsiteReady()) {
    throw new PortalError(503, 'Penyimpanan R2 belum dikonfigurasi di server. Backup dibatalkan.');
  }
  if (busy) throw new PortalError(409, 'Backup lain sedang berjalan. Coba lagi sebentar lagi.');
  if (!project.password_enc) {
    throw new PortalError(409, 'Password project belum tersimpan. Reset password dulu agar backup bisa dijalankan.');
  }
  busy = true;
  try {
    return await doBackup(project, trigger, actor, { localOnly });
  } finally {
    busy = false;
  }
}

type DumpResult = { ok: true } | { ok: false; error: string };

// pg_dump → stdout → enkripsi → file. Tidak ada plaintext di disk.
async function dumpEncrypted({ role, password, database, file }): Promise<DumpResult> {
  const { localHost, localPort } = config.pg;
  const args = [
    '--format=custom', '--no-owner', '--no-acl',
    '--host', localHost, '--port', String(localPort),
    '--username', role, '--dbname', database,
  ];
  const child = spawn(config.pgDumpBin, args, {
    env: { ...process.env, PGPASSWORD: password, PGSSLMODE: 'disable' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = child.stdout as Readable;
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-500); });
  const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
  const exited = new Promise<{ code: number | null; spawnError?: Error }>((resolve) => {
    child.on('error', (err) => {
      stdout.destroy(err);
      resolve({ code: null, spawnError: err });
    });
    child.on('close', (code) => resolve({ code }));
  });

  let writeError: Error | null = null;
  try {
    await encryptStreamToFile(stdout, file);
  } catch (err) {
    writeError = err as Error;
    child.kill('SIGKILL');
  }
  const exit = await exited;
  clearTimeout(timer);

  if (exit.spawnError) {
    return { ok: false, error: `pg_dump tidak bisa dijalankan (${(exit.spawnError as any).code ?? exit.spawnError.message})` };
  }
  if (writeError) {
    console.error('[backup] tulis file terenkripsi gagal:', writeError.message);
    return { ok: false, error: 'Gagal menulis file backup di server.' };
  }
  if (exit.code !== 0) {
    return { ok: false, error: (stderr.trim().split('\n').pop() || `keluar dengan kode ${exit.code}`).slice(0, 200) };
  }
  return { ok: true };
}

// true bila database project tidak punya tabel, matview, atau partisi di luar katalog sistem.
// Gagal konek = null: pengecekan dilewati dan pg_dump yang melaporkan errornya.
async function isDatabaseEmpty(project, password: string): Promise<boolean | null> {
  const { localHost, localPort } = config.pg;
  const client = new pg.Client({
    host: localHost,
    port: localPort,
    user: project.role_name,
    password,
    database: project.db_name,
    ssl: false,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 15_000,
  });
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'm')
         AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg_toast%'`,
    );
    return rows[0].n === 0;
  } catch {
    return null;
  } finally {
    await client.end().catch(() => {});
  }
}

async function doBackup(project, trigger, actor, { localOnly = false } = {}) {
  const password = decryptSecret(project.password_enc);
  // Database kosong: tidak ada file, tidak ada upload, tidak ada baris riwayat. Hanya dicatat di log project.
  if ((await isDatabaseEmpty(project, password)) === true) {
    await logProject(project.slug, 'backup.skip', 'Backup dilewati: database kosong (tidak ada tabel)', { actor });
    return { id: null, status: 'skipped' as const };
  }
  const dir = path.join(config.backupDir, project.slug);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = `${project.slug}-${stamp}.dump.enc`;
  const file = path.join(dir, base);
  const r2Key = `${project.slug}/${base}`;

  const { rows } = await meta.query(
    "INSERT INTO portal_backups (slug, trigger, status, file_path) VALUES ($1, $2, 'running', $3) RETURNING id",
    [project.slug, trigger, file],
  );
  const id = Number(rows[0].id);

  const dump = await dumpEncrypted({ role: project.role_name, password, database: project.db_name, file });
  let status: 'ok' | 'failed' = 'failed';
  let error: string | null = null;
  if (!dump.ok) {
    await fs.unlink(file).catch(() => {});
    error = dump.error;
  } else {
    try {
      await fs.chmod(file, 0o600);
      const { size } = await fs.stat(file);
      const sha256 = await sha256File(file);
      if (!localOnly) await r2UploadFile(r2Key, file);
      await meta.query(
        "UPDATE portal_backups SET status = 'ok', size_bytes = $2, sha256 = $3, remote_key = $4 WHERE id = $1",
        [id, size, sha256, localOnly ? null : r2Key],
      );
      status = 'ok';
      if (localOnly) {
        await logProject(project.slug, 'backup.ok', `Backup pengaman (lokal) berhasil (${size} byte, terenkripsi)`, { actor });
      } else {
        try {
          await d1IndexUpsert({
            r2Key,
            ownerUsername: project.owner_username ?? null,
            projectSlug: project.slug,
            dbName: project.db_name,
            trigger,
            sizeBytes: size,
            sha256,
            createdAt: new Date().toISOString(),
          });
        } catch (err) {
          // Indeks hanya informasi: kegagalan di sini tidak membatalkan backup.
          console.error('[backup] indeks D1 gagal:', (err as Error).message);
          await logProject(project.slug, 'backup.index', 'Indeks D1 gagal ditulis (backup tetap tersimpan)', { level: 'warn', actor });
        }
        await logProject(
          project.slug,
          'backup.ok',
          `Backup ${trigger === 'schedule' ? 'terjadwal' : 'manual'} berhasil (${size} byte, terenkripsi, tersimpan di R2)`,
          { actor },
        );
      }
    } catch (err) {
      console.error('[backup] upload R2 gagal:', (err as Error).message);
      await fs.unlink(file).catch(() => {});
      error = 'Upload ke penyimpanan off-site gagal. Lihat log server untuk detail.';
    }
  }

  if (status === 'failed') {
    await meta.query("UPDATE portal_backups SET status = 'failed', error = $2 WHERE id = $1", [id, error]);
    await logProject(project.slug, 'backup.failed', `Backup gagal: ${error}`, { level: 'error', actor });
  }
  await meta.query('UPDATE portal_backup_schedules SET last_run_at = now(), last_status = $2 WHERE slug = $1', [project.slug, status]);
  return { id, status };
}

// Unduhan: dump plaintext (hasil dekripsi), siap dipakai pg_restore. Tag GCM diperiksa saat aliran habis.
export async function backupDownload(slug, id) {
  const f = await backupFile(slug, id);
  return { id: f.id, stream: await openBackupStream(f.path) };
}

// Restore backup ke database project yang sama. MENIMPA objek yang ada di dump (--clean).
// Tabel yang tidak ada di dump tidak dihapus. Langkah:
//  1. konfirmasi: body.confirm harus sama dengan slug;
//  2. backup pengaman (trigger manual) dibuat dulu; gagal = restore dibatalkan;
//  3. pg_restore membaca dump plaintext dari stdin, dalam satu transaksi (--single-transaction,
//     --exit-on-error). Gagal di tengah = transaksi di-rollback, database tidak berubah.
export async function restoreBackup(slug, id, { confirm }, actor) {
  const project = await findProject(validateName(slug));
  if (String(confirm ?? '') !== project.slug) {
    throw new PortalError(400, `Ketik nama database "${project.slug}" untuk mengonfirmasi restore.`);
  }
  if (project.status !== 'active') {
    throw new PortalError(409, 'Database sedang dibekukan (kuota atau traffic). Restore dibatalkan.');
  }
  if (!project.password_enc) {
    throw new PortalError(409, 'Password project belum tersimpan. Reset password dulu agar restore bisa dijalankan.');
  }
  if (!offsiteReady()) {
    throw new PortalError(503, 'Restore membutuhkan penyimpanan R2 untuk backup pengaman. Restore dibatalkan.');
  }
  const file = await backupFile(project.slug, id);
  if (busy) throw new PortalError(409, 'Backup lain sedang berjalan. Coba lagi sebentar lagi.');

  busy = true;
  try {
    const safety = await doBackup(project, 'manual', actor);
    if (safety.status === 'failed') {
      throw new PortalError(500, 'Backup pengaman gagal. Restore dibatalkan, database tidak diubah.');
    }
    await logProject(project.slug, 'backup.restore.start', `Restore dari backup #${file.id} dimulai`, { actor });
    const password = decryptSecret(project.password_enc);
    const input = await openBackupStream(file.path);
    await runPgRestore({ role: project.role_name, password, database: project.db_name, input });
    await logProject(project.slug, 'backup.restore.ok', `Restore dari backup #${file.id} berhasil`, { actor });
    return { status: 'ok', safetyBackupId: safety.id };
  } catch (err) {
    if (err instanceof PortalError) throw err;
    await logProject(
      project.slug,
      'backup.restore.failed',
      `Restore dari backup #${file.id} gagal, database tidak diubah: ${(err as Error).message}`,
      { level: 'error', actor },
    );
    throw new PortalError(500, 'Restore gagal dan database tidak diubah. Lihat log project untuk detail.');
  } finally {
    busy = false;
  }
}

// pg_restore dari stdin. Input yang rusak (tag GCM tidak cocok) menghentikan proses sebelum commit.
async function runPgRestore({ role, password, database, input }): Promise<void> {
  const { localHost, localPort } = config.pg;
  const args = [
    '--host', localHost, '--port', String(localPort),
    '--username', role, '--dbname', database,
    '--clean', '--if-exists', '--no-owner', '--no-acl',
    '--single-transaction', '--exit-on-error',
  ];
  const child = spawn(config.pgRestoreBin, args, {
    env: { ...process.env, PGPASSWORD: password, PGSSLMODE: 'disable' },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  child.stdin.on('error', () => {}); // EPIPE saat proses sudah berhenti: ditangani lewat exit code
  const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);

  const feedState: { error: Error | null } = { error: null };
  const feed = (async () => {
    try {
      for await (const chunk of input) {
        if (!child.stdin.write(chunk)) await once(child.stdin, 'drain');
      }
      child.stdin.end();
    } catch (err) {
      feedState.error = err as Error;
      child.kill('SIGKILL');
    }
  })();

  const code = await new Promise<number | null>((resolve, reject) => {
    child.on('error', (err) => reject(err));
    child.on('close', (c) => resolve(c));
  }).finally(() => clearTimeout(timer));
  await feed;
  if (feedState.error) throw new Error(`file backup tidak bisa dibaca: ${feedState.error.message}`);
  if (code !== 0) {
    const last = stderr.trim().split('\n').slice(-3).join(' | ');
    throw new Error(`pg_restore keluar dengan kode ${code}${last ? `: ${last}` : ''}`);
  }
}

// Hapus backup yang sudah lewat retensi (semua project, termasuk project yang sudah dihapus).
// Baris yang gagal dihapus dari R2 dibiarkan dan dicoba lagi di putaran berikutnya.
export async function pruneExpired(): Promise<void> {
  // Backup "running" yang tertinggal (mis. server restart di tengah jalan) ditandai gagal.
  await meta.query(
    "UPDATE portal_backups SET status = 'failed', error = 'Dibatalkan (server restart)' WHERE status = 'running' AND created_at < now() - interval '1 day'",
  );
  const { rows } = await meta.query(
    `SELECT id, slug, file_path, remote_key FROM portal_backups
     WHERE status <> 'running' AND created_at < now() - make_interval(days => $1::int)
     ORDER BY id LIMIT $2`,
    [RETENTION_DAYS, PRUNE_BATCH],
  );
  for (const r of rows) {
    if (r.remote_key) {
      try {
        await r2Delete(r.remote_key);
      } catch (err) {
        console.error('[backup] hapus R2 gagal (dicoba lagi):', (err as Error).message);
        continue;
      }
      await d1IndexDelete(r.remote_key).catch((err) => console.error('[backup] hapus indeks D1 gagal:', (err as Error).message));
    }
    if (r.file_path) await fs.unlink(r.file_path).catch(() => {});
    await meta.query('DELETE FROM portal_backups WHERE id = $1', [r.id]);
  }
}

async function findBackup(slug, id) {
  const project = await findProject(validateName(slug));
  const { rows } = await meta.query(
    'SELECT id, file_path, status, remote_key FROM portal_backups WHERE slug = $1 AND id = $2',
    [project.slug, Number(id)],
  );
  if (rows.length === 0) throw new PortalError(404, 'Backup tidak ditemukan.');
  return {
    id: Number(rows[0].id),
    filePath: rows[0].file_path,
    status: rows[0].status,
    remoteKey: rows[0].remote_key,
  };
}

// Unduhan dari salinan lokal (terenkripsi). File yang sudah lewat retensi tidak tersedia.
export async function backupFile(slug, id) {
  const b = await findBackup(slug, id);
  if (b.status !== 'ok' || !b.filePath) throw new PortalError(404, 'File backup tidak tersedia.');
  // Hanya file di dalam direktori backup portal yang boleh dikirim.
  const base = path.resolve(config.backupDir, slug) + path.sep;
  if (!path.resolve(b.filePath).startsWith(base)) throw new PortalError(500, 'Lokasi backup tidak valid.');
  await fs.access(b.filePath).catch(() => { throw new PortalError(404, 'File backup sudah tidak ada di server.'); });
  return { id: b.id, path: b.filePath };
}

export async function deleteBackup(slug, id, actor) {
  const b = await findBackup(slug, id);
  if (b.remoteKey) {
    try {
      await r2Delete(b.remoteKey);
    } catch (err) {
      console.error('[backup] hapus R2 gagal:', (err as Error).message);
      throw new PortalError(502, 'Gagal menghapus dari penyimpanan off-site. Coba lagi.');
    }
    await d1IndexDelete(b.remoteKey).catch((err) => console.error('[backup] hapus indeks D1 gagal:', (err as Error).message));
  }
  if (b.filePath) await fs.unlink(b.filePath).catch(() => {});
  await meta.query('DELETE FROM portal_backups WHERE id = $1', [b.id]);
  const project = await findProject(validateName(slug));
  await logProject(project.slug, 'backup.delete', `Backup #${b.id} dihapus`, { level: 'warn', actor });
  return { deleted: true };
}

// Scheduler: cek tiap menit. Jadwal dimajukan dulu agar tidak diulang bila gagal.
export function startBackupScheduler() {
  setInterval(async () => {
    if (busy) return;
    try {
      await pruneExpired();
    } catch (err) {
      console.error('[backup] pembersihan retensi:', (err as Error).message);
    }
    if (!offsiteReady()) return;
    let slug = null;
    try {
      const { rows } = await meta.query(
        `SELECT s.slug FROM portal_backup_schedules s
         WHERE s.interval_hours > 0 AND s.next_run_at <= now()
           AND NOT EXISTS (SELECT 1 FROM portal_projects p WHERE p.slug = s.slug AND p.status = 'paused')
         ORDER BY s.next_run_at LIMIT 1`,
      );
      if (rows.length === 0) return;
      slug = rows[0].slug;
      await meta.query('UPDATE portal_backup_schedules SET next_run_at = $2 WHERE slug = $1', [slug, nextSlot()]);
      await runBackup(slug, 'schedule', null);
    } catch (err) {
      if (err.status === 404 && slug) {
        // Project sudah dihapus: hentikan jadwalnya.
        await meta.query('DELETE FROM portal_backup_schedules WHERE slug = $1', [slug]).catch(() => {});
      }
      console.error('[backup] terjadwal:', err.message);
      // Pesan Telegram generik: detail error tetap di log server.
      if (slug && err.status !== 404) {
        sendTelegram(`🔴 Backup terjadwal project "${slug}" gagal. Lihat log server untuk detail.`);
      }
    }
  }, 60 * 1000).unref();
}
