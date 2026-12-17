import { serve } from '@hono/node-server';
import { config } from './config.js';
import { ensureSchema, pruneRecords } from './db.js';
import { backfillDefaultLocal, ensureAccessSchema, startAccessRefresh } from './access.js';
import { ensureBackupSchema, startBackupScheduler } from './backup.js';
import { ensureSystemBackupSchema, startSystemBackupScheduler } from './system-backup.js';
import { ensureD1Schema } from './offsite.js';
import { syncPooler } from './pooler.js';
import { startSampler } from './monitor.js';
import { enforceQuotas } from './quota.js';
import { ensureUserSchema } from './auth.js';
import { ensureQrisSchema } from './qris.js';
import { ensureExpenseSchema } from './expenses.js';
import { ensureFinanceSchema } from './finance.js';
import { ensureSaldoSchema } from './saldo.js';
import { ensureMcpSchema } from './mcp.js';
import { ensureOAuthSchema } from './oauth.js';
import { ensureApiTokenSchema } from './api-tokens.js';
import { ensureStagedMigrationSchema } from './staged-migrations.js';
import { ensureSshKeySchema, writeTunnelKeys } from './ssh-keys.js';
import { ensureStorageSchema } from './storage.js';
import { createApp } from './app.js';

const app = createApp();

async function main(): Promise<void> {
  await ensureSchema();
  await ensureUserSchema();
  await ensureSaldoSchema();
  await ensureExpenseSchema();
  await ensureFinanceSchema();
  await ensureQrisSchema();
  await ensureAccessSchema();
  await ensureBackupSchema();
  // Indeks backup di D1 (opsional, hanya bila penyimpanan off-site dikonfigurasi).
  if (config.offsite) {
    await ensureD1Schema().catch((err) => console.error('[backup] skema D1 gagal:', (err as Error).message));
  }
  await ensureMcpSchema();
  await ensureOAuthSchema();
  await ensureApiTokenSchema();
  await ensureStagedMigrationSchema();
  await ensureSshKeySchema();
  await ensureStorageSchema();
  await writeTunnelKeys().catch((err) => console.error('[ssh-keys] tulis awal gagal:', (err as Error).message));
  await ensureSystemBackupSchema();
  startBackupScheduler();
  startSystemBackupScheduler();
  await backfillDefaultLocal();
  await syncPooler();
  startAccessRefresh();
  await pruneRecords().catch((err) => console.error('[prune]', (err as Error).message));
  setInterval(() => pruneRecords().catch(() => {}), 24 * 60 * 60 * 1000).unref();
  startSampler();
  // Pemeriksaan kuota: pertama segera, lalu tiap 5 menit.
  enforceQuotas().catch((err) => console.error('[quota]', (err as Error).message));
  setInterval(() => enforceQuotas().catch((err) => console.error('[quota]', (err as Error).message)), 5 * 60 * 1000).unref();
  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, () => {
    console.log(`finlupDB jalan di http://${config.host}:${config.port}`);
  });
}

main().catch((err) => {
  console.error('Gagal start:', (err as Error).message);
  process.exit(1);
});
