# Akses database lewat SSH tunnel

Panduan ini untuk user portal yang ingin memakai database project dari laptop (psql, `pg`, Drizzle, Prisma). Koneksi melewati SSH tunnel ke user `pgtunnel` di VPS, lalu ke PostgreSQL di `127.0.0.1:5432`. PostgreSQL tidak perlu dibuka ke internet.

Yang dibutuhkan:
- Akun portal yang sudah berstatus `accepted`.
- Pasangan kunci SSH di laptop (ed25519 disarankan).
- Project database yang sudah dibuat di portal (role dan password project).

Bagian 1 untuk user. Bagian 2 untuk admin VPS. Bagian 3 untuk pemecahan masalah.

---

## 1. Untuk user

### 1.1 Buat kunci SSH (sekali per laptop)

```bash
ssh-keygen -t ed25519 -C "laptop-saya" -f ~/.ssh/id_ed25519_pgportal
```

Tekan Enter untuk passphrase kosong, atau isi passphrase (disarankan). Dua file dibuat:
- `~/.ssh/id_ed25519_pgportal`: private key. **Jangan dibagikan.**
- `~/.ssh/id_ed25519_pgportal.pub`: public key. Ini yang didaftarkan ke portal.

Lihat isi public key-nya:

```bash
cat ~/.ssh/id_ed25519_pgportal.pub
```

Hasilnya satu baris, mulai dengan `ssh-ed25519 AAAA...`.

### 1.2 Daftarkan public key ke portal

1. Login ke portal: `https://cloud.finlup.id`.
2. Buka menu **Akun**, lalu tab **SSH**.
3. Isi **Label** (mis. `laptop-kantor`).
4. Tempel isi file `.pub` di kolom public key, lalu klik **Tambah**.

Catatan:
- Satu baris per perangkat. Jangan tempelkan private key (portal menolaknya).
- Maksimal 10 kunci aktif per akun. Cabut kunci lama dari daftar bila sudah tidak dipakai.
- Scope project (opsional): di tab Tunnel SSH setiap project ada kartu **Kunci SSH untuk project ini**. Kunci yang didaftarkan dari sana hanya tampil di daftar project itu, supaya mudah dikelola. Scope ini hanya pengelompokan di portal. Semua kunci aktif tetap membuka tunnel yang sama ke server, dan akses database tetap dibatasi oleh role dan password project.
- Untuk rekan: isi username akun portal mereka (harus sudah terdaftar). Kunci itu tetap milik mereka, dan kamu hanya mencatatnya.
- Akses baru aktif setelah layanan sinkron di VPS memproses perubahan (biasanya beberapa detik). Jika belum bisa login, lihat bagian 3.

### 1.3 Siapkan SSH config (sekali)

Tambahkan ke `~/.ssh/config`:

```sshconfig
Host finlup-db
  HostName db.finlup.id
  User pgtunnel
  IdentityFile ~/.ssh/id_ed25519_pgportal
  IdentitiesOnly yes
  LocalForward 15432 127.0.0.1:5432
  ExitOnForwardFailure yes
  ServerAliveInterval 60
```

Arti setiap baris:
- `User pgtunnel`: user Linux di VPS yang hanya bisa membuka port forward. Tidak bisa login shell.
- `LocalForward 15432 127.0.0.1:5432`: port 15432 di laptop diteruskan ke PostgreSQL di VPS.
- `ExitOnForwardFailure yes`: koneksi SSH berhenti bila port 15432 sudah dipakai, sehingga tidak ada tunnel setengah jalan.

### 1.4 Buka tunnel

```bash
ssh -N finlup-db
```

`-N` berarti tidak membuka shell. Perintah ini tetap berjalan; biarkan terbuka selama bekerja. Hentikan dengan `Ctrl+C`.

Untuk memeriksa tunnel dari terminal lain:

```bash
nc -z 127.0.0.1 15432 && echo "tunnel aktif"
```

Atau pakai skrip `scripts/pgportal-tunnel.sh` di repo ini (tidak perlu `~/.ssh/config`):

```bash
chmod +x scripts/pgportal-tunnel.sh
scripts/pgportal-tunnel.sh up          # foreground, Ctrl+C untuk berhenti
scripts/pgportal-tunnel.sh up -d       # background, PID di ~/.pgportal/tunnel.pid
scripts/pgportal-tunnel.sh status
scripts/pgportal-tunnel.sh down
scripts/pgportal-tunnel.sh up --dry-run   # tampilkan perintah ssh saja
```

Skrip membaca `PGP_SSH_HOST` (default `db.finlup.id`), `PGP_SSH_USER` (`pgtunnel`), `PGP_SSH_KEY` (`~/.ssh/id_ed25519_pgportal`), dan `PGP_LOCAL_PORT` (`15432`). Tunnel hanya meneruskan ke `127.0.0.1:5432` di VPS.

### 1.5 Ambil connection string

1. Buka project di portal, tab **Tunnel SSH** (kartu Connection string).
2. Klik **Tampilkan password** atau **Salin DATABASE_URL**. Ini string dengan `localhost:15432` dan `sslmode=disable`.

String server (`db.finlup.id:5432`) tidak ditampilkan lagi di portal, karena PostgreSQL di VPS hanya mendengarkan localhost. Untuk VPS dan serverless, pakai tab **Token API** (`docs/api-token.md`).

Bentuknya:

```
postgresql://<role>:<password>@localhost:15432/<database>?sslmode=disable
```

Jangan pakai string **server** (`db.finlup.id:5432`) dari laptop kecuali IP kamu sudah diizinkan di bagian Akses jaringan. Itu jalur yang berbeda, dan belum aktif untuk umum.

### 1.6 Coba koneksi

Dengan `ssh -N finlup-db` masih berjalan, di terminal lain:

```bash
psql "postgresql://<role>:<password>@localhost:15432/<database>?sslmode=disable" -c "select current_user, current_database();"
```

Jika berhasil, `current_user` berisi role project. Lalu `\dt` menampilkan tabel. Tutorial lengkap (tes, migrasi, rollback) ada di bagian 1.8.

Simpan string di environment, jangan di repo:

```bash
# .env (sudah ada di .gitignore)
DATABASE_URL=postgresql://<role>:<password>@localhost:15432/<database>?sslmode=disable
```

### 1.7 Pakai dari library

**node-postgres (`pg`)**

```js
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const { rows } = await pool.query('select now()');
console.log(rows);
```

**Drizzle** (`drizzle.config.ts`)

```ts
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  dbCredentials: { url: process.env.DATABASE_URL! },
});
```

Jalankan `npx drizzle-kit push` (atau `generate` lalu `migrate`) selama tunnel aktif.

**Prisma** (`schema.prisma`)

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
```

Jalankan `npx prisma db pull` atau `npx prisma migrate dev` selama tunnel aktif.

Catatan: string localhost memakai `sslmode=disable`, dan itu aman karena lalu lintas sudah terenkripsi oleh SSH.

### 1.8 Tes dan migrasi dengan psql

Prasyarat: `psql` (mac: `brew install libpq`, lalu tambahkan ke PATH sesuai petunjuk brew). Tunnel harus aktif selama perintah berjalan.

Muat `.env` dan jalankan query uji:

```bash
set -a; source .env; set +a
psql "$DATABASE_URL" -c "select current_user, current_database();"
psql "$DATABASE_URL" -c "\dt"
```

`psql` tidak membaca `DATABASE_URL` sendiri, jadi selalu berikan lewat `"$DATABASE_URL"`.

Migrasi sederhana berbasis file. Simpan di `migrations/` dalam repo aplikasimu:

`migrations/001_init.sql`:

```sql
CREATE TABLE IF NOT EXISTS items (
  id         bigserial PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

`migrations/001_init.down.sql` (untuk membatalkan):

```sql
DROP TABLE IF EXISTS items;
```

Terapkan satu file dalam satu transaksi:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f migrations/001_init.sql
```

- `-1` membungkus file dalam `BEGIN ... COMMIT`. Jika ada error, tidak ada yang tersisa.
- `ON_ERROR_STOP=1` menghentikan psql pada error pertama (secara default psql terus jalan).
- Ulangi perintah yang sama: `CREATE TABLE IF NOT EXISTS` aman dijalankan lagi. Untuk perubahan lain, buat file baru `002_...sql` dan jalankan file itu saja.

Verifikasi dan rollback:

```bash
psql "$DATABASE_URL" -c "\d items"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f migrations/001_init.down.sql
```

Catatan:
- Migrasi lewat tunnel memakai role owner project (`role` di string). Untuk project **impor**, role ini mungkin tidak memiliki tabel milik aplikasi lain. Cek dengan `\dt+` (kolom Owner). Jika `ALTER` ditolak, minta developer memeriksa kepemilikan.
- Untuk ORM, jalankan perintahnya selama tunnel aktif: Drizzle (`npx drizzle-kit migrate`) atau Prisma (`npx prisma migrate deploy`), dengan `DATABASE_URL` dari `.env`.
- Untuk VPS atau serverless, jangan pakai tunnel. Pakai Token API dengan scope `migrate` (lihat `docs/api-token.md`).

---

## 2. Untuk admin VPS

Bagian ini memakai akses SSH admin. Jangan menyimpan kunci atau password di repo atau dokumen.

### 2.1 Pasang komponen (sekali)

Dari laptop, di folder repo:

```bash
scp -r deploy <alias-vps>:/tmp/pg-portal-deploy
ssh <alias-vps> 'sudo bash /tmp/pg-portal-deploy/setup-vps.sh'
```

Skrip ini idempotent. Bagian pgtunnel-nya:
- membuat user Linux `pgtunnel` (shell `nologin`, home `/home/pgtunnel`),
- menyalin `pg-portal-tunnel-sync` ke `/usr/local/sbin/`,
- mengaktifkan `pg-portal-tunnel-sync.path`.

Skrip **tidak** mengubah `sshd`. Itu langkah 2.2.

Pastikan `/etc/pg-portal/env` berisi `PG_TUNNEL_KEYS_FILE` (lihat `deploy/env.production.example`). Default-nya sudah benar: `/var/lib/pg-portal/pgtunnel-authorized_keys`.

### 2.2 Batasi sshd untuk pgtunnel

Ikuti `deploy/sshd-pgtunnel.conf`. Ringkasnya:

```bash
sudo install -m 644 deploy/sshd-pgtunnel.conf /etc/ssh/sshd_config.d/60-pgtunnel.conf
sudo sshd -t                                   # WAJIB harus tanpa error
sudo sshd -T -C user=pgtunnel,host=127.0.0.1,addr=127.0.0.1 | grep -E 'allowtcpforwarding|permitopen|permittty|passwordauthentication'
sudo systemctl reload ssh
```

Sebelum reload, pastikan sesi SSH admin lain tetap terbuka sebagai cadangan. Reload tidak memutus sesi yang sudah berjalan, tetapi kesalahan konfigurasi bisa mengunci akses baru.

Verifikasi:
- `permitopen` hanya `127.0.0.1:5432`, `permittty no`.
- User lain (mis. `ubuntu`) tidak berubah: cek dengan `sshd -T -C user=ubuntu,...`.

### 2.3 Verifikasi jalur

```bash
sudo systemctl status pg-portal-tunnel-sync.path --no-pager
ls -l /home/pgtunnel/.ssh/authorized_keys        # owner pgtunnel, mode 600, berisi baris dengan opsi restrict,permitopen
sudo systemctl start pg-portal-tunnel-sync.service  # sinkron manual; log: journalctl -u pg-portal-tunnel-sync.service
```

Dari laptop yang kuncinya sudah terdaftar:

```bash
ssh -N finlup-db &
nc -z 127.0.0.1 15432 && echo OK
```

Nyalakan project uji, lalu coba `psql` seperti bagian 1.6. Hapus project uji setelah selesai.

### 2.4 Yang tidak boleh dilakukan

- Jangan membuka `listen_addresses` PostgreSQL atau port 5432 publik untuk jalur ini. Tunnel cukup lewat loopback.
- Jangan memberi `pgtunnel` shell atau sudo.
- Jangan menaruh private key di VPS.
- Perubahan `sshd` dan firewall perlu persetujuan (lihat CLAUDE.md §8, §11).

---

## 3. Pemecahan masalah

| Gejala | Penyebab umum | Yang dicek |
|---|---|---|
| `Permission denied (publickey)` saat `ssh -N` | Kunci belum terdaftar, akun belum `accepted`, atau file `authorized_keys` belum tersinkron | Tab SSH di portal. Di VPS: isi `/home/pgtunnel/.ssh/authorized_keys`, `journalctl -u pg-portal-tunnel-sync.service`. Status akun di menu Pengguna |
| `administratively prohibited` / `open failed` | Target forward bukan `127.0.0.1:5432` | Pakai `LocalForward 15432 127.0.0.1:5432` tepat seperti 1.3 |
| `bind: Address already in use` (port 15432) | Tunnel lama masih jalan, atau port dipakai aplikasi lain | `lsof -i :15432`, hentikan proses lama |
| `connection refused` di 15432 | `ssh -N` belum jalan atau sudah mati | Jalankan ulang `ssh -N finlup-db` |
| `no pg_hba.conf entry for host "127.0.0.1"` | Izin localhost project dicabut | Portal: project → Akses jaringan. Ketik `localhost` untuk mengembalikan |
| `password authentication failed` | Password role salah atau sudah direset | Reset password di portal, lalu salin ulang string |
| `SSL off` atau `no encryption` | Pakai string server (`sslmode=require`) lewat localhost, atau sebaliknya | Gunakan string **localhost** dengan `sslmode=disable` |
| `Connection timed out` ke `db.finlup.id:22` | Port SSH tidak bisa dijangkau dari jaringanmu | Cek firewall penyedia VPS dan jaringan kantor |

Log akses di sisi database ada di tab **Percobaan koneksi** project (sumbernya log PostgreSQL, lihat CLAUDE.md §4.17).

---

## Status (per 2026-12-05)

- Kode portal (tulis kunci, validasi, UI tab SSH) ada di `src/ssh-keys.ts`, `src/routes/ssh-keys.ts`, `src/client/pages/account.tsx`.
- Skrip sinkron dan unit systemd ada di `deploy/`. Pemasangan lewat `setup-vps.sh` sudah ditambahkan, tetapi **belum dijalankan** di VPS pada branch ini.
- `sshd` drop-in (`deploy/sshd-pgtunnel.conf`) **belum diverifikasi** di VPS.
- Port 22 publik ke VPS dan `db.finlup.id` sebagai host SSH diasumsikan, belum diuji dari jaringan user.
- Belum ada tes otomatis untuk jalur tunnel end-to-end.
