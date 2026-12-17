# Drizzle ORM dan drizzle-kit di project portal

Berlaku untuk semua project. Ganti `<slug>` dengan slug project. URL dasar Token API adalah `https://cloud.finlup.id/v1/projects/<slug>`. Awalan env: slug dalam huruf besar (`lms` -> `LMS`).

Versi yang diuji: drizzle-orm 0.45.4, drizzle-kit 0.31.11, pg 8.23.1, Node 22.

## Dua jalur

| Kebutuhan | Tunnel SSH | Token API |
|---|---|---|
| `drizzle-kit generate` | Ya (lokal, tanpa database) | Ya (lokal, tanpa database) |
| `drizzle-kit migrate` / `push` langsung ke database | Ya | **Tidak**. drizzle-kit butuh koneksi driver langsung |
| drizzle-orm: select, insert, update, delete | Ya (`drizzle-orm/node-postgres`) | Ya (`drizzle-orm/pg-proxy`), satu statement per panggilan |
| Transaksi (`db.transaction`) | Ya | **Tidak didukung** (pg-proxy menolaknya) |
| Migrasi dari VPS atau serverless | Tidak (butuh laptop dengan tunnel) | Ya, lewat `POST /migrate/stage` (token scope migrate) |

Tunnel SSH: lihat `docs/tunnel-ssh.md`. Token API: lihat `docs/api-token.md`.

## 1. Tunnel SSH: drizzle-kit dan drizzle-orm penuh

Pasang paket:

```bash
npm i drizzle-orm pg
npm i -D drizzle-kit tsx
```

`.env` (salin `DATABASE_URL` dari tab Tunnel SSH, isi password):

```bash
DATABASE_URL=postgresql://<role>:<password>@localhost:15432/<database>?sslmode=disable
```

`drizzle.config.ts`:

```ts
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: process.env.DATABASE_URL! },
});
```

`drizzle-kit` 0.31.11 memuat `.env` di root proyek sendiri (sudah diuji tanpa `dotenv`). Untuk aplikasi, jalankan dengan `node --env-file=.env` (Node 20.6+) atau muat `.env` dengan cara yang sudah dipakai proyekmu.

Perintah (tunnel harus aktif untuk `migrate` dan `push`):

```bash
npx drizzle-kit generate   # membuat file SQL di drizzle/, tanpa database
npx drizzle-kit migrate    # menerapkan file yang belum pernah dijalankan (disarankan)
npx drizzle-kit push       # sinkron langsung tanpa file, hanya untuk pengembangan
```

- `migrate` mencatat riwayat di `drizzle.__drizzle_migrations`. Schema `drizzle` dibuat otomatis di database project. Role harus punya hak CREATE di database itu (untuk project yang dibuat portal, role owner sudah punya hak ini).
- Menjalankan `migrate` lagi tidak mengubah apa pun (sudah diuji).
- Jangan campur `push` dan `migrate` pada database yang sama. Tabel yang sudah dibuat `push` akan membuat `migrate` gagal (`relation already exists`).

Klien (`src/db/index.ts`):

```ts
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

export const db = drizzle(process.env.DATABASE_URL!, { schema });
```

## 2. Token API: drizzle-orm di atas pg-proxy

Pasang hanya `drizzle-orm` (tanpa `pg`). Env:

```bash
LMS_API_URL=https://cloud.finlup.id/v1/projects/lms
LMS_API_TOKEN=pgp_pj_...          # scope read atau read_write
```

Klien (`examples/drizzle/token-api.mjs` berisi versi JavaScript yang sudah diuji):

```ts
import { drizzle } from 'drizzle-orm/pg-proxy';
import * as schema from './schema';

const BASE_URL = process.env.LMS_API_URL;
const TOKEN = process.env.LMS_API_TOKEN;

export const dbToken = drizzle(
  async (sql, params, method) => {
    const res = await fetch(BASE_URL + '/query', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ sql, params, rowMode: method === 'all' ? 'array' : undefined }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.ok) throw new Error('Token API ' + res.status + ': ' + (body?.error ?? 'respons tidak valid'));
    // pg-proxy memetakan baris berdasarkan posisi kolom. Method "all" minta array.
    return { rows: body.rows };
  },
  { schema },
);
```

Catatan:
- Gunakan `rowMode: "array"` untuk mempertahankan posisi kolom saat JOIN.
- Error dari server dibungkus Drizzle sebagai `Failed query: ...`. Pesan asli ada di `err.cause`.
- Scope `read` hanya bisa SELECT (role visitor). Insert, update, dan delete butuh `read_write`.
- Uji: CRUD (insert returning, select where, update where returning, delete where returning) berhasil terhadap database dev dengan server tiruan yang mengikuti kontrak `/query`. Uji ke project nyata belum dilakukan.

## 3. Migrasi dari VPS atau serverless

drizzle-kit tidak bisa dijalankan lewat HTTP. Alurnya: generate di laptop, lalu kirim file SQL ke `/migrate/stage`.

```bash
npx drizzle-kit generate                       # di laptop, menghasilkan drizzle/0000_nama.sql
PFX_MIGRATE_TOKEN=pgp_pj_... node examples/drizzle/stage-generated.mjs LMS drizzle/0000_nama.sql          # simulasi
PFX_MIGRATE_TOKEN=pgp_pj_... node examples/drizzle/stage-generated.mjs LMS drizzle/0000_nama.sql --apply  # kirim
```

Yang perlu diketahui:
- Server memvalidasi SQL dengan allowlist (`CREATE TABLE`, `ALTER TABLE`, `CREATE INDEX`, `INSERT`, `UPDATE`, `DELETE`, `DROP TABLE`, `DROP INDEX`). Statement lain ditolak (422) tanpa perubahan. Contoh yang ditolak: `CREATE TYPE` untuk enum `pgEnum`, dan `DO`.
- Penerapan memakai backup pengaman lebih dulu, lalu satu transaksi, dan dicatat di `app_schema_migrations` dengan versi `stage:<id>:<name>`.
- Riwayat `drizzle.__drizzle_migrations` tidak diperbarui oleh jalur ini. Jangan lanjut dengan `drizzle-kit migrate` dari laptop untuk database yang sama tanpa menyamakan riwayatnya dulu.
- Nama migrasi (dari nama file) harus huruf kecil, angka, dan garis bawah, maksimal 80 karakter.
- Jalur ini belum diuji end-to-end terhadap project nyata (hanya terhadap server tiruan).

## Batasan ringkas

- Tidak ada transaksi lewat Token API.
- Hasil maksimal 1.000 baris per query, timeout 5 detik.
- Satu statement per request.
