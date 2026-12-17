# API token project

Panduan untuk aplikasi eksternal (mis. Next.js di Vercel), developer, dan AI agent yang mengakses database project lewat token.

Spesifikasi lengkap (OpenAPI 3.1, bisa dibaca mesin dan dibuka di editor OpenAPI):

```
https://cloud.finlup.id/openapi/token-api.json
```

Spesifikasi dibuat dari route di kode (`src/routes/v1.ts` dan `src/routes/db-host.ts`), jadi selalu sesuai dengan perilaku server saat itu.

## 0. Mulai cepat (VPS, Vercel, serverless)

Penamaan dari slug project. Slug `lms` memakai path `/v1/projects/lms` dan env `LMS_API_URL`, `LMS_API_TOKEN`. Slug `it_learning` memakai path `/v1/projects/it_learning` dan env `IT_LEARNING_API_URL`. Jangan pakai nama `DATABASE_URL` untuk jalur ini, karena `DATABASE_URL` dipakai tunnel (lihat `docs/tunnel-ssh.md`).

```
LMS_API_URL=https://cloud.finlup.id/v1/projects/lms
LMS_API_TOKEN=pgp_pj_...
```

Contoh klien dan CRUD, tanpa dependensi (Node 20.6+):

- `examples/token-api/db.mjs`: `clientFromEnv('LMS')` dan fungsi `query(sql, params)`.
- `examples/token-api/crud-demo.mjs`: create, read, update, delete ke tabel `items`. Jalankan dengan `node examples/token-api/crud-demo.mjs LMS`.

Tab **Token API** di halaman project juga menampilkan nama host, env, dan contoh `db.ts` yang sudah berisi awalan project.

### Next.js dan Vercel

Untuk sandbox SFA, atur `SFA_SANDBOX_API_URL=https://cloud.finlup.id/v1/projects/sfa_sandbox` dan `SFA_SANDBOX_API_TOKEN` di environment server. Pisahkan dari project produksi `sfa`. Jangan gunakan awalan `NEXT_PUBLIC_`. Panggil API dari Route Handler atau Server Component dengan `cache: "no-store"`. Tambahkan `/query` ke URL dasar tanpa membuang path project.

Secara default setiap baris berupa objek. Untuk [Drizzle pg-proxy](drizzle.md) gunakan `rowMode: "array"` pada method `all` agar nama kolom yang sama tetap menempati posisi terpisah. Dua permintaan tidak berbagi transaksi. Untuk menulis header dan detail SO secara atomik gunakan satu transaksi PostgreSQL lewat koneksi langsung yang mendukungnya.

Project baru dapat memakai `/migrate/stage` dengan token migrasi terpisah. Setelah validasi, dry-run dan backup, portal membuat tabel riwayat bila belum ada dalam transaksi penerapan. Endpoint `/migrate` hanya menerima versi yang terdaftar di manifest server.

## 1. Membuat token

Token dibuat dari halaman project di portal (kartu token API). Lewat API:

```
POST /api/databases/:slug/api-tokens
Authorization: Bearer <token sesi Clerk>
Content-Type: application/json

{ "name": "app-vercel", "scope": "read", "tables": ["products"], "expiresInDays": 90 }
```

| Field | Default | Keterangan |
|---|---|---|
| `name` | wajib | Nama untuk pengenal token. |
| `scope` | `read` | `read`, `read_write`, atau `migrate` (lihat tabel scope). |
| `tables` | semua tabel | Daftar tabel yang boleh diakses. Kosong atau tidak diisi = semua. Berlaku di `/v1` **dan** `/query` (lihat bagian 2). |
| `expiresInDays` | 90 | 1 sampai 365 hari, atau `"lifetime"`. Token `migrate` maksimal 90 hari atau `lifetime`. |

- Respons `201` memuat field `token` **hanya sekali**. Simpan segera. Setelah itu hanya prefix yang terlihat.
- Maksimal **5 token aktif** per project. Cabut token lama dulu bila sudah penuh.
- Cabut token: `DELETE /api/databases/:slug/api-tokens/:id`.

## 2. Scope

| Scope | Boleh | Role database | Endpoint |
|---|---|---|---|
| `read` | Baca data: `SELECT`/`WITH` saja | role baca (visitor) | `/v1/...`, `POST /query` |
| `read_write` | Baca dan tulis sesuai hak role aplikasi | role aplikasi (app) | `POST /query` |
| `migrate` | Menjalankan migrasi | role pemilik tabel | `POST /migrate`, `POST /migrate/stage` |

Aturan penting:

- Token dengan daftar `tables` hanya bisa menyentuh tabel di daftar itu, di `/v1` maupun `/query`. Query yang merujuk tabel lain (di FROM, JOIN, subquery, CTE, atau target INSERT/UPDATE/DELETE) ditolak dengan `403`. Rujukan ke skema selain `public` atau skema project juga ditolak.
- `UPDATE` dan `DELETE` di `/query` wajib memakai `WHERE` yang merujuk kolom, termasuk yang ada di dalam CTE. `WHERE 1=1`, `WHERE true`, atau `WHERE $1` saja ditolak dengan `400`.
- Token `migrate` **tidak bisa membaca data**. Ditolak di `/v1` dan `/query`.
- Token `read` dan `read_write` **tidak bisa** menjalankan `/migrate`.
- Hak akhir tetap ditegakkan oleh privilege database. Pemeriksaan di aplikasi hanya lapisan tambahan.

## 3. Endpoint

Gunakan PORTAL_PUBLIC_ORIGIN=https://cloud.finlup.id dan teruskan Host asli ke Hono. Semua operasi tersedia di /v1/projects/:slug pada portal. Pertahankan subdomain lama untuk klien yang masih memakainya. SSH tetap memakai host tunnel. Token API digunakan di server saja.

| Method | URL | Scope | Fungsi |
|---|---|---|---|
| GET | `https://cloud.finlup.id/v1/projects/:slug/tables` | read atau read_write | Daftar tabel yang boleh dilihat. |
| GET | `https://cloud.finlup.id/v1/projects/:slug/tables/:table/rows` | read atau read_write | Baca baris dengan paginasi dan filter. |
| POST | `https://cloud.finlup.id/v1/projects/:slug/query` | read atau read_write | Satu statement SQL dengan parameter. |
| POST | `https://cloud.finlup.id/v1/projects/:slug/migrate` | migrate | Jalankan migrasi terdaftar di server, berdasarkan `version`. |
| POST | `https://cloud.finlup.id/v1/projects/:slug/migrate/stage` | migrate | Kirim SQL migrasi, divalidasi dan diterapkan. |

Semua request memakai header `Authorization: Bearer pgp_pj_...`.

### Baca tabel

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "https://cloud.finlup.id/v1/projects/it_learning/tables/products/rows?limit=25&offset=0&category=buku"
```

- `limit`: 1 sampai 100 (default 25). `offset`: 0 sampai 10 juta.
- Filter: `kolom=nilai`, maksimal 10 filter. Nama kolom dicek ke katalog.
- Respons: `{ table, pk, limit, offset, hasMore, rows }`. Jika `hasMore` true, naikkan `offset`.

### Query SQL

```bash
curl -X POST https://cloud.finlup.id/v1/projects/it_learning/query \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"sql": "SELECT id, title FROM products WHERE category = $1", "params": ["buku"]}'
```

- Satu statement per request. Parameter memakai `$1`, `$2`, dst. (maksimal 50, string maksimal 10.000 karakter).
- `UPDATE` dan `DELETE` wajib punya `WHERE` yang merujuk kolom. Keterbatasan: kondisi yang merujuk kolom tetapi selalu benar (mis. `WHERE id = id`) masih lolos. Tetap berikan token `read_write` hanya kepada pihak yang dipercaya.
- SQL maksimal 8.000 karakter. Body maksimal 64 KB. Hasil maksimal 1.000 baris.
- Timeout 5 detik.
- Respons sukses: `{ ok: true, rows, rowCount }`. Error: `{ ok: false, error, code? }`.

### Migrasi terdaftar

```bash
curl -X POST https://cloud.finlup.id/v1/projects/it_learning/migrate \
  -H "Authorization: Bearer $TOKEN_MIGRATE" -H "Content-Type: application/json" \
  -d '{"version": "001_schema_v1"}'
```

Klien tidak mengirim SQL. Versi harus terdaftar di server. Respons `status` bernilai `applied` atau `skipped` (sudah pernah dijalankan).

### Migrasi SQL (stage)

```bash
curl -X POST https://cloud.finlup.id/v1/projects/it_learning/migrate/stage \
  -H "Authorization: Bearer $TOKEN_MIGRATE" -H "Content-Type: application/json" \
  -d '{"name": "tambah-kolom-stok", "sql": "ALTER TABLE products ADD COLUMN stok integer;", "down": "ALTER TABLE products DROP COLUMN stok;"}'
```

Urutan di server: validasi AST (parser PostgreSQL), dry-run, backup pengaman, lalu penerapan dalam satu transaksi.

- **Diizinkan:** `CREATE TABLE`, `ALTER TABLE` (add, drop, set, constraint, type), `CREATE INDEX`, `INSERT`, `UPDATE` dan `DELETE` (wajib `WHERE` yang merujuk kolom), `DROP TABLE` dan `DROP INDEX` (dengan peringatan).
- **Ditolak:** `DO`, fungsi, trigger, `GRANT`, `SET`, `COPY`, extension, transaksi eksplisit, `SELECT` tingkat atas, skema selain `public`, tabel TEMP atau UNLOGGED, `CREATE INDEX CONCURRENTLY`.
- Batas 200 statement dan 5 MB per SQL.
- Ditolak (`422`) bila validasi atau dry-run gagal. Tidak ada perubahan.
- Migrasi yang diterapkan bisa dibalik oleh developer di portal, bila ada SQL `down`.

## 4. Kode respons

| Kode | Arti |
|---|---|
| 200 / 201 | Berhasil. |
| 400 | Parameter atau SQL tidak valid. |
| 401 | Token tidak valid, dicabut, atau kedaluwarsa. |
| 403 | Scope tidak mengizinkan, tabel tidak diizinkan, atau project tidak aktif. |
| 404 | Project tidak ditemukan, atau token bukan untuk project itu. |
| 408 | Query melewati timeout. |
| 409 | Pelanggaran unique. |
| 413 | Body terlalu besar. |
| 422 | Hasil terlalu banyak (`/query`), atau migrasi ditolak (`/migrate/stage`). |
| 429 | Lebih dari 120 permintaan per menit per token, atau lebih dari 30 token salah dari satu IP dalam 15 menit. |

Project yang dijeda atau ditangguhkan menolak semua request token (403).

## 5. Praktik aman

- Jangan menaruh token di kode yang masuk repo, di frontend browser, atau di log. Simpan sebagai environment variable (mis. Vercel env, server-side saja).
- Pakai scope terkecil. Aplikasi yang hanya membaca cukup dengan `read` dan daftar `tables`.
- Gunakan `expiresInDays` pendek untuk token yang dipakai sementara, dan cabut token yang tidak dipakai.
- Token `migrate` hanya untuk pipeline migrasi, bukan untuk aplikasi yang berjalan terus.
- Jika token bocor, cabut segera lewat `DELETE` lalu buat token baru.

## 6. Untuk AI agent

Baca spesifikasi di `https://cloud.finlup.id/openapi/token-api.json` dulu, lalu panggil endpoint dengan token yang diberikan pengguna. Jangan meminta atau menyimpan token di tempat yang tidak diminta pengguna. Untuk akses data yang lebih luas (tabel bebas, akun, saldo), gunakan MCP (lihat CLAUDE.md §4.26), bukan token project.
