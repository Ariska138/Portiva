# Backup dan pemulihan

Ada dua jenis backup. Keduanya dienkripsi dengan kunci turunan dari `PORTAL_SECRET_KEY`, dan keduanya diunggah ke R2 bila R2 dikonfigurasi.

## 1. Backup per project

- Dibuat dengan `pg_dump --format=custom`, dienkripsi (AES-256-GCM), lalu disimpan lokal di `PG_BACKUP_DIR/<slug>/` dan di R2.
- Jadwal per project: nonaktif atau dua kali sehari (00:00 dan 12:00 WIB). Bisa juga manual.
- Disimpan **7 hari** (lokal dan R2). Backup yang lebih lama dihapus otomatis.
- Pemilik project atau developer bisa mengunduh (dump plaintext) dan memulihkan dari tab Backup project.
- Pemulihan menimpa isi database project. Sebelum menimpa, portal membuat backup pengaman. Jika restore gagal di tengah, database tidak berubah (transaksi tunggal).
- Setelah retensi lokal habis, unduhan dan pemulihan lewat portal tidak tersedia. File di R2 tetap ada, tetapi pemulihannya manual (lihat bagian 4).

## 2. Backup sistem (developer)

Isi satu run:

| File di R2 (`system/<id>/`) | Isi |
|---|---|
| `registry.dump.enc` | Database `pg_portal`: akun, saldo, token, project (metadata dan password terenkripsi), pengaturan |
| `globals.sql.enc` | Role global PostgreSQL (`pg_dumpall --globals-only --no-role-passwords`). Tanpa password: `portal_admin` bukan superuser dan tidak bisa membaca hash password |
| `manifest.json.enc` | Daftar project dan backup project terbaru masing-masing (kunci objek R2) |

- Dijalankan manual dari menu **Backup sistem**, atau otomatis sekali sehari bila tidak ada run dalam 24 jam terakhir.
- Disimpan **14 run** terakhir (lokal dan R2).
- Dump setiap project tidak diulang di backup sistem. Backup project terjadwal tetap menyimpan datanya. Manifest hanya menunjuk ke backup project terakhir yang berhasil.
- Hanya developer yang bisa menjalankan dan melihat riwayatnya. Portal tidak punya tombol unduh atau pulihkan untuk backup sistem, dengan sengaja.

## 3. Kunci dan risiko

- Semua backup memakai kunci dari `PORTAL_SECRET_KEY`. Kunci itu harus disimpan terpisah dari server. Tanpa kunci, backup tidak bisa dibuka.
- Jangan ganti `PORTAL_SECRET_KEY` setelah ada backup. Backup lama tidak bisa dibaca lagi dengan kunci baru.
- File hasil dekripsi (`*.dump`, `*.sql`) berisi data plaintext. Simpan di tempat terkendali dan hapus setelah dipakai.
- Akses R2: buat token dengan izin baca dan tulis hanya untuk bucket ini. Jangan pakai kunci akun Cloudflare.

## 4. Pemulihan sistem penuh (runbook)

> Status: prosedur ini **belum pernah diuji** di lingkungan terpisah. Lakukan uji (lihat langkah 9) sebelum mengandalkannya.

Syarat: server baru dengan PostgreSQL 16 (dan `pg_dumpall`, `pg_restore`), kode portal versi yang sama, dan **kunci `PORTAL_SECRET_KEY` yang sama**.

1. Pasang PostgreSQL dan portal di server baru seperti `docs/setup.md`, tetapi jangan jalankan portal dulu. Pastikan `portal_admin` sudah ada.
2. Unduh file run yang dipilih dari R2 (`system/<id>/*`). Gunakan rclone atau dashboard R2.
3. Dekripsi dengan fungsi portal (membutuhkan env yang sama):

   Jalankan di direktori kerja kosong (mis. `/var/restore`), bukan di `/opt/pg-portal`. File `.enc` harus ada di direktori itu:

   ```bash
   sudo bash -c 'set -a; . /etc/pg-portal/env; set +a; node --input-type=module -e "
     import { decryptBackupFile } from \"file:///opt/pg-portal/dist/server/crypto.js\";
     await decryptBackupFile(\"registry.dump.enc\", \"registry.dump\");
     await decryptBackupFile(\"globals.sql.enc\", \"globals.sql\");
     await decryptBackupFile(\"manifest.json.enc\", \"manifest.json\");
   "'
   ```

   Jika tag GCM tidak cocok, kuncinya salah atau file rusak. Berhenti dan periksa.

4. Pulihkan role global:

   ```bash
   sudo -u postgres psql -v ON_ERROR_STOP=1 -f /var/restore/globals.sql
   ```

   Role-nya dibuat tanpa password. Password role project dikembalikan dari registry (`password_enc`, didekripsi dengan kunci yang sama) lewat `ALTER ROLE ... PASSWORD` setelah langkah 5. Role `portal_admin` dan role aplikasi lain (mis. role Quran) harus diatur password-nya secara manual.

5. Buat database registry kosong dan pulihkan:

   ```bash
   sudo -u postgres createdb -O portal_admin pg_portal
   sudo -u postgres pg_restore --clean --if-exists --no-owner --no-acl --exit-on-error \
     -d pg_portal /var/restore/registry.dump
   ```

6. Pulihkan setiap project dari `manifest.json`. Untuk tiap entri dengan `remoteKey`:
   - Unduh dan dekripsi file itu (langkah 2 dan 3), lalu buat database dengan owner role project bila belum ada.
   - `pg_restore --clean --if-exists --no-owner --no-acl --exit-on-error -d <database> <file>.dump` sebagai role project. Atau gunakan `pg_restore` sebagai superuser lalu `ALTER` owner bila perlu.
   - Entri dengan `backupId: null` tidak punya backup. Data project itu hilang.

7. Jalankan portal (`systemctl start pg-portal`), login sebagai developer, dan periksa: daftar project, saldo, dan login salah satu role project.
8. Catat hasil pemulihan (waktu, run yang dipakai, project yang gagal) di log internal.
9. **Uji berkala:** lakukan pemulihan ke server terpisah minimal sekali sebulan, dan catat hasilnya. Tanpa uji, runbook ini belum terbukti.

## 5. Yang belum ada

- Pemulihan sistem penuh lewat tombol di portal (sengaja tidak ada).
- Pemulihan backup project dari R2 lewat portal ketika file lokal sudah dihapus.
- Restore ke database baru lewat portal.
- Verifikasi otomatis bahwa backup sistem bisa didekripsi (hanya tag GCM yang diperiksa saat dekripsi).
