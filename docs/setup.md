# Panduan setup finlupDB

Panduan ini untuk memasang finlupDB di satu VPS dari nol. Contoh memakai Ubuntu 22.04/24.04. Semua nilai dalam `<...>` harus diganti. Jangan menyalin password, kunci, atau token ke repo, dokumen, atau chat.

Dokumen ini tidak memuat peta infrastruktur pemilik. Untuk pemasangan sendiri, gunakan nama host dan IP Anda sendiri.

## 1. Komponen dan ketergantungan

| Komponen | Wajib | Dipakai untuk | Jika tidak ada |
|---|---|---|---|
| Node.js 20.6+ (disarankan 22 LTS) | Ya | Menjalankan server dan membangun frontend | Server tidak bisa jalan |
| PostgreSQL 16 | Ya | Database registry (`pg_portal`) dan database project | Portal tidak bisa membuat project |
| Clerk (akun dan instance) | Ya | Login. Satu-satunya sumber identitas | Tidak ada yang bisa masuk |
| Caddy (atau reverse proxy lain dengan TLS) | Ya (produksi) | HTTPS dan teruskan ke `127.0.0.1:4010` | Portal hanya bisa diakses dari localhost |
| PgBouncer 1.22 | Disarankan | Pooler publik (port 6432) dan hitung traffic | Koneksi publik tidak tersedia; kuota traffic nonaktif |
| Cloudflare R2 (bucket) | Disarankan | Backup off-site, backup sistem | Backup dan jadwal backup dinonaktifkan. Backup sistem menolak (503) |
| Cloudflare D1 | Opsional | Indeks informasi backup | Indeks tidak dibuat; file tetap di R2 |
| Telegram bot | Opsional | Notifikasi alert, backup gagal, dan traffic 80% | Notifikasi dimatikan |
| Midtrans | Opsional | Top-up otomatis (Snap) | Metode otomatis tidak bisa dipilih; manual tetap jalan |
| Domain dan DNS | Ya (produksi) | Login Clerk dan HTTPS | Tanpa domain, Clerk dan sertifikat tidak berfungsi |

Catatan: fitur yang tidak wajib sudah dirancang agar portal tetap jalan bila dimatikan. Tampilannya menjelaskan apa yang tidak tersedia.

## 2. Server

- Ubuntu 22.04 atau 24.04, minimal 2 vCPU dan 2 GB RAM (dengan swap). Monitor RAM menunjukkan angka dari server tempat portal berjalan.
- Disk: sisakan ruang untuk backup lokal (7 hari per project) dan backup sistem (14 run). Ukur sebelum menentukan ukuran.
- Firewall: buka 80, 443, dan port SSH. Port PostgreSQL (5432) dan PgBouncer (6432) hanya dibuka bila memang dipakai dari luar, dan dibatasi dengan IP (lihat fitur izin akses di portal).
- Buat user non-root untuk layanan, misalnya `pgportal`, dengan shell nonaktif.

## 3. Pasang PostgreSQL 16

```bash
sudo apt-get install -y postgresql-16 postgresql-client-16
```

`postgresql-client-16` menyediakan `pg_dump`, `pg_restore`, dan `pg_dumpall`. Versinya harus sama atau lebih baru dari server.

Buat role admin untuk portal. Ganti `GANTI_PASSWORD`, lalu jalankan sebagai superuser:

```bash
sudo -u postgres psql -f deploy/postgres-setup.sql
```

Skrip itu membuat `portal_admin` (CREATEROLE, CREATEDB, bukan superuser), memberi `GRANT CREATE ON SCHEMA public`, dan `pg_signal_backend` untuk memutus koneksi project yang melewati kuota. Fitur impor database yang sudah ada memerlukan `GRANT ... WITH ADMIN OPTION` tambahan. Baris itu tetap dikomentari di skrip. Aktifkan hanya bila memang diperlukan.

Di `postgresql.conf`, biarkan `listen_addresses = 'localhost'` bila portal dan database berada di satu server. Aktifkan SSL (`ssl = on`) dengan sertifikat yang sah bila koneksi publik dibutuhkan.

Pastikan `pg_hba.conf` mengizinkan `portal_admin` dari localhost (lihat `deploy/pg_hba-snippet.conf`).

## 4. Pasang PgBouncer (opsional, disarankan)

Pooler publik memakai PgBouncer 1.22 dengan `auth_type = hba` dan `pool_mode = transaction`. Portal menulis `databases.ini`, `userlist.txt`, dan `hba.conf` ke `PG_POOLER_DIR`. Layanan root `pg-portal-pooler-sync` (lihat `deploy/pg-portal-pooler-sync.*`) menyalin dan memuat ulang PgBouncer.

Untuk traffic dan kuota, buat role statistik di PgBouncer (`PGB_STATS_USER`, `PGB_STATS_PASSWORD`) dengan akses `stats_users`. Tanpa itu, kuota traffic tidak dihitung.

## 5. Clerk

1. Buat aplikasi di dashboard Clerk. Pakai instance **development** untuk uji coba dan **production** untuk produksi.
2. Catat `CLERK_PUBLISHABLE_KEY` dan `CLERK_SECRET_KEY`.
3. Atur `sign_up_mode` ke `restricted`. Pendaftaran publik ditutup; akun dibuat developer atau lewat waitlist.
4. Tambahkan origin portal (mis. `https://<domain-anda>`) di `CLERK_AUTHORIZED_PARTIES`.
5. Google OAuth opsional. Bila diaktifkan, login Google tanpa akun portal masuk daftar tunggu (lihat CLAUDE.md §4.4).

## 6. Konfigurasi (env)

Salin template dan isi nilainya di server, bukan di repo:

```bash
sudo install -d -m 750 -o root -g pgportal /etc/pg-portal
sudo cp deploy/env.production.example /etc/pg-portal/env
sudo chmod 600 /etc/pg-portal/env
```

Variabel wajib: `PG_ADMIN_URL`, `PORTAL_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`. Server tidak mau jalan jika salah satunya kosong. Daftar lengkap ada di `CLAUDE.md` §6. Contoh Midtrans ada di `.env.example`.

Buat `PORTAL_SECRET_KEY` sekali:

```bash
openssl rand -base64 32
```

**Penting:** kunci ini mengenkripsi password project, kode token saldo, dan kunci backup. Jika hilang, semuanya tidak bisa dibuka. Jika diganti, password project yang tersimpan dan semua backup lama tidak bisa dibaca lagi. Simpan salinannya di tempat aman yang terpisah dari server (mis. password manager), dan jangan ganti setelah dipakai.

Variabel yang menentukan perilaku penting:

- `TRUST_PROXY=1` bila di belakang Caddy. IP klien diambil dari `X-Forwarded-For`.
- `PORTAL_PUBLIC_ORIGIN=https://<domain-anda>` wajib di produksi. Dipakai sebagai issuer OAuth MCP.
- `PG_PUBLIC_HOST` dan `PG_PUBLIC_PORT` menentukan connection string yang ditampilkan ke user.
- `PG_DUMP_BIN`, `PG_RESTORE_BIN`, `PG_DUMPALL_BIN` harus versi sama atau lebih baru dari server PostgreSQL.

## 7. Build dan jalankan

Di laptop atau CI:

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm build
```

Di server, salin `dist/`, `package.json`, `pnpm-lock.yaml`, dan `public/` ke `/opt/pg-portal`, lalu:

```bash
cd /opt/pg-portal && pnpm install --prod --frozen-lockfile
sudo cp deploy/pg-portal.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pg-portal
```

`deploy/setup-vps.sh` melakukan langkah ini sekali jalan dan tidak mengubah layanan lain. Deploy berikutnya bisa lewat workflow `deploy` (manual) atau `deploy/deploy.sh`.

## 8. Caddy

Tambahkan blok dari `deploy/Caddyfile.snippet` ke Caddyfile Anda, ganti domain, lalu:

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

CSP di snippet sudah mengizinkan Clerk dan (bila dipakai) domain Midtrans. Jika menambah penyedia lain di halaman portal, perbarui CSP di sini.

## 9. Developer pertama

Buat akun Clerk untuk developer, lalu daftarkan di portal:

```bash
sudo bash -c 'cd /opt/pg-portal && node --env-file=/etc/pg-portal/env scripts/user.js set <username-atau-email> --role developer'
```

Login, lalu ganti password dari halaman Akun.

## 10. Verifikasi setelah pemasangan

- `curl -s https://<domain>/api/health` mengembalikan `{"ok":true}`.
- Login dengan akun developer berhasil. Menu Pengguna, Keuangan, dan Backup sistem tampil.
- Buat satu database uji dari menu Projects. Login dengan connection string-nya berhasil, dan role lain ditolak.
- Tab Rekening & QRIS: tambahkan rekening, unggah QRIS (opsional).
- Backup project manual berhasil (butuh R2). Unduh dan pulihkan ke database uji.
- Backup sistem manual berhasil (butuh R2). Lihat `docs/backup-restore.md` untuk prosedur pemulihan.
- Log: `sudo journalctl -u pg-portal -f` tidak menampilkan error berulang.

## 11. Yang tidak boleh dibagikan

- `/etc/pg-portal/env` dan semua nilainya.
- `PORTAL_SECRET_KEY` dan salinan cadangannya.
- Kunci Clerk secret, Cloudflare API token, R2 secret, Telegram token, Midtrans server key.
- Isi `PG_ADMIN_URL` (berisi password `portal_admin`).
- File backup (dump plaintext diunduh dari portal bersifat sensitif).
- `userlist.txt` PgBouncer (berisi password role project, plaintext sesuai kebutuhan PgBouncer).
