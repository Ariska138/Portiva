function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Env ${name} wajib diisi (lihat .env.example)`);
  return value;
}

export interface PgConfig {
  publicHost: string;
  publicPort: number;
  sslmode: string;
  localHost: string;
  localPort: number;
  localCopyPort: number;
}

export interface ClerkConfig {
  publishableKey: string;
  secretKey: string;
  authorizedParties: string[];
}

export interface MonitorConfig {
  diskPath: string;
  intervalMs: number;
  httpTargets: string[];
}

export interface PgbouncerConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  ssl: boolean;
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
}

// Midtrans Snap untuk top-up otomatis. Kosong = metode otomatis tidak bisa dipakai.
export interface MidtransConfig {
  serverKey: string;
  clientKey: string;
  // "sandbox" atau "production". Menentukan host API dan skrip snap.js.
  env: 'sandbox' | 'production';
}

// Penyimpanan off-site backup: R2 (S3-compatible) untuk file, D1 untuk indeks informasi backup.
// null = belum lengkap; backup dan jadwal dinonaktifkan sampai semua env terisi.
export interface OffsiteConfig {
  accountId: string;
  apiToken: string;
  d1DatabaseId: string;
  r2Bucket: string;
  r2AccessKeyId: string;
  r2SecretAccessKey: string;
}

// Penyimpanan file per project (Garage, S3-compatible). Null bila env belum lengkap: fitur storage nonaktif.
export interface GarageConfig {
  adminUrl: string;
  adminToken: string;
  s3Endpoint: string;
  region: string;
}

export interface Config {
  // Domain dasar untuk endpoint query per project: <project>.<apiBaseDomain>.
  apiBaseDomain: string;
  port: number;
  host: string;
  trustProxy: boolean;
  // Origin publik portal (mis. https://cloud.finlup.id). Kosong = diturunkan dari header request.
  publicOrigin: string;
  adminUrl: string;
  metaDb: string;
  pg: PgConfig;
  backupDir: string;
  pgDumpBin: string;
  pgDumpallBin: string;
  pgRestoreBin: string;
  offsite: OffsiteConfig | null;
  garage: GarageConfig | null;
  poolerDir: string;
  attemptsFile: string;
  hbaAccessFile: string;
  // File authorized_keys untuk user pgtunnel (kunci SSH per akun, lihat ssh-keys.ts). Disalin layanan root.
  tunnelKeysFile: string;
  secretKey: string;
  clerk: ClerkConfig;
  monitor: MonitorConfig;
  pgbouncer: PgbouncerConfig;
  telegram: TelegramConfig;
  midtrans: MidtransConfig;
}

function offsiteFromEnv(): OffsiteConfig | null {
  const values = {
    accountId: process.env.CF_ACCOUNT_ID ?? '',
    apiToken: process.env.CF_API_TOKEN ?? '',
    d1DatabaseId: process.env.CF_D1_DATABASE_ID ?? '',
    r2Bucket: process.env.R2_BUCKET ?? '',
    r2AccessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    r2SecretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
  };
  return Object.values(values).every(Boolean) ? values : null;
}

function garageFromEnv(): GarageConfig | null {
  const values = {
    adminUrl: process.env.GARAGE_ADMIN_URL ?? '',
    adminToken: process.env.GARAGE_ADMIN_TOKEN ?? '',
    s3Endpoint: process.env.GARAGE_S3_ENDPOINT ?? '',
    region: process.env.GARAGE_REGION ?? 'garage',
  };
  return values.adminUrl && values.adminToken && values.s3Endpoint ? values : null;
}

export const config: Config = {
  apiBaseDomain: (process.env.PG_API_BASE_DOMAIN ?? 'db.finlup.id').toLowerCase(),
  port: Number(process.env.PORT ?? 4010),
  // Default hanya localhost. Taruh di belakang reverse proxy (Caddy/Nginx) dengan TLS.
  host: process.env.HOST ?? '127.0.0.1',
  // Isi 1 jika portal berada di belakang reverse proxy, supaya IP klien diambil dari X-Forwarded-For.
  trustProxy: process.env.TRUST_PROXY === '1',
  publicOrigin: (process.env.PORTAL_PUBLIC_ORIGIN ?? '').replace(/\/+$/, ''),
  // Koneksi admin Postgres: role dengan CREATEROLE + CREATEDB (atau superuser).
  adminUrl: required('PG_ADMIN_URL'),
  // Database tempat registry portal disimpan (dibuat otomatis). Jangan pakai database aplikasi.
  metaDb: process.env.PG_META_DB ?? 'pg_portal',
  pg: {
    // Host & port yang ditampilkan ke user di connection string.
    publicHost: process.env.PG_PUBLIC_HOST ?? 'localhost',
    publicPort: Number(process.env.PG_PUBLIC_PORT ?? 5432),
    sslmode: process.env.PG_SSLMODE ?? 'require',
    // Untuk string "localhost" (mis. lewat SSH tunnel: ssh -L 5432:127.0.0.1:5432 <vps>).
    localHost: process.env.PG_LOCAL_HOST ?? 'localhost',
    localPort: Number(process.env.PG_LOCAL_PORT ?? 5432),
    // Port di laptop untuk string "localhost" (SSH tunnel: ssh -N -L 15432:127.0.0.1:5432 <vps>). Jangan 5432: itu PostgreSQL lokal laptop.
    localCopyPort: Number(process.env.PG_LOCAL_COPY_PORT ?? 15432),
  },
  // Backup per project: direktori file dump dan binary pg_dump (harus versi >= server).
  backupDir: process.env.PG_BACKUP_DIR ?? '/var/lib/pg-portal/backups',
  pgDumpBin: process.env.PG_DUMP_BIN ?? 'pg_dump',
  // Dipakai backup sistem untuk role global (pg_dumpall --globals-only).
  pgDumpallBin: process.env.PG_DUMPALL_BIN ?? 'pg_dumpall',
  // Restore backup per project. Versi harus sama atau lebih baru dari pg_dump yang membuat file.
  pgRestoreBin: process.env.PG_RESTORE_BIN ?? 'pg_restore',
  offsite: offsiteFromEnv(),
  garage: garageFromEnv(),
  // Direktori file PgBouncer (databases.ini, userlist.txt, hba.conf) yang disinkronkan layanan root.
  poolerDir: process.env.PG_POOLER_DIR ?? '/var/lib/pg-portal/pooler',
  // File kejadian koneksi (ditulis pg-portal-access-log, dibaca halaman Akses jaringan).
  attemptsFile: process.env.PG_ATTEMPTS_FILE ?? '/var/lib/pg-portal/attempts.log',
  // File izin akses (dibaca layanan root hba-sync). Portal menulis ke sini, bukan ke /etc/postgresql.
  hbaAccessFile: process.env.PG_ACCESS_FILE ?? '/var/lib/pg-portal/hba-access.conf',
  tunnelKeysFile: process.env.PG_TUNNEL_KEYS_FILE ?? '/var/lib/pg-portal/pgtunnel-authorized_keys',
  // Kunci enkripsi password project (AES-256-GCM). 32 byte, base64. Hilang = password tidak bisa dibuka.
  secretKey: required('PORTAL_SECRET_KEY'),
  // Login memakai Clerk. Publishable key dikirim ke browser; secret key hanya di server (verifikasi token).
  clerk: {
    publishableKey: required('CLERK_PUBLISHABLE_KEY'),
    secretKey: required('CLERK_SECRET_KEY'),
    // Origin yang boleh menerbitkan token (klaim azp). Pisahkan dengan koma.
    authorizedParties: (process.env.CLERK_AUTHORIZED_PARTIES ?? 'http://localhost:4010,https://cloud.finlup.id')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  monitor: {
    diskPath: process.env.MONITOR_DISK_PATH ?? '/',
    intervalMs: Number(process.env.MONITOR_INTERVAL_MS ?? 30_000),
    httpTargets: (process.env.MONITOR_HTTP_TARGETS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
  // Konsol admin PgBouncer untuk membaca SHOW STATS (traffic). User kosong = pengukuran nonaktif.
  pgbouncer: {
    host: process.env.PGB_HOST ?? '127.0.0.1',
    port: Number(process.env.PGB_PORT ?? 6432),
    user: process.env.PGB_STATS_USER ?? '',
    password: process.env.PGB_STATS_PASSWORD ?? '',
    // PgBouncer memakai TLS (client_tls_sslmode = require). Koneksi lokal memakai sertifikatnya tanpa verifikasi.
    ssl: process.env.PGB_SSL !== '0',
  },
  // Bot Telegram khusus pg_portal. Kosong = notifikasi nonaktif.
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
    chatId: process.env.TELEGRAM_CHAT_ID ?? '',
  },
  // Midtrans: server key hanya di server (Basic auth ke API, verifikasi webhook). Client key boleh di browser.
  midtrans: {
    serverKey: process.env.MIDTRANS_SERVER_KEY ?? '',
    clientKey: process.env.MIDTRANS_CLIENT_KEY ?? '',
    env: process.env.MIDTRANS_ENV === 'production' ? 'production' : 'sandbox',
  },
};
