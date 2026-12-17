# Integrasi finlupDB: pg-api dan library `finlupdb`

Dokumen ini menjelaskan cara aplikasi eksternal (mis. Next.js di Vercel) terhubung ke database project lewat pg-api. Bagian yang **sudah ada** dan yang **belum** ditulis terpisah.

## Jalur terpusat

Setelah rilis API terpusat, gunakan [Token API](api-token.md) dengan URL dasar `https://cloud.finlup.id/v1/projects/<slug>`. Slug tetap memakai garis bawah. Project baru tidak perlu entri DNS, sertifikat atau blok Caddy sendiri. Bagian berikut mencatat integrasi subdomain lama dan status pada saat pemeriksaan awal.

## Gambaran

```
Aplikasi (Vercel)
  └─ library `finlupdb` (repo finlup.db, npm)
       └─ HTTPS  https://<label>.db.finlup.id/query
            └─ pg-api (repo pg-portal, server ini)
                 └─ database project, dibuka sebagai role `<slug>_app` atau `<slug>_visitor`
```

- **pg-api** adalah server di pg-portal. Ia menyimpan registry project dan membuat role database per project.
- **finlupdb** adalah library klien. Ia hanya membungkus HTTP, tanpa koneksi TCP ke database.
- Keduanya tidak saling mengimpor kode. Kontraknya hanya HTTP.

## Nama host

Slug project memakai `_` (mis. `it_learning`), sedangkan label hostname hanya boleh `-`. Pemetaannya:

| Slug project | Label host | URL library |
|---|---|---|
| `it_learning` | `it-learning` | `https://it-learning.db.finlup.id` |
| `uji` | `uji` | `https://uji.db.finlup.id` |

Nama project tidak pernah berisi `-`, jadi pemetaan ini tidak ambigu.

## Status

| Bagian | Status | Keterangan |
|---|---|---|
| Role database `<slug>_app` (baca-tulis) dan `<slug>_visitor` (baca saja) | Ada | Dibuat saat project dibuat, atau lewat `POST /api/databases/:slug/access-roles`. |
| Token API per project (`pgp_pj_...`, hanya hash yang disimpan) | Ada | Buat, daftar, dan cabut lewat `/api/databases/:slug/api-tokens`, dan dari UI project. |
| `POST /query` di subdomain `<label>.db.finlup.id` | Ada, live | Sudah di-merge ke `main` (`bc56c77`). Tanpa token mengembalikan 401. |
| `GET /v1/projects/:slug/tables` dan `/rows` | Ada | Baca saja, lewat path di domain `cloud.finlup.id`. |
| DNS wildcard `*.db.finlup.id` | Ada | Mengarah ke VPS `43.157.247.127`. |
| Blok Caddy untuk pg-api | Ada, live | Subdomain `*.db.finlup.id` sudah melayani `/query`. |
| Gateway di `it-learning-platform` | Tidak dipakai jalur remote | Aplikasi memakai pg-api lewat `DATA_BACKEND=remote`. |
| Library `finlupdb` di npm | **Belum dipublish** | Paket siap publish. Lisensi belum ditentukan. Aplikasi belum memakainya. |

Terakhir diperiksa: `POST https://dvlup.db.finlup.id/query` tanpa token mengembalikan 401, dan
`https://cloud.finlup.id/api/health` mengembalikan 200.

## Kontrak `POST /query`

- **URL:** `https://<label>.db.finlup.id/query`
- **Header:** `Authorization: Bearer pgp_pj_...`, `content-type: application/json`
- **Body:** `{ "sql": "select ...", "params": [ ... ] }`
- **Respons sukses:** `{ "ok": true, "rows": [...], "rowCount": 1 }`
- **Respons gagal:** `{ "ok": false, "error": "pesan", "code": "23505" }`

| Status | Arti |
|---|---|
| 400 | SQL tidak valid, lebih dari satu statement, parameter salah, atau kesalahan dari database (kelas 22, 23, 42) |
| 401 | Token tidak valid atau sudah dicabut / kedaluwarsa |
| 403 | Token untuk project lain, project tidak aktif, atau token `read` mencoba menulis |
| 404 | Host bukan project, atau role akses project belum tersedia |
| 408 | Query melebihi batas waktu (5 detik) |
| 409 | Pelanggaran unik (`23505`) |
| 413 | Body lebih dari 64 KB |
| 422 | Hasil lebih dari 1.000 baris |
| 429 | Lebih dari 120 permintaan per menit per token |
| 500 | Kesalahan server (detail hanya di log) |

### Aturan

- **Scope token menentukan role database:** `read` memakai role `<slug>_visitor` (SELECT saja), `read_write` memakai role `<slug>_app`. Pembatasan utamanya ada di database, bukan hanya di kode.
- **Satu statement per request.** Parameter selalu dikirim terpisah dari SQL.
- **Batas:** SQL maks 8.000 karakter, maks 50 parameter, maks 10.000 karakter per parameter string.
- **Tabel project ada di schema `public`.** Halaman data dan kuota storage pg-portal hanya membaca `public`. Setiap query berjalan dengan `search_path = "<slug>", public`, jadi tabel di `public` bisa dipanggil tanpa nama schema (mis. `select * from app_users`). Jika schema bernama slug ada, schema itu dicari lebih dulu. `ALTER ROLE ... SET search_path` tidak dipakai untuk jalur ini, karena pengaturan itu tidak berlaku pada sesi `SET ROLE`.
- Setiap permintaan yang sudah lolos autentikasi dicatat di audit token (aksi `query_app` atau `query_visitor`, jumlah baris, IP). Isi SQL dan parameter tidak dicatat.

## Konfigurasi server

| Variabel | Fungsi |
|---|---|
| `PG_API_BASE_DOMAIN` | Domain dasar, default `db.finlup.id`. Host yang dilayani: `<label>.<domain>`. |
| `PG_PUBLIC_HOST`, `PG_PUBLIC_PORT`, `PG_SSLMODE` | Dipakai untuk membangun connection string role. Harus menunjuk ke PostgreSQL yang bisa dijangkau pg-portal. |

## Keputusan yang sudah diambil

1. Endpoint query memakai subdomain `<label>.db.finlup.id`, bukan path di `cloud.finlup.id`.
2. Gateway di `it-learning-platform` dipensiunkan, dan pg-api mengambil alih hostname itu.
3. SQL bebas diizinkan, dengan aturan di atas. Pembatasan utama ada di role database.
4. Scope tetap `read` dan `read_write`. Nama `app` dan `visitor` tidak dipakai di API.

## Langkah berikutnya

1. Merge `feat/db-subdomain-query` ke `main` dan push, setelah Anda setujui.
2. Tambahkan cara membuat dan mencabut token di UI project.
3. Deploy ke VPS dan tambahkan blok Caddy untuk `<label>.db.finlup.id`. Ini butuh persetujuan.
4. Pindahkan `it-learning-platform` ke library `finlupdb`, lalu hentikan gateway lama.
5. Tentukan lisensi, lalu publish `finlupdb` ke npm setelah diminta secara eksplisit.

## Checklist: menambah project baru (manual)

Berlaku selama wildcard otomatis belum dipakai. Setiap project butuh blok Caddy sendiri di `quran-insight` (`43.157.247.127`).

1. Buat project di pg-portal. Label host = slug dengan `_` diganti `-` (`it_learning` menjadi `it-learning`). Slug hanya boleh huruf kecil, angka, dan `_`, jadi tidak ada label yang bertabrakan.
2. Buat token API di UI project. Pilih scope `read` atau `read_write` untuk aplikasi. Pilih `migrate` hanya untuk CI atau migrasi, dengan masa berlaku maksimal 90 hari atau lifetime.
3. Backup Caddyfile:
   ```sh
   sudo cp -p /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-<label>-$(date +%Y%m%d-%H%M%S)
   ```
4. Tambahkan blok di bawah blok `dvlup`. Pakai `path /query /migrate` hanya jika project memakai migrasi lewat portal:
   ```caddy
   <label>.db.finlup.id {
   	@query {
   		method POST
   		path /query /migrate
   	}
   	handle @query {
   		reverse_proxy 127.0.0.1:4010
   	}
   	handle {
   		respond 404
   	}
   }
   ```
5. Validasi, lalu reload. Kalau validasi gagal, kembalikan backup dan jangan reload:
   ```sh
   sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
   ```
6. Verifikasi dari luar. Tanpa token harus 401 JSON dari aplikasi, bukan 404 atau error TLS. Sertifikat diterbitkan saat permintaan pertama:
   ```sh
   curl -s -o /dev/null -w "%{http_code}\n" -X POST https://<label>.db.finlup.id/query
   ```
7. Pastikan blok `dvlup` dan `it-learning` masih menjawab seperti biasa.

**Jangan** menambahkan blok wildcard `*.db.finlup.id` atau `on_demand` di Caddy ini. Uji tanggal 2026-12-08 membuat TLS `dvlup.db.finlup.id` gagal selama beberapa menit, dan Caddy harus dikembalikan dari backup.

Opsi wildcard lewat DNS-01 (modul `caddy-dns/cloudflare`, lisensi Apache-2.0) belum diuji. Caddy, modul itu, dan Let's Encrypt gratis. API DNS Cloudflare termasuk paket Free, tapi paket zona `finlup.id` belum saya periksa. Yang masih perlu dikaji: build Caddy kustom dan token API dengan scope Zone DNS Edit.

## Catatan keamanan

- Token asli hanya tampil sekali saat dibuat. Database hanya menyimpan hash SHA-256.
- Jangan menaruh token di kode browser atau di repo. Simpan di env server (mis. Vercel).
- Ada dua lapis pembatasan: kode (satu statement, scope) dan role database (privilege). Keduanya harus aktif.

## Migrasi: `POST /migrate`

Token dengan scope `migrate` dipakai untuk menjalankan migrasi skema dari GitHub Actions (environment
`production`, dengan required reviewer) atau dari mesin developer.

- **URL:** `https://<label>.db.finlup.id/migrate`
- **Header:** `Authorization: Bearer pgp_pj_...`, `content-type: application/json`
- **Body:** `{ "version": "001_schema_v1" }`. Klien hanya menyebut nama versi, tidak pernah mengirim SQL.
- **Respons sukses:** `{ "ok": true, "version": "...", "status": "applied" | "skipped", "checksum": "..." }`

| Status | Arti |
|---|---|
| 401 | Token tidak valid atau sudah tidak berlaku |
| 403 | Token bukan scope `migrate`, atau project tidak aktif |
| 404 | Versi tidak terdaftar untuk project ini |
| 409 | File berbeda dari yang sudah diterapkan (checksum tidak cocok), atau migrasi lain sedang berjalan |
| 429 | Terlalu banyak permintaan |

Aturan:
- Hanya migrasi dengan `runner: "auto"` di `migrations/<folder>/manifest.json` yang bisa dijalankan. Manifest dan file
  disalin dari repo aplikasi saat deploy. Folder project dipetakan di `PROJECT_MIGRATION_DIRS` (`src/project-migrations.ts`).
  Migrasi `002` sengaja `manual`, jadi tidak bisa lewat endpoint ini.
- Dijalankan sebagai role pemilik tabel project (`tableCreatorRole`). Tabel baru yang dibuat mendapat grant
  untuk `<slug>_app` dan `<slug>_visitor` dari `ALTER DEFAULT PRIVILEGES`.
- Token `migrate` ditolak di `/query` dan di `/v1`, sehingga tidak bisa membaca atau menulis data.
- Masa berlaku token migrate maksimal 90 hari, atau lifetime (tanpa batas). Token lifetime tidak kedaluwarsa, jadi cabut di UI bila tidak dipakai lagi.
- Setiap pemakaian dicatat di audit dengan aksi `migrate`.
- Menambah migrasi: tambahkan file dan entrinya di `manifest.json` (repo aplikasi, lalu disalin ke `migrations/<folder>/`).
  Tidak perlu mengubah kode portal.
- Migrasi wajib membungkus dirinya sendiri dengan `BEGIN; ... INSERT INTO app_schema_migrations ...; COMMIT;`. Dengan begitu
  kegagalan di tengah tidak meninggalkan skema setengah jadi, dan migrasi yang gagal tidak tercatat sebagai terpasang.

## Stage SQL langsung (tanpa deploy)

Token `migrate` juga bisa mengirim SQL langsung. Server memvalidasi, dry-run, membuat backup pengaman, lalu menerapkannya.

```bash
jq -n --arg name "012_tambah_kolom" --rawfile sql db/migrations/012_tambah_kolom.sql \
  --rawfile down db/migrations/012_tambah_kolom.down.sql '{name: $name, sql: $sql, down: $down}' > body.json
curl -sS -X POST https://dvlup.db.finlup.id/migrate/stage \
  -H "authorization: Bearer $PG_MIGRATE_TOKEN" -H "content-type: application/json" --data-binary @body.json
```

- Maks 5 MB per SQL. `down` opsional.
- Yang diizinkan hanya statement DDL dan DML tertentu (lihat CLAUDE.md §4.34). DO, fungsi, GRANT, SET, COPY, transaksi, dan skema selain `public` ditolak.
- Respons: `201` dengan `status: "applied"` dan `backupId`, atau `422` dengan `status: "rejected"` dan daftar `errors`.
- Rollback dilakukan developer di portal, hanya untuk migrasi terbaru dan hanya jika ada `down`. Developer melihat semua event di tab **Log** project.

## Menjalankan migrasi dari terminal

`scripts/migrate-project.mjs` membungkus `POST /migrate` untuk developer. Default-nya hanya dry-run.

```bash
# 1. Lihat rencana (tidak ada permintaan ke server)
node scripts/migrate-project.mjs --slug dvlup --dir migrations/dvlup

# 2. Terapkan. Token dari env, bukan argumen
PG_MIGRATE_TOKEN=pgp_pj_... node scripts/migrate-project.mjs --slug dvlup --dir migrations/dvlup --apply

# Berhenti di versi tertentu saja
PG_MIGRATE_TOKEN=pgp_pj_... node scripts/migrate-project.mjs --slug dvlup --dir migrations/dvlup --to 009_assessment_passing_score --apply
```

- Migrasi dikirim berurutan. Berhenti di kegagalan pertama.
- Migrasi yang sudah terpasang dijawab `skipped`, jadi menjalankan ulang aman.
- Checksum yang dikembalikan server dibandingkan dengan file lokal. Beda = berhenti dengan peringatan. Perbandingan ini terjadi
  setelah server menjalankan migrasi (server tidak menyediakan endpoint status), jadi cek sebelum `--apply` dengan dry-run dan
  pastikan file sudah di-deploy.
- Base URL harus `https`, kecuali localhost.

Prasyarat: pemilik tabel `app_users` harus role pemilik project. Periksa sebelum memakai endpoint ini:

```sql
select tableowner from pg_tables where schemaname = 'public' and tablename = 'app_users';
```
