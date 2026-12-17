// Backup sistem penuh (hanya developer). Isi satu run:
//   - registry.dump.enc : database pg_portal (akun, saldo, project, kode terenkripsi, pengaturan)
//   - globals.sql.enc   : role PostgreSQL global (pg_dumpall --globals-only)
//   - manifest.json.enc : daftar project dan backup project terbaru masing-masing (kunci objek di R2)
// Semua file dienkripsi dengan kunci backup yang sama dengan backup project. Disimpan lokal dan di R2.
// Dump setiap project TIDAK diulang di sini: backup project terjadwal tetap jalan sendiri, manifest hanya menunjuk ke hasil terakhirnya.
// Pemulihan sistem penuh dilakukan manual (lihat docs/backup-restore.md), bukan lewat tombol di portal.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { encryptStreamToFile } from './crypto.js';
import { PortalError, meta } from './db.js';
import { offsiteReady, r2Delete, r2UploadFile } from './offsite.js';
import { sendTelegram } from './notify.js';

const RETENTION_RUNS = 14; // jumlah run sistem yang disimpan (sekitar dua minggu dengan jadwal harian)
const RUN_TIMEOUT_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let running = false;

export async function ensureSystemBackupSchema() {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_system_backups (
      id          bigserial PRIMARY KEY,
      created_at  timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      trigger     text NOT NULL,          -- manual | schedule
      actor       text,
      status      text NOT NULL,          -- running | ok | failed
      size_bytes  bigint,
      files       jsonb NOT NULL DEFAULT '[]',   -- [{ name, remoteKey, sizeBytes }]
      error       text
    )`);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_system_backups_id_idx ON portal_system_backups (id DESC)');
}

// Koneksi ke PostgreSQL dari PG_ADMIN_URL, tetapi database diganti ke database registry.
function connectionParts(database: string) {
  const u = new URL(config.adminUrl);
  return {
    env: {
      ...process.env,
      PGPASSWORD: decodeURIComponent(u.password),
      PGSSLMODE: u.searchParams.get('sslmode') ?? 'prefer',
    },
    args: ['--host', u.hostname, '--port', u.port || '5432', '--username', decodeURIComponent(u.username)],
    database,
  };
}

// Menjalankan perintah PostgreSQL dan mengalirkan stdout ke file terenkripsi. Tanpa plaintext di disk.
async function dumpToEncrypted(bin: string, args: string[], env: NodeJS.ProcessEnv, file: string): Promise<void> {
  const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-500); });
  const timer = setTimeout(() => child.kill('SIGKILL'), RUN_TIMEOUT_MS);
  const exited = new Promise<{ code: number | null; spawnError?: Error }>((resolve) => {
    child.on('error', (err) => resolve({ code: null, spawnError: err }));
    child.on('close', (code) => resolve({ code }));
  });
  let writeError: Error | null = null;
  try {
    await encryptStreamToFile(child.stdout, file);
  } catch (err) {
    writeError = err as Error;
    child.kill('SIGKILL');
  }
  const exit = await exited;
  clearTimeout(timer);
  if (exit.spawnError) throw new Error(`${path.basename(bin)} tidak bisa dijalankan`);
  if (writeError) throw new Error('gagal menulis file terenkripsi');
  if (exit.code !== 0) {
    // Baris error yang sebenarnya biasanya di awal stderr; baris terakhir sering hanya "detail"/"query".
    const lines = stderr.trim().split('\n');
    const reason = lines.find((l) => /error/i.test(l)) ?? lines[lines.length - 1] ?? `kode ${exit.code}`;
    throw new Error(`${path.basename(bin)} gagal: ${reason.slice(0, 200)}`);
  }
}

async function buildManifest(runId: number) {
  const { rows } = await meta.query(
    `SELECT p.slug, p.owner_username, p.status, b.id AS backup_id, b.remote_key, b.created_at
     FROM portal_projects p
     LEFT JOIN LATERAL (
       SELECT id, remote_key, created_at FROM portal_backups
       WHERE slug = p.slug AND status = 'ok' ORDER BY id DESC LIMIT 1
     ) b ON true
     ORDER BY p.id`,
  );
  return {
    runId,
    createdAt: new Date().toISOString(),
    note: 'Pulihkan registry dan globals dulu, lalu tiap project dari backup project terbaru (remoteKey).',
    projects: rows.map((r) => ({
      slug: r.slug,
      owner: r.owner_username,
      status: r.status,
      backupId: r.backup_id === null ? null : Number(r.backup_id),
      remoteKey: r.remote_key ?? null,
      backupAt: r.created_at ?? null,
    })),
  };
}

async function pruneOldRuns() {
  const { rows } = await meta.query(
    `SELECT id, files FROM portal_system_backups
     WHERE status = 'ok' AND jsonb_array_length(files) > 0 ORDER BY id DESC OFFSET $1`,
    [RETENTION_RUNS],
  );
  for (const r of rows) {
    for (const f of r.files as Array<{ remoteKey: string }>) {
      await r2Delete(f.remoteKey).catch((err) => console.error('[system-backup] hapus R2 gagal:', err.message));
    }
    await fs.rm(path.join(config.backupDir, 'system', String(r.id)), { recursive: true, force: true });
    await meta.query("UPDATE portal_system_backups SET files = '[]' WHERE id = $1", [r.id]);
  }
}

export async function runSystemBackup(trigger: 'manual' | 'schedule', actor: string | null) {
  if (!offsiteReady()) {
    throw new PortalError(503, 'Penyimpanan R2 belum dikonfigurasi di server. Backup sistem dibatalkan.');
  }
  if (running) throw new PortalError(409, 'Backup sistem lain sedang berjalan.');
  running = true;
  const { rows } = await meta.query(
    `INSERT INTO portal_system_backups (trigger, actor, status) VALUES ($1, $2, 'running') RETURNING id`,
    [trigger, actor],
  );
  const runId = Number(rows[0].id);
  const dir = path.join(config.backupDir, 'system', String(runId));
  try {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const files: Array<{ name: string; remoteKey: string; sizeBytes: number }> = [];
    const addFile = async (name: string, file: string) => {
      const remoteKey = `system/${runId}/${name}`;
      await r2UploadFile(remoteKey, file);
      const st = await fs.stat(file);
      files.push({ name, remoteKey, sizeBytes: st.size });
    };

    const conn = connectionParts(config.metaDb);
    const registry = path.join(dir, 'registry.dump.enc');
    await dumpToEncrypted(config.pgDumpBin, [
      '--format=custom', '--no-owner', '--no-acl', ...conn.args, '--dbname', conn.database,
    ], conn.env, registry);
    await addFile('registry.dump.enc', registry);

    const globals = path.join(dir, 'globals.sql.enc');
    // --no-role-passwords: pg_authid hanya bisa dibaca superuser. Password role project tersimpan terenkripsi di registry.
    await dumpToEncrypted(config.pgDumpallBin, ['--globals-only', '--no-role-passwords', ...conn.args], conn.env, globals);
    await addFile('globals.sql.enc', globals);

    const manifest = await buildManifest(runId);
    const manifestFile = path.join(dir, 'manifest.json.enc');
    await encryptStreamToFile(Readable.from([Buffer.from(JSON.stringify(manifest, null, 2))]), manifestFile);
    await addFile('manifest.json.enc', manifestFile);

    const total = files.reduce((n, f) => n + f.sizeBytes, 0);
    await meta.query(
      `UPDATE portal_system_backups SET status = 'ok', finished_at = now(), size_bytes = $2, files = $3 WHERE id = $1`,
      [runId, total, JSON.stringify(files)],
    );
    await pruneOldRuns().catch((err) => console.error('[system-backup] retensi:', err.message));
    return { id: runId, status: 'ok' as const, sizeBytes: total, projects: manifest.projects.length };
  } catch (err) {
    const message = (err as Error).message;
    console.error('[system-backup] gagal:', message);
    await meta.query(
      `UPDATE portal_system_backups SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`,
      [runId, message.slice(0, 300)],
    );
    await fs.rm(dir, { recursive: true, force: true });
    sendTelegram(`🔴 Backup sistem #${runId} gagal. Lihat log server untuk detail.`).catch(() => {});
    return { id: runId, status: 'failed' as const };
  } finally {
    running = false;
  }
}

export async function listSystemBackups({ limit = 30 } = {}) {
  const { rows } = await meta.query(
    `SELECT id, created_at, finished_at, trigger, actor, status, size_bytes, error,
            jsonb_array_length(files) AS file_count
     FROM portal_system_backups ORDER BY id DESC LIMIT $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    trigger: r.trigger,
    actor: r.actor,
    status: r.status,
    sizeBytes: r.size_bytes === null ? null : Number(r.size_bytes),
    fileCount: Number(r.file_count),
    error: r.error,
  }));
}

// Jadwal harian: jika tidak ada run dalam 24 jam terakhir (dan R2 siap), jalankan satu run.
export function startSystemBackupScheduler() {
  setInterval(async () => {
    if (running || !offsiteReady()) return;
    try {
      const { rows } = await meta.query(
        // Gagal juga dihitung: jadwal tidak mengulang tiap menit (spam). Coba lagi setelah 24 jam, atau manual.
        `SELECT 1 FROM portal_system_backups WHERE status IN ('ok', 'running', 'failed') AND created_at > now() - ($1 * interval '1 millisecond') LIMIT 1`,
        [DAY_MS],
      );
      if (rows.length) return;
      await runSystemBackup('schedule', null);
    } catch (err) {
      console.error('[system-backup] terjadwal:', (err as Error).message);
    }
  }, 60 * 1000).unref();
}
