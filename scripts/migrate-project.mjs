#!/usr/bin/env node
// Menjalankan migrasi project lewat POST /migrate (token scope migrate, lihat docs/integrasi-finlupdb.md).
//
// Pemakaian:
//   PG_MIGRATE_TOKEN=pgp_pj_... node scripts/migrate-project.mjs --slug dvlup --dir migrations/dvlup
//   PG_MIGRATE_TOKEN=pgp_pj_... node scripts/migrate-project.mjs --slug dvlup --dir migrations/dvlup --apply
//
// Opsi:
//   --slug   slug project (wajib)
//   --dir    folder berisi manifest.json dan file migrasi (wajib)
//   --to     berhenti setelah versi ini (ikut dijalankan). Default: semua migrasi auto
//   --base   origin API. Default: https://<slug>.db.finlup.id (hanya host ini yang dipakai)
//   --apply  benar-benar mengirim permintaan. Tanpa flag ini hanya menampilkan rencana (dry-run)
//
// Aturan keamanan:
//   - Token hanya dari env PG_MIGRATE_TOKEN, tidak pernah dari argumen atau dicetak.
//   - Dry-run adalah default. Tanpa --apply tidak ada permintaan ke server.
//   - Migrasi dikirim berurutan. Berhenti di kegagalan pertama (tidak melewati migrasi yang gagal).
//   - Migrasi yang sudah diterapkan dijawab "skipped" oleh server, jadi menjalankan ulang aman.
//   - Checksum file lokal dibandingkan dengan yang dicatat server. Beda = berhenti dengan peringatan.
//   - Base URL harus https, kecuali localhost (untuk pengujian).
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const REQUEST_TIMEOUT_MS = 130_000; // server: statement_timeout 120 detik + overhead

function fail(message, code = 1) {
  console.error(`Gagal: ${message}`);
  process.exit(code);
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

// Mengembalikan daftar migrasi auto berurutan dari manifest, dipotong sampai --to (jika ada).
export function selectMigrations(manifest, to) {
  if (!manifest || !Array.isArray(manifest.migrations)) throw new Error('manifest.json: "migrations" harus berupa array.');
  const auto = manifest.migrations.filter((m) => m.runner === 'auto');
  if (!to) return auto;
  const idx = auto.findIndex((m) => m.version === to);
  if (idx === -1) throw new Error(`Versi "${to}" tidak ditemukan sebagai migrasi auto di manifest.`);
  return auto.slice(0, idx + 1);
}

export function resolveBase(slug, base) {
  const url = new URL(base ?? `https://${slug}.db.finlup.id`);
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Base URL harus https (http hanya untuk localhost).');
  }
  return url;
}

async function main() {
  const { values } = parseArgs({
    options: {
      slug: { type: 'string' },
      dir: { type: 'string' },
      to: { type: 'string' },
      base: { type: 'string' },
      apply: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (!values.slug || !values.dir) {
    fail('Pemakaian: --slug <slug> --dir <folder migrasi> [--to <versi>] [--apply]', 2);
  }

  const dir = path.resolve(process.cwd(), values.dir);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  } catch (err) {
    fail(`tidak bisa membaca ${path.join(values.dir, 'manifest.json')}: ${err.message}`);
  }

  let plan;
  try {
    plan = await Promise.all(
      selectMigrations(manifest, values.to).map(async (m) => {
        const text = await readFile(path.join(dir, m.file), 'utf8');
        return { version: m.version, file: m.file, checksum: sha256(text) };
      }),
    );
  } catch (err) {
    fail(err.message);
  }

  console.log(`Project: ${values.slug}${values.to ? ` (berhenti di ${values.to})` : ''}`);
  for (const p of plan) console.log(`  ${p.version}  ${p.checksum.slice(0, 12)}  ${p.file}`);

  if (!values.apply) {
    console.log(`\nDry-run: tidak ada permintaan dikirim. Jalankan ulang dengan --apply untuk menerapkan.`);
    return;
  }

  const token = process.env.PG_MIGRATE_TOKEN;
  if (!token) fail('set env PG_MIGRATE_TOKEN (token scope migrate). Token tidak diterima lewat argumen.', 2);

  let url;
  try {
    url = resolveBase(values.slug, values.base);
  } catch (err) {
    fail(err.message, 2);
  }
  const endpoint = new URL('/migrate', url);

  for (const p of plan) {
    let res;
    let body;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ version: p.version }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      body = await res.json().catch(() => ({}));
    } catch (err) {
      fail(`${p.version}: permintaan gagal (${err.name === 'TimeoutError' ? 'timeout' : 'jaringan'}). Berhenti.`);
    }

    if (!res.ok || body.ok !== true) {
      fail(`${p.version}: HTTP ${res.status} ${body.error ?? ''} Berhenti, migrasi berikutnya tidak dijalankan.`);
    }
    if (body.checksum && body.checksum !== p.checksum) {
      fail(
        `${p.version}: checksum server (${body.checksum.slice(0, 12)}) beda dengan file lokal (${p.checksum.slice(0, 12)}). ` +
          'Deploy file ini dulu, atau periksa apakah file lokal berubah. Berhenti.',
      );
    }
    console.log(`  ${p.version}: ${body.status}`);
  }
  console.log('Selesai.');
}

// Hanya jalankan saat dipanggil langsung, supaya fungsi murni bisa diimpor di tes.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => fail(err.message));
}
