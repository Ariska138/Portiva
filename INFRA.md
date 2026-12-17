# INFRA — VPS Finlup (43.157.247.127)

Dokumen peta infrastruktur satu VPS. Berisi fakta hasil inventaris read-only pada **2026-11-16**, bukan rencana perubahan. Yang belum diverifikasi ditandai **[belum diverifikasi]**.

Jangan menaruh password, token, atau isi file env di dokumen ini. Lokasi file env saja yang dicantumkan.

## 1. Ringkasan

| Item | Nilai |
|---|---|
| IP publik | `43.157.247.127` (Tencent Cloud, terdeteksi dari path `/usr/local/qcloud`) |
| OS | Ubuntu 24.04.4 LTS |
| Uptime | 35 hari (saat inventaris) |
| CPU | 2 vCPU (`nproc` = 2) |
| RAM | 1,9 GB total, ±550 MB tersedia saat cek ulang (**rawan**) |
| Swap | `/swap.img` 1,9 GB (hampir penuh saat inventaris, **rawan**) + `/swapfile2` 4 GB (ditambahkan 2026-11-17, di `/etc/fstab`). Total ±6 GB |
| GPU | Tidak ada (hanya VGA virtual Cirrus Logic, tanpa NVIDIA) |
| Disk `/` | 40 GB, 47% terpakai |
| SSH | alias `quran-insight` di `~/.ssh/config`, user `ubuntu`, key `~/.ssh/id_ed25519_quran_vps` |
| Firewall (ufw) | **tidak aktif**. Pembatasan akses dilakukan di level aplikasi dan `pg_hba.conf` |

## 2. Domain & DNS

| Domain | Tipe | Tujuan | Proxy | Layanan |
|---|---|---|---|---|
| `quran.finlup.id` | A | 43.157.247.127 | DNS only | Quran Insight (Next.js) |
| `api-v2.quran.finlup.id` | A | 43.157.247.127 | — | `quran-api-v2` |
| `cloud.finlup.id` | A | 43.157.247.127 | DNS only | finlupDB |
| `db.finlup.id` | A | 43.157.247.127 | DNS only | Rencana akses PostgreSQL dari luar (**belum aktif**) |
| `kaukah.online` | — | 43.157.247.127 | — | Situs statis (`/var/www/website-sederhana`) |

Catatan: DNS `api-v2` dan `kaukah.online` belum diverifikasi ulang di dokumen ini. Cek dengan `dig +short <domain>`.

## 3. Layanan (systemd)

| Unit | User | Working dir | Port (localhost) | Env | Fungsi |
|---|---|---|---|---|---|
| `quran-insight.service` | `ubuntu` | `/opt/quran-insight/current` | `127.0.0.1:3000` | `/opt/quran-insight/shared/.env.production` | Quran Insight (Next.js standalone) |
| `quran-api-v2.service` | `quran-api` | `/opt/quran-api-v2` | `127.0.0.1:3100` | `/etc/quran-api-v2/env` | API Quran v2 |
| `pg-portal.service` | `pgportal` | `/opt/pg-portal` | `127.0.0.1:4010` | `/etc/pg-portal/env` | Portal PostgreSQL + monitor |
| `caddy.service` | `caddy` | `/etc/caddy` | 80, 443 (publik), 2019 (admin) | `/etc/caddy/Caddyfile` | Reverse proxy & HTTPS |
| `postgresql@16-main.service` | `postgres` | `/etc/postgresql/16/main` | `127.0.0.1:5432` | — | Database |
| `garage.service` | `garage` | `/var/lib/garage` | `127.0.0.1:3900` (S3), `3901` (RPC), `3903` (admin) | `/etc/garage/garage.toml` (root:garage 640) | Penyimpanan file pg-portal (Garage v2.6.0, satu node, `MemoryMax=384M`). Dipasang 2026-12-17 dengan `deploy/garage-setup.sh`. Hanya localhost; akses publik lewat portal (CLAUDE.md §4.36) |

Service tambahan yang berjalan (tidak terkait project):

| Unit / proses | User | Catatan |
|---|---|---|
| `hermes` (`python -m hermes_cli.main gateway run`) | `ubuntu` | Tidak terkait project. Memakai ±294 MB, berjalan sejak 35 hari. Lokasi `/home/ubuntu/.hermes`. **Perlu keputusan** (pindah/batasi). |
| Chrome (agent browser), Xvnc, websockify | `ubuntu` | Port `5901`, `6080`, `9222` hanya localhost. **Kebutuhan belum jelas.** Memakai ±150 MB. |
| `tat_agent.service` | root | Agen cloud (`/usr/local/qcloud/tat_agent`). Tidak perlu diubah. |
| cron `stargate` (`*/5`) | root | Agen cloud (`/usr/local/qcloud/stargate`). Tidak perlu diubah. |
| `YDService`, `yunjing`, `sgagenttask` | root | Agen keamanan/cloud (`/usr/local/qcloud`). Tidak perlu diubah. |

Timer bawaan Ubuntu (apt, logrotate, fstrim, sysstat, fwupd, dpkg-db-backup, dll.) berjalan seperti biasa.

## 4. Struktur direktori

```
/opt/
├── quran-insight/        3,1 GB  — releases/, current -> releases/<sha>, shared/.env.production
├── quran-api-v2/         104 MB  — dist/, data/, node_modules/
├── quran-backup/         183 MB  — backup-pg.sh, venv/ (AWS CLI untuk R2)
├── pg-portal/            8 MB    — kode portal (owner pgportal)
├── browser-vnc/          3 MB    — [belum diverifikasi] tooling browser/VNC
├── google/               442 MB  — [belum diverifikasi] kemungkinan agen Google
└── containerd/           14 MB   — [belum diverifikasi] tidak ada Docker di host

/etc/
├── caddy/
│   ├── Caddyfile         — semua situs (lihat §2)
│   ├── Caddyfile.bak*    — backup lama (lihat §8)
│   └── sites/            — kosong (belum dipakai)
├── pg-portal/env         — root 600
├── quran-api-v2/env      — root (berisi DATABASE_URL)
├── quran-backup/r2.env   — root (kredensial R2)
├── garage/               — (root:garage 750) — garage.toml 640 berisi rpc_secret dan admin_token
└── postgresql/16/main/   — pg_hba.conf, postgresql.conf

/var/
├── backups/quran-finlup/ — dump lokal quran_finlup (lihat §6)
└── www/website-sederhana/ — [belum diverifikasi] sumber kaukah.online

/home/ubuntu/            — campuran (lihat §7)
```

## 5. Database PostgreSQL

- Versi: PostgreSQL 16.15 (Ubuntu).
- Listen: `localhost` saja (`listen_addresses = localhost`). `ssl = on` dengan sertifikat `snakeoil`.
- `hba_file`: `/etc/postgresql/16/main/pg_hba.conf`. Aturan aktif: `local peer`, `127.0.0.1 scram-sha-256`, `::1 scram-sha-256`.

| Database | Ukuran | Pemilik / pengguna | Catatan |
|---|---|---|---|
| `quran_finlup` | ±8 MB | aplikasi Quran (`quran-api-v2`, Quran Insight) | Data produksi Quran |
| `pg_portal` | ±8 MB | `portal_admin` | Registry finlupDB (tabel `portal_projects`, `portal_users`) |
| `postgres` | ±8 MB | default | — |

Role penting:
- `portal_admin` — `LOGIN`, `CREATEROLE`, `CREATEDB`, **bukan** superuser. `GRANT CREATE ON SCHEMA public` di `postgres`.
- Role aplikasi Quran — [belum diverifikasi nama pastinya; cek `\du` dan `\l`].

## 6. Backup

| Item | Status |
|---|---|
| Skrip | `/opt/quran-backup/backup-pg.sh` (dump `quran_finlup` dengan `pg_dump --format=custom`, verifikasi `pg_restore --list`, checksum sha256, upload ke Cloudflare R2, retensi lokal 14 hari, notifikasi Telegram saat gagal) |
| Output lokal | `/var/backups/quran-finlup/` (mode 700). Dump terakhir: **2026-11-15** |
| Jadwal | `quran-backup-pg.timer` harian 03.30 (waktu server, `Asia/Shanghai`), dipasang 2026-11-18. Dump lokal sudah berjalan. **Upload R2 belum aktif**: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, dan `R2_BUCKET` di `/etc/quran-backup/r2.env` masih kosong, jadi setiap run berakhir gagal di tahap upload. |
| Notifikasi gagal | **Belum aktif**: `TELEGRAM_CHAT_ID` di `/etc/quran-api-v2/env` kosong (token sudah ada). Kegagalan hanya tercatat di `journalctl -u quran-backup-pg`. |
| Kredensial | `/etc/quran-backup/r2.env` (root), `/etc/quran-api-v2/env` (root) |

**Risiko:** backup data produksi tidak otomatis. Lihat §10 untuk langkah.

## 7. File di luar layanan (home ubuntu)

Berada di `/home/ubuntu` pada user yang juga menjalankan Quran Insight. Tidak terkait layanan produksi:

- `shopee/` (180 KB), `mywebsite/` (56 KB), `manaqib-reader/` (9,3 MB)
- `index.html`, `setup-caddy.sh`
- `SOP-Admin-Chat-Karyawan-Kaukah.md`, `SOP-Chat-Pembeli-Shopee.md`
- `Desktop/`, `Documents/`, `Downloads/`, `Music/`, `Pictures/`, `Public/`, `Templates/`, `Videos/`

Usulan: pindahkan ke tempat yang jelas, atau ke host lain, setelah dipastikan tidak dipakai layanan apa pun.

## 8. Caddy

- Situs di `/etc/caddy/Caddyfile` (urutan dari file): `https://43.157.247.127`, `http://43.157.247.127`, `kaukah.online`, `quran.finlup.id`, `api-v2.quran.finlup.id`, `cloud.finlup.id`.
- `/etc/caddy/sites/` ada tapi kosong. Tidak ada `import` di `Caddyfile`.
- Backup lama di `/etc/caddy/`: `Caddyfile.backup`, `Caddyfile.backup.20261011214817`, `Caddyfile.bak-20261011-221459`, `Caddyfile.bak-apiv2-20261115-123511`, `Caddyfile.bak-quran-20261102-194158`, `Caddyfile.bak.1794807290`, `Caddyfile.bak.1794807290.sites`. Dua file terakhir dibuat oleh `setup-vps.sh` saat deploy PG Portal.
- `website-sederhana.managed` di `/etc/caddy/` — [belum diverifikasi].

Cara menambah situs baru tanpa menyentuh yang lain: tambahkan blok di `Caddyfile`, lalu `caddy validate --config /etc/caddy/Caddyfile` dan `systemctl reload caddy`. Reload tidak memutus koneksi yang berjalan.

## 9. Monitor & kesehatan

| Cek | Cara |
|---|---|
| Quran lokal | `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/` (harus 200) |
| Quran publik | `curl -s -o /dev/null -w '%{http_code}' https://quran.finlup.id/` (harus 200) |
| finlupDB | `https://cloud.finlup.id/api/health` (harus `{"ok":true}`) |
| Semua sekaligus | `ssh quran-insight 'bash -s' < pg-portal/deploy/check-quran.sh` |
| Monitor (dashboard) | `https://cloud.finlup.id` (CPU, RAM, disk, load, PG, endpoint HTTP) |

## 10. Keputusan terbuka

| # | Topik | Risiko jika ditunda | Usulan |
|---|---|---|---|
| 1 | Backup `quran_finlup` tidak terjadwal | Kehilangan data | Pasang timer harian + notifikasi |
| 2 | Memori ±476 MB tersedia | OOM saat deploy atau lonjakan | Pindahkan `hermes` dan browser, atau beri `MemoryMax=` |
| 3 | Chrome/VNC di host produksi | Permukaan serangan, memori | Pastikan perlu atau matikan |
| 4 | `db.finlup.id` dari luar | — | Perlu IP yang diizinkan + restart PostgreSQL (disetujui dulu) |
| 5 | Garage (penyimpanan file) berbagi RAM dan disk dengan Quran | OOM atau disk penuh | Batas memori `MemoryMax=384M`, `block_ram_buffer_max=64MiB`, kapasitas layout 10G. Kuota per project belum punya batas total server: pantau disk (`/var/lib/garage`) sebelum membuka ke pengguna |
| 6 | Storage aktif di portal, belum ada project yang mengaktifkannya | — | Deploy 2026-12-17. Cadangan lama: `/opt/pg-portal.prev-20261217` (dan `/etc/pg-portal/env` salinannya, root 600). Hapus setelah beberapa hari stabil |
| 7 | Hapus R2 gagal `403` tiap menit (`[backup] hapus R2 gagal`) | Retensi backup R2 tidak jalan, biaya dan log berisik | Sudah ada sebelum deploy (561 kali pagi ini). Periksa izin token R2 (perlu Object Delete) |
| 5 | Impor `quran_finlup` ke finlupDB | Hak `portal_admin` atas role Quran | Perlu `GRANT ... WITH ADMIN OPTION` (disetujui dulu) |
| 6 | Caddy: backup lama dan `sites/` kosong | Berantakan | Pindah backup ke `/etc/caddy/backups/`, pakai `sites/` |
| 7 | File pribadi di `/home/ubuntu` | Campur dengan layanan | Pindahkan atau hapus |
| 8 | Akun produksi `ariska138` masih password awal | Keamanan akun | Minta pengguna ganti dari portal |

## 11. Prosedur umum

- **Deploy finlupDB:** `./pg-portal/deploy/deploy.sh quran-insight` (dari laptop). Lihat `pg-portal/deploy/README.md`.
- **Deploy Quran Insight:** via GitHub Actions workflow `deploy-vps.yml` di repo `quran-next` (`activate.sh`, symlink `current`, rollback otomatis bila health check gagal).
- **Restart PostgreSQL:** hanya dengan persetujuan. Akan memutus `quran-insight` dan `quran-api-v2` sebentar.
- **Log:** `journalctl -u <unit> -f`. Caddy: `journalctl -u caddy -f`.
- **Cek kesehatan:** lihat §9.

## 12. Perubahan dokumen ini

- 2026-11-16: inventaris awal (read-only). Dibuat oleh Claude dari hasil pemeriksaan langsung di VPS.
- 2026-11-18: notifikasi Telegram pg_portal aktif (bot khusus portal, chat pribadi admin). Token dan chat ID di `/etc/pg-portal/env` (backup `env.bak-telegram-20261118`). Mengirim alert monitor baru/naik level/pulih dan kegagalan backup terjadwal project portal. Uji kirim berhasil. Deploy via `deploy.sh`, `check-quran.sh` lulus.
- 2026-11-18: backup `quran_finlup`: unit `quran-backup-pg.service` dan `quran-backup-pg.timer` (harian 03.30) dipasang. Dump lokal berhasil. Upload R2 dan notifikasi Telegram belum aktif (kredensial kosong, lihat §6). Tidak ada perubahan pada layanan Quran.
- 2026-11-18: monitor portal: alert swap (warning ≥ 50%, critical ≥ 80%) di kode, dan target HTTP ditambah `quran.finlup.id/` serta `api-v2.quran.finlup.id/` di `/etc/pg-portal/env` (backup `env.bak-20261118`). Deploy via `deploy.sh`, `check-quran.sh` lulus sebelum dan sesudah. `hermes` dan browser Shopee tetap berjalan (keputusan: dipantau, tidak dipindah).
- 2026-11-17: tambah `/swapfile2` 4 GB (`fallocate`, `mkswap`, `swapon`, entri di `/etc/fstab`). `check-quran.sh` lulus sebelum dan sesudah. Disk `/` naik dari 48% ke 59%.
