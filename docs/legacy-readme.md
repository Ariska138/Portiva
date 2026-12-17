# FinlupDB

Portal internal untuk:

1. **Generate database PostgreSQL** dengan connection string siap pakai (gaya Neon): satu database + satu role login per project.
2. **Monitor kondisi VPS**: CPU, RAM, disk, load, uptime, status PostgreSQL, dan cek endpoint HTTP, dengan grafik riwayat 1 jam dan peringatan.

Stack: Node.js 22+, Hono 4 (`@hono/node-server`), `pg`.

**Registry** (daftar project, akun login) disimpan di database terpisah `pg_portal` (bisa diubah lewat `PG_META_DB`). Database aplikasi tidak pernah dipakai untuk tabel portal. Frontend statis (HTML + JS vanilla), tanpa build step.

## Setup

### 1. Siapkan role admin di PostgreSQL

Portal butuh satu role admin. Role ini membuat role dan database baru untuk setiap project.

```sql
CREATE ROLE portal_admin LOGIN PASSWORD 'ganti-password-kuat' CREATEROLE CREATEDB;
-- PG15+: schema public tidak lagi bisa diisi role non-owner.
-- Portal membuat tabel registry `portal_projects` di database admin.
GRANT CREATE ON SCHEMA public TO portal_admin;
```

Alternatifnya, pakai superuser. Itu lebih mudah, tapi kurang aman.

Catatan: ukuran database (`sizeBytes`) hanya tampil jika admin punya `CONNECT` ke database tersebut. Dengan role non-superuser, kolom ukuran akan kosong (`–`). Superuser tidak punya batasan ini.

### 2. Konfigurasi

```bash
cp .env.example .env
printf '%s' 'password-kuat' | node --env-file=.env scripts/user.js set <username>
```

Isi `.env`. Variabel penting:

| Variabel | Fungsi |
|---|---|
| `TRUST_PROXY` | `1` jika di belakang reverse proxy (IP klien dari `X-Forwarded-For`) |
| `PG_ADMIN_URL` | Koneksi admin PostgreSQL |
| `PG_PUBLIC_HOST`, `PG_PUBLIC_PORT`, `PG_SSLMODE` | Host yang ditampilkan di connection string |
| `HOST`, `PORT` | Alamat bind portal (default `127.0.0.1:4010`) |
| `MONITOR_DISK_PATH` | Mount point yang dipantau (default `/`) |
| `MONITOR_HTTP_TARGETS` | URL dipisah koma yang dicek berkala |
| `MONITOR_INTERVAL_MS` | Interval sampling riwayat (default 30 detik) |

### 3. Jalankan

```bash
pnpm install
pnpm build && pnpm start   # produksi (dari dist/)
pnpm dev          # auto-reload
```

Buka `http://127.0.0.1:4010`, lalu masuk dengan username dan password akun.

### Kelola akun

```bash
# buat atau ganti password akun (password lewat stdin, tidak masuk riwayat shell)
printf '%s' 'password-baru' | node --env-file=.env scripts/user.js set <username>
```

Username: 3-32 karakter (`a-z`, `0-9`, `.`, `_`). Password minimal 8 karakter. Password disimpan dalam bentuk hash scrypt di tabel `portal_users`.

## Catatan PgBouncer dan password SCRAM

File `userlist.txt` PgBouncer menyimpan password asli project, bukan hash. Dengan `auth_type = hba`, PgBouncer memakai password itu untuk login ke PostgreSQL. Percobaan dengan verifier SCRAM saja gagal di sisi server (`server login failed`). Namun percobaan itu juga terganggu oleh masalah di bawah, jadi belum pasti penyebab utamanya. Untuk menghapus password asli dari disk, perlu `auth_type = scram-sha-256` (SCRAM passthrough) dan pengujian ulang login lewat pooler.

Masalah yang ditemukan: `systemctl reload pgbouncer` (SIGHUP) tidak selalu memuat ulang data auth (`userlist.txt`). Setelah password berubah, login lewat pooler bisa tetap gagal sampai PgBouncer di-restart. Restart memutus koneksi pooler yang aktif.

## Role dan kepemilikan

- **developer**: akses penuh ke semua project, monitor VPS, log aktivitas, impor database yang sudah ada, dan daftar tunggu. Akun `dev@finlup.id` memakai role ini.
- **user**: hanya melihat dan mengelola project miliknya sendiri. Jumlah project tidak dibatasi, tetapi total storage data (tabel dan index di schema `public`) dibatasi 256 MB untuk semua project. Kuota ini bisa diubah per akun di tabel `portal_users` (`quota_bytes`).

Akun dibuat dengan `scripts/user.js set <email> [--role developer|user]`. Login memakai email.

**Tabel project disimpan di schema `public`.** Halaman data dan kuota storage hanya membaca `public`.
Query endpoint (`https://cloud.finlup.id/v1/projects/<slug>/query`) memakai `search_path = "<slug>", public`, jadi tabel di
`public` bisa dipanggil tanpa nama schema. Role akses bernama `<slug>_app` dan `<slug>_visitor`. Jika database
lama memakai schema lain, pindahkan tabelnya ke `public` (`ALTER TABLE ... SET SCHEMA public`), bukan mengubah
`search_path` per role. Contoh untuk project `dvlup`: tabel `it_learning.app_users` dipindah ke `public`.

Saat total storage user melewati kuota, portal:
1. mencabut login role setiap project user (`NOLOGIN`) dan memutus koneksi aktifnya,
2. menolak penulisan lewat portal (hanya SELECT dan penghapusan data yang diizinkan),
3. menolak pembuatan project baru.

Pemeriksaan berjalan tiap 5 menit, jadi ada kelebihan beberapa menit. Saat storage kembali di bawah kuota, akses dibuka otomatis.

Pemeriksaan SQL di portal adalah pembatasan tambahan. Pembatasan utamanya ada di login role, yang tidak bisa diubah oleh pemilik project.

## Penggunaan

- **Buat database**: isi nama (`a-z`, `0-9`, `_`, 3-31 karakter, diawali huruf). Portal membuat:
  - role `<nama>_user` dengan password acak (48 karakter),
  - database `<nama>` dengan owner role tersebut,
  - `CONNECT` untuk `PUBLIC` dicabut, jadi hanya role project yang bisa masuk,
  - schema `public` dimiliki role project.

  Connection string hanya bisa ditampilkan ulang oleh pengguna portal yang sudah login. Password project disimpan terenkripsi (AES-256-GCM) dengan kunci `PORTAL_SECRET_KEY`. Jika kunci itu hilang, password tidak bisa dibuka lagi.
- **Daftarkan database yang sudah ada** (mis. database aplikasi di VPS): isi nama project dan nama database di server. Aturan:
  - Database **tidak dibuat ulang** dan datanya **tidak diubah**.
  - Portal membuat role login baru `<nama>_user` dan menjadikannya anggota role owner database itu. Password role aplikasi **tidak diubah**, jadi aplikasi tetap jalan.
  - Reset password hanya mengganti password role `<nama>_user`.
  - Hapus entri hanya mencabut role `<nama>_user` dan mengeluarkan entri dari registry. Database dan sesi aplikasi tidak disentuh.
  - Syarat: admin portal harus punya ADMIN OPTION pada role owner. Jalankan sekali sebagai superuser:
    `GRANT <owner_role> TO portal_admin WITH ADMIN OPTION;`
    Tanpa itu, impor ditolak dengan pesan yang sama.
- **Reset password**: membuat password baru. Connection string lama langsung tidak berlaku.
- **Hapus**: memutus koneksi aktif, lalu menghapus database dan role. Harus mengetik nama project sebagai konfirmasi.

## API

Endpoint publik: `/api/health`, `/api/login/challenge`, `/api/login`. Endpoint lain memerlukan header `Authorization: Bearer <token>` dari `/api/login` (sesi 12 jam).

| Method | Path | Keterangan |
|---|---|---|
| GET | `/api/login/challenge` | Tantangan proof-of-work untuk login |
| POST | `/api/login` | Body `{username, password, challengeId, nonce}`. Mengembalikan `{token, expiresAt, username}` |
| POST | `/api/logout` | Mencabut sesi |
| GET | `/api/me` | Username sesi aktif |

| Method | Path | Keterangan |
|---|---|---|
| GET | `/api/health` | Health check publik (`{ok: true}`) |
| GET | `/api/monitor` | Snapshot kondisi VPS saat ini + alerts |
| GET | `/api/monitor/history` | Riwayat sampel (maks 120 titik) |
| GET | `/api/databases` | Daftar project |
| POST | `/api/databases` | Body `{name, note?}`. Membuat database, mengembalikan connection string |
| POST | `/api/databases/:slug/reset-password` | Reset password, mengembalikan connection string baru |
| DELETE | `/api/databases/:slug` | Body `{confirm: "<slug>"}`. Menghapus database dan role |

Contoh:

```bash
Karena API memakai proof-of-work di login, pemanggilan dari skrip harus mengikuti alur challenge-login lalu memakai token sesi.

## Keamanan

- **Batas percobaan login** berlaku per IP dan per akun (5 kegagalan dalam 15 menit memblokir selama 15 menit).
- **Sesi** kedaluwarsa setelah 12 jam, atau setelah 2 jam tanpa aktivitas.
- **Izin IP** minimal `/24` untuk IPv4 dan `/48` untuk IPv6. Rentang lebih lebar ditolak. Gunakan IP tunggal untuk selebihnya.
- **Izin berbasis domain** tidak diperbarui otomatis. Jika IP domain berubah, portal hanya mencatat peringatan di log project. Admin harus meninjau dan menambahkan ulang izinnya.
- **Content-Security-Policy** dikirim oleh Caddy (lihat `deploy/Caddyfile.snippet`).

- **Jangan expose langsung ke internet.** Default bind ke `127.0.0.1`. Taruh di belakang reverse proxy dengan TLS (Caddy/Nginx), atau akses lewat SSH tunnel.
- `PG_ADMIN_URL` hanya ada di server. Jangan dikirim ke browser.
- **Perlindungan bot** (tanpa layanan pihak ketiga):
  - *Honeypot*: field tersembunyi `website`. Bot yang mengisinya ditolak.
  - *Proof-of-work*: setiap login harus menyelesaikan tantangan SHA-256 (4 hex nol) di browser. Tantangan hanya sekali pakai dan kedaluwarsa dalam 2 menit.
  - *Rate limit per IP*: 5 kegagalan dalam 15 menit memblokir IP selama 15 menit (honeypot, tantangan gagal, dan password salah dihitung).
  - Pesan error selalu generik, jadi username tidak bisa ditebak dari respons.
- Proof-of-work memakai `crypto.subtle`, yang hanya tersedia di HTTPS atau `localhost`. Akses lewat IP LAN tanpa HTTPS tidak bisa login.
- Sesi disimpan di memori. Restart server membuat semua orang harus login ulang.
- Frontend menyimpan token sesi di `sessionStorage` (hilang saat tab ditutup).
- Input nama divalidasi ketat (regex + daftar reserved) dan tetap di-quote sebagai identifier SQL.
- Rate limit hanya per IP dan di memori. Untuk serangan terdistribusi, tambahkan rate limit di reverse proxy.
- Sebaiknya PostgreSQL memakai `scram-sha-256` dan `sslmode=require` di `pg_hba.conf`.

## Struktur

```
src/
  config.js   env + validasi
  db.js       admin pool, create/list/reset/delete database & role, registry
  monitor.js  metrik OS (CPU, RAM, disk, load), status PG, cek HTTP, alerts, riwayat
  server.js   entry point: startup dan serve()
  app.js      aplikasi Hono: static, route, middleware
  http.js     auth Clerk untuk /api, helper bersama
  routes/     route API per domain
public/
  index.html, style.css   shell aplikasi
  js/         ES module (tanpa build): main.js, core/, views/
```

## Batasan saat ini

- Riwayat monitor disimpan di memori, hilang saat proses restart.
- Pemantauan CPU/RAM/disk berasal dari OS tempat portal berjalan. Untuk memantau beberapa VPS, jalankan satu instance per VPS.
- Tidak ada pengelolaan kuota, expiry, atau backup per database.
