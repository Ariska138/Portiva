// Mengirim file SQL hasil `drizzle-kit generate` ke POST /migrate/stage (token scope migrate).
// Tidak memakai drizzle-kit migrate, karena drizzle-kit butuh koneksi database langsung.
//
// Pemakaian:
//   PFX_MIGRATE_TOKEN=pgp_pj_... node examples/drizzle/stage-generated.mjs LMS drizzle/0000_nama.sql
//   (awalan env, lalu file SQL. Tambahkan --apply untuk benar-benar mengirim; tanpa itu hanya menampilkan rencana.)
//
// Nama migrasi diambil dari nama file (huruf kecil, angka, garis bawah). Hasil validasi ada di respons server.
// Server menolak statement di luar allowlist (mis. CREATE TYPE untuk enum), jadi file itu gagal dengan 422 tanpa perubahan.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function migrationName(file) {
  const base = path.basename(file, '.sql').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+/, '');
  return base.slice(0, 80) || 'migrasi';
}

export async function stageFile({ prefix, file, apply = false, env = process.env, fetchImpl = fetch }) {
  const baseUrl = env[`${prefix}_API_URL`];
  const token = env[`${prefix}_MIGRATE_TOKEN`];
  if (!baseUrl || !token) throw new Error(`${prefix}_API_URL atau ${prefix}_MIGRATE_TOKEN belum di-set`);
  const sql = await readFile(file, 'utf8');
  const name = migrationName(file);
  if (!apply) return { dryRun: true, name, bytes: Buffer.byteLength(sql, 'utf8') };
  const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/migrate/stage`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, sql }),
    signal: AbortSignal.timeout(130_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) throw new Error(`migrate/stage ${res.status}: ${body?.error ?? 'respons tidak valid'}`);
  return body;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [prefix, file, flag] = process.argv.slice(2);
  if (!prefix || !file) {
    console.error('Pemakaian: node stage-generated.mjs <PREFIX> <file.sql> [--apply]');
    process.exit(2);
  }
  stageFile({ prefix, file, apply: flag === '--apply' })
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
