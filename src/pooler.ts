import crypto from 'node:crypto';
// Sinkronisasi konfigurasi PgBouncer (pooler publik di port 6432) dari registry portal.
//
// Portal menulis tiga file ke PG_POOLER_DIR (milik pgportal):
//   databases.ini  -> [databases]: setiap database project -> PostgreSQL localhost
//   userlist.txt   -> kredensial role project (plaintext, hanya dibaca root/postgres)
//   hba.conf       -> izin per IP: hostssl untuk alamat eksternal, host untuk loopback
// hba.conf ditulis paling akhir karena itu pemicu layanan root pg-portal-pooler-sync.
//
// PgBouncer memakai default-tolak: alamat yang tidak ada di hba.conf langsung ditolak.
// Karena klien terlihat dengan IP aslinya, filter IP per project bekerja di sini.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { decryptSecret } from './crypto.js';
import { meta } from './db.js';

const isLoopback = (cidr) => cidr.startsWith('127.') || cidr.startsWith('::1/');
const quote = (s) => `"${String(s).replace(/"/g, '""')}"`;

// Verifier SCRAM-SHA-256 (format yang dibaca PgBouncer di userlist.txt).
function scramVerifier(password, iterations = 4096) {
  const salt = crypto.randomBytes(16);
  const salted = crypto.pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const hmac = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest();
  const clientKey = hmac(salted, 'Client Key');
  const storedKey = crypto.createHash('sha256').update(clientKey).digest();
  const serverKey = hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

export async function syncPooler() {
  const { rows: projects } = await meta.query(
    'SELECT slug, db_name, role_name, password_enc FROM portal_projects ORDER BY slug',
  );
  const { rows: entries } = await meta.query('SELECT slug, cidr FROM portal_access ORDER BY slug, id');
  const bySlug = new Map();
  for (const e of entries) {
    if (!bySlug.has(e.slug)) bySlug.set(e.slug, []);
    bySlug.get(e.slug).push(e);
  }

  const databases = ['; GENERATED oleh finlupDB. Jangan diedit manual.', '[databases]'];
  const userlist = ['; GENERATED oleh finlupDB. Jangan diedit manual.'];
  const hba = ['# GENERATED oleh finlupDB. Jangan diedit manual.', '# Format: <tipe> <database> <role> <alamat> scram-sha-256'];

  for (const p of projects) {
    databases.push(`${p.db_name} = host=127.0.0.1 port=${config.pg.localPort} dbname=${p.db_name}`);
    if (p.password_enc) {
      // Password asli tetap ditulis: PgBouncer dengan auth_type=hba memerlukannya untuk login ke server.
      // Verifier SCRAM saja tidak cukup (lihat catatan di README). Jangan ubah tanpa menguji login via pooler.
      userlist.push(`${quote(p.role_name)} ${quote(decryptSecret(p.password_enc))}`);
    }
    for (const e of bySlug.get(p.slug) ?? []) {
      const type = isLoopback(e.cidr) ? 'host' : 'hostssl';
      hba.push(`${type} ${p.db_name} ${p.role_name} ${e.cidr} scram-sha-256 # ${p.slug}`);
    }
  }

  // Akun statistik untuk pengukuran traffic (SHOW STATS). Hanya lewat localhost, dengan verifier SCRAM.
  if (config.pgbouncer.user && config.pgbouncer.password) {
    userlist.push(`${quote(config.pgbouncer.user)} ${quote(scramVerifier(config.pgbouncer.password))}`);
    hba.push(`host pgbouncer ${config.pgbouncer.user} 127.0.0.1/32 scram-sha-256 # finlupDB stats`);
    hba.push(`host pgbouncer ${config.pgbouncer.user} ::1/128 scram-sha-256 # finlupDB stats`);
  }

  const dir = config.poolerDir;
  await fs.mkdir(dir, { recursive: true, mode: 0o750 });
  await fs.writeFile(path.join(dir, 'databases.ini'), databases.join('\n') + '\n', { mode: 0o640 });
  await fs.writeFile(path.join(dir, 'userlist.txt'), userlist.join('\n') + '\n', { mode: 0o640 });
  // hba.conf terakhir: pemicu path unit.
  await fs.writeFile(path.join(dir, 'hba.conf'), hba.join('\n') + '\n', { mode: 0o640 });
  return { projects: projects.length, users: userlist.length - 1, rules: hba.length - 2 };
}
