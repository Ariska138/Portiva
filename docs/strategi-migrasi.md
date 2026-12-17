# Strategi Migrasi: Hono + Vite + React + Tailwind + TypeScript

> **Status:** Rencana disetujui. Belum ada perubahan kode.
> **Tanggal analisa:** 2026-12-01
> **Tanggal keputusan:** 2026-12-01
> **Ruang lingkup:** seluruh aplikasi (backend + frontend + build/deploy).
> **Sifat:** dokumen keputusan & rencana kerja. Perbarui saat fase berjalan.
>
> **Keputusan final:** migrasi penuh · TanStack Query · build di GitHub Actions · landing statis · React Router · pnpm · Tailwind v4.

## 1. Ringkasan

Project ini **sudah memakai Hono 4** di backend (`src/app.js`, `src/routes/*.js`, `@hono/node-server`). Jadi bagian "Hono" bukan pekerjaan migrasi baru. Migrasi riil terdiri dari:

1. **TypeScript** untuk seluruh kode (backend, frontend, shared types).
2. **Vite** sebagai tooling build/dev frontend (sekarang tanpa build step).
3. **React** menggantikan frontend vanilla ES module (`public/js`).
4. **Tailwind** menggantikan CSS custom (`public/style.css`, `public/views.css`).
5. **Build & deploy** baru: build di GitHub Actions, VPS hanya menjalankan artefak `dist/server` (sebelumnya VPS menjalankan `src/server.js` langsung).

Kontrak API, logika bisnis, autentikasi, dan operasi PostgreSQL **tidak berubah**. Migrasi bersifat presentasi + tooling + typing, bukan penulisan ulang domain.

## 2. Kondisi saat ini (baseline terukur)

| Area | Fakta | Lokasi |
|---|---|---|
| Backend | Hono 4 + `@hono/node-server`, 9 modul route | `src/app.js`, `src/routes/*.js` |
| Ukuran backend | ±2.980 baris `src/*.js` + ±454 baris `src/routes/*.js` | — |
| Route API | 54 route, dikunci oleh tes baseline | `test/routes.test.js` |
| Frontend | Vanilla ES module, 16 view, 8 core, ±1.777 baris | `public/js/**` |
| Styling | CSS custom dark theme, 215 baris | `public/style.css`, `public/views.css` |
| Shell | `index.html` 34 baris (topbar, nav, dialog, toast) | `public/index.html` |
| Landing | HTML mandiri, 495 baris, CSS inline, tema terang | `public/landing.html` |
| Auth | Clerk CDN (`clerk-js@6` + `@clerk/ui`) + verifikasi `@clerk/backend` | `public/js/core/session.js`, `src/clerk.js` |
| Realtime | SSE via `fetch` + header Bearer | `public/js/core/realtime.js`, `src/routes/editor.js` |
| Tes | `node:test`, 795 baris, termasuk baseline route | `test/**` |
| Dependency runtime | `hono`, `@hono/node-server`, `pg`, `@clerk/backend` | `package.json` |
| Build | Tidak ada build step | — |
| Deploy | systemd `node src/server.js`, `npm ci --omit=dev`, rsync (akan diganti pnpm + GitHub Actions) | `deploy/pg-portal.service`, `deploy/deploy.sh` |
| CSP | `script-src 'self'; connect-src 'self'` | `deploy/Caddyfile.snippet` |

## 3. Prinsip & guardrail (tidak boleh dilanggar)

1. **Kontrak API tetap.** Path, method, body, status code, dan pesan error tidak berubah. Baseline 54 route di `test/routes.test.js` wajib lulus.
2. **Logika domain tetap.** `db.js`, `saldo.js`, `quota.js`, `backup.js`, `editor.js`, `access.js`, `pooler.js`, `traffic.js`, dll. hanya dipindah ke `.ts` + diberi tipe, bukan diubah perilakunya.
3. **Auth tetap.** Token Clerk di header `Authorization: Bearer`, `requireAuth`, `requireDeveloper`, `loadProject` dengan semantik 404 untuk project user lain.
4. **Data registry tetap** di database `pg_portal` (`PG_META_DB`). Jangan pindahkan tabel portal ke database aplikasi.
5. **Landing publik tetap** di `/` (`public/landing.html`, tanpa login, tema terang).
6. **Keamanan tetap.** Tidak ada `dangerouslySetInnerHTML` untuk data server. React dipakai justru untuk escaping otomatis.
7. **Aturan VPS tetap.** Jangan restart PostgreSQL, jangan sentuh `quran-insight`, jangan aktifkan ufw, Caddy hanya blok `cloud.finlup.id`.
8. **Env tetap.** Nama variabel di `config.js`/`.env.example` tidak berubah. Hanya validasi/tipe yang ditambah.
9. **Scope.** Migrasi ini menyentuh seluruh stack, jadi perubahan lintas folder sah, tetapi `deploy/` dan perilaku API tetap dikonfirmasi sebelum diubah.

## 4. Gap analysis

| Target | Status | Aksi utama |
|---|---|---|
| Hono | Ada | Pindah ke `.ts`, tipe context, tipe DTO |
| Vite | Tidak ada | Scaffold client, proxy dev `/api` |
| React | Tidak ada | Rewrite 16 view menjadi route + komponen |
| Tailwind | Tidak ada | Map CSS variable ke theme token |
| TypeScript | Tidak ada | `tsc` server + client, tipe bersama di `src/shared` |
| Build & deploy | Tanpa build | `vite build` + `tsc`, ubah systemd/deploy |
| Tes | JS | Konversi ke TS, tambah tes client (opsional) |

## 5. Arsitektur target

```
src/
  server/                 # backend sekarang, semua .js -> .ts
    index.ts              # dari server.js (main, ensure*Schema, scheduler, serve)
    app.ts                # dari app.js (static, middleware, route, fallback SPA)
    http.ts               # parseJsonBody, requireAuth, requireDeveloper, loadProject, onError
    config.ts             # env + validasi bertipe
    db.ts auth.ts saldo.ts editor.ts backup.ts access.ts pooler.ts
    quota.ts traffic.ts monitor.ts expenses.ts qris.ts realtime.ts
    attempts.ts notify.ts ua.ts crypto.ts sql.ts
    routes/*.ts           # 9 modul route
  shared/
    types.ts              # DTO API: Project, Account, Saldo, Topup, Monitor, RowPage, dll.
  client/
    main.tsx              # entry React (Vite)
    App.tsx               # layout, router, ClerkProvider, query provider
    routes/               # 1 file per halaman
    components/           # Card, Stat, DataTable, Dialog, ConnCard, Pager, Toast, Badge
    lib/
      api.ts              # fetch wrapper + token Clerk + penanganan 401
      auth.tsx            # ClerkProvider, useAuth, halaman login
      format.ts           # bytes, duration, dt, rupiah, cellText (pindah dari public/js/core/format.js)
      realtime.ts         # hook SSE
      query.ts            # TanStack Query client & query keys
    styles.css            # Tailwind + theme token
index.html                # shell Vite (noindex)
public/landing.html       # tetap
vite.config.ts
tsconfig.json
tsconfig.server.json
pnpm-lock.yaml
.github/workflows/deploy.yml   # build + test + deploy (lihat §7)
```

### Keputusan arsitektur (final)

| Topik | Keputusan | Konsekuensi |
|---|---|---|
| Cakupan | Migrasi penuh: backend TS + frontend React + build | Semua `src/**` jadi `.ts`, semua view lama diganti |
| Data fetching | TanStack Query | Cache, polling dashboard, pagination, invalidasi setelah mutasi |
| Build/deploy | GitHub Actions | VPS tidak menjalankan build; artefak dari runner `ubuntu-latest` |
| Landing | Tetap `public/landing.html` statis | Landing tidak masuk bundle React/Tailwind |
| Router | React Router | Path sama dengan router lama |
| Package manager | **pnpm** | `pnpm-lock.yaml` di-commit; hapus `package-lock.json`; deploy pakai pnpm |
| Tailwind | **v4** (CSS-first) | `@tailwindcss/vite` + `@import "tailwindcss"` + `@theme`, tanpa `tailwind.config.ts` |

### Pemetaan frontend

| Sekarang | Target |
|---|---|
| `public/js/core/router.js` (regex route + render manual) | `react-router-dom` (path sama: `/dashboard`, `/projects/:slug/...`) |
| `public/js/core/session.js` (CDN Clerk + `api()`) | `@clerk/clerk-react` + `lib/api.ts` |
| `public/js/core/dom.js` (`h()`, `toast`, `stat2`) | Komponen React (`components/*`) + toast provider |
| `public/js/core/realtime.js` (fetch reader) | Hook `useProjectEvents` (server tidak berubah) |
| `public/js/core/lifecycle.js` (timer manual) | `useEffect` cleanup |
| `public/js/views/login.js` | `<SignIn>` Clerk + halaman login React |
| `dashboard.js` (polling 15 detik, SVG chart) | Komponen dashboard + TanStack Query `refetchInterval` + SVG chart |
| `table-editor.js` (native `<dialog>`) | Komponen dialog React (native `<dialog>` via `ref`) |
| `sql.js`, `tables.js`, `backup.js`, `network.js` | Route/komponen React per tab project |
| `saldo.js`, `saldo-dev.js`, `topup.js`, `expenses.js` | Route/komponen React, pisahkan blok developer |
| `activities.js`, `account.js`, `projects.js`, `project.js` | Route/komponen React |
| `public/style.css`, `views.css` | Tailwind utilities + token di `@theme` |

### Dependency usulan

**Runtime:** `react`, `react-dom`, `react-router-dom`, `@clerk/clerk-react`, `@tanstack/react-query`.
**Dev:** `vite`, `@vitejs/plugin-react`, `typescript`, `tailwindcss` + `@tailwindcss/vite`, `tsx`, `concurrently`, `@types/react`, `@types/react-dom`, `@types/node`, `@types/pg`, `vitest` (opsional).

Catatan:
- **Tailwind v4** (CSS-first, `@import "tailwindcss";` + `@theme`) adalah keputusan final. Tidak perlu `tailwind.config.ts`/`postcss.config.js`; plugin dipasang di `vite.config.ts`.
- **TanStack Query** adalah keputusan final: dipakai untuk polling dashboard, pagination tabel, invalidasi setelah mutasi, dan integrasi SSE.
- **Chart:** pertahankan SVG custom sebagai komponen React agar tidak menambah dependency berat.
- **pnpm:** gunakan `pnpm add`/`pnpm add -D`, commit `pnpm-lock.yaml`, hapus `package-lock.json`. Deploy memakai `corepack`/pnpm (lihat §7).

### Script usulan

Dijalankan dengan pnpm (`pnpm dev`, `pnpm build`, `pnpm test`, dst.):

```json
{
  "dev": "concurrently \"tsx watch src/server/index.ts\" \"vite\"",
  "dev:server": "tsx watch src/server/index.ts",
  "dev:client": "vite",
  "build": "vite build && tsc -p tsconfig.server.json",
  "build:client": "vite build",
  "build:server": "tsc -p tsconfig.server.json",
  "typecheck": "tsc --noEmit && tsc -p tsconfig.server.json --noEmit",
  "start": "node dist/server/index.js",
  "test": "tsx --test test/*.test.ts"
}
```

### Alur dev & produksi

- **Dev:** Vite di `5173`, proxy `/api` → `http://127.0.0.1:4010`. Backend Node terpisah (`tsx watch`). Jangan pakai `@hono/vite-dev-server` karena backend memakai Node API (pg, fs, child_process, scheduler).
- **Produksi:** `vite build` → `dist/client`; `tsc` → `dist/server`; Hono menyajikan `dist/client` + fallback SPA; route `/` membaca `public/landing.html` (tetap statis), bukan `index.html` aplikasi.

## 6. Rencana kerja bertahap

Migrasi **tidak** dilakukan "big bang". Setiap fase harus lulus verifikasi sebelum lanjut.

### Fase 1 — Tooling TypeScript (tanpa ubah perilaku)
- Tambah `tsconfig.json`, `tsconfig.server.json`, `@types/*`.
- Konversi `src/*.js` dan `src/routes/*.js` → `.ts` bertahap (mulai dari modul murni: `config`, `crypto`, `ua`, `expenses`, `qris`).
- Tipe context Hono: `Variables: { user, account, project }`.
- Tipe query `pg` dan DTO di `src/shared/types.ts`.
- Verifikasi: `pnpm test` lulus 54 route + 40+ tes unit; `pnpm typecheck` bersih.
- Estimasi: ±1 hari.

### Fase 2 — Scaffold Vite + React + Tailwind
- `index.html` Vite, `src/client/main.tsx`, `App.tsx`, layout topbar/nav, ClerkProvider, `lib/api.ts`, theme token Tailwind.
- Belum menggantikan UI lama; app shell baru bisa dijalankan berdampingan di dev.
- Verifikasi: `pnpm dev` jalan, login Clerk berhasil, `/api/me` terpanggil.
- Estimasi: ±1 hari.

### Fase 3 — Migrasi view sederhana
- Login, dashboard, projects, project overview/logs, account, activities.
- Verifikasi: paritas tampilan & aksi; tidak ada error console; data ter-load.
- Estimasi: ±1,5 hari.

### Fase 4 — Migrasi view kompleks
- Tables (builder), table-editor (cari/paginasi/tambah/ubah/hapus + dialog), SQL, backup, network/attempts, saldo user, saldo developer, topup/QRIS, expenses.
- Verifikasi: semua aksi CRUD, upload QRIS, konfirmasi top-up, SSE realtime berfungsi.
- Estimasi: ±3–4 hari.

### Fase 5 — Cutover static
- Backend menyajikan `dist/client` dan fallback SPA; `landing.html` tetap.
- Hapus `public/js/**`, `style.css`, `views.css` setelah paritas.
- Verifikasi: deep link `/projects/:slug/data/:table` tetap 200; landing `/` tetap tampil.
- Estimasi: ±0,5 hari.

### Fase 6 — Build, deploy, dokumentasi
- Buat `.github/workflows/deploy.yml`: test + build di GitHub Actions, lalu deploy artefak ke VPS (lihat §7).
- Ubah `deploy/pg-portal.service` (`ExecStart` ke `dist/server/index.js`).
- Migrasi repo ke pnpm: `pnpm-lock.yaml` di-commit, `package-lock.json` dihapus, `.npmrc` bila perlu.
- Sesuaikan `ReadOnlyPaths`/`ReadWritePaths` bila perlu.
- Perbarui `CLAUDE.md`, `README.md`, `docs/` ini.
- Verifikasi: pipeline hijau, deploy ke VPS, `/api/health` OK, login OK, Quran sebelum/sesudah tetap sehat.
- Estimasi: ±1–1,5 hari.

**Total realistis: ±8–10 hari kerja** (bisa lebih bila UX table-editor/saldo developer butuh penyesuaian).

## 7. Build & deploy via GitHub Actions

Situasi sekarang:

```
rsync kode -> /opt/pg-portal -> npm ci --omit=dev -> systemctl restart pg-portal
ExecStart=__NODE_BIN__ src/server.js
```

Target: **build, typecheck, dan test di GitHub Actions**, VPS hanya menerima artefak dan menjalankan service.

```
push ke main -> GitHub Actions (ubuntu-latest, Node 22)
  pnpm install --frozen-lockfile
  pnpm typecheck && pnpm test && pnpm build
  paketkan dist/ + package.json + pnpm-lock.yaml + public/landing.html
        |
        v
VPS (/opt/pg-portal)
  backup -> ekstrak artefak -> pnpm install --prod --frozen-lockfile
  -> systemctl restart pg-portal -> /api/health
ExecStart=__NODE_BIN__ dist/server/index.js
```

### Alur pipeline (sketsa `deploy.yml`)

```yaml
name: deploy
on:
  push:
    branches: [main]
  workflow_dispatch:

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4        # versi pnpm diatur di package.json (packageManager)
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: pnpm }
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      - run: pnpm test
      - run: pnpm build
      - run: tar -czf deploy.tgz dist package.json pnpm-lock.yaml public/landing.html
      - uses: actions/upload-artifact@v4
        with: { name: deploy, path: deploy.tgz }

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment: production            # bisa diberi manual approval
    steps:
      - uses: actions/download-artifact@v4
        with: { name: deploy }
      - name: Siapkan SSH
        run: |
          install -m 700 -d ~/.ssh
          printf '%s' "${{ secrets.VPS_SSH_KEY }}" > ~/.ssh/id_ed25519
          chmod 600 ~/.ssh/id_ed25519
          printf '%s' "${{ secrets.VPS_KNOWN_HOSTS }}" > ~/.ssh/known_hosts
      - name: Deploy
        run: |
          scp deploy.tgz "${{ secrets.VPS_USER }}@${{ secrets.VPS_HOST }}:/tmp/deploy.tgz"
          ssh "${{ secrets.VPS_USER }}@${{ secrets.VPS_HOST }}" 'bash -s' <<'REMOTE'
            set -euo pipefail
            cd /opt/pg-portal
            sudo systemctl stop pg-portal
            sudo rm -rf /opt/pg-portal.prev
            sudo cp -a /opt/pg-portal /opt/pg-portal.prev
            sudo tar -xzf /tmp/deploy.tgz -C /opt/pg-portal
            sudo chown -R pgportal:pgportal /opt/pg-portal
            sudo -u pgportal corepack pnpm install --prod --frozen-lockfile
            sudo systemctl start pg-portal
            rm -f /tmp/deploy.tgz
          REMOTE
      - name: Cek kesehatan
        run: curl -fsS https://cloud.finlup.id/api/health
```

Catatan pipeline:
- **Secrets yang dibutuhkan:** `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`. Jangan simpan secret di repo.
- **Environment `production`** bisa diberi required reviewer agar deploy tidak otomatis tanpa persetujuan.
- **Quran check** (`deploy/check-quran.sh`) dijalankan sebelum/sesudah langkah remote, sesuai `CLAUDE.md` §7.
- **Node 22 di runner = Node 22 di VPS.** `pg` pure JavaScript, jadi `dist` portabel. Jangan mengirim `node_modules` dari pnpm karena berisi symlink store; pasang dependency prod di VPS.
- **pnpm di VPS:** aktifkan sekali `corepack enable pnpm` (atau pasang pnpm global). Tambahkan `packageManager` di `package.json` agar versi terkunci.
- **pnpm build scripts:** pnpm 10 memblokir postinstall secara default. Jika `esbuild`/paket lain butuh, tambahkan ke `pnpm.onlyBuiltDependencies` atau jalankan `pnpm approve-builds` sekali.
- **Artefak wajib memuat `public/landing.html`** karena landing tetap statis dan tidak masuk bundle React.
- **Rollback:** `sudo rm -rf /opt/pg-portal && sudo mv /opt/pg-portal.prev /opt/pg-portal && sudo systemctl restart pg-portal` (kembalikan ke kondisi sebelum deploy).
- **`deploy/deploy.sh`** lama menjadi fallback manual atau dihapus setelah pipeline stabil.

Hal yang harus disesuaikan di server:
- `ExecStart` ke `dist/server/index.js`.
- `ReadOnlyPaths=/opt/pg-portal` sudah mencakup `dist`; build terjadi di CI, bukan di VPS.
- `ReadWritePaths=/var/lib/pg-portal` tidak berubah.
- Tidak ada perubahan pada `PG_*` env maupun port `4010`; `/etc/pg-portal/env` tetap root-only dan tidak dikirim CI.

## 8. Risiko & mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Regresi 54 route API | Tinggi | Jaga `test/routes.test.js`; jangan ubah path/body; jalankan tiap fase |
| Clerk tidak jalan di produksi karena CSP | Tinggi | `@clerk/clerk-react` tetap butuh domain Clerk di `connect-src`/`script-src`/`img-src`. CSP sekarang `'self'`; verifikasi dan longgarkan khusus domain Clerk atau proxy lewat origin sendiri |
| Pipeline CI gagal / artefak tidak cocok | Sedang | Pin Node 22 di runner & VPS, jalankan `pnpm typecheck`/`test` sebelum build, backup `/opt/pg-portal.prev` untuk rollback |
| pnpm symlink / build script diblokir | Sedang | Jangan kirim `node_modules`; pasang dependency prod di VPS; atur `pnpm.onlyBuiltDependencies` |
| Secret deploy (SSH key) bocor | Tinggi | Simpan di GitHub Secrets + environment `production`; rotasi key; batasi user deploy |
| Perbedaan SSR/client | Sedang | Pilih **client-only SPA** (tanpa SSR) agar tidak ada split environment |
| SSE kehilangan token setelah 10 menit | Sedang | Hook reconnect harus mengambil token Clerk baru |
| Tailwind mengubah tampilan/aksesibilitas | Sedang | Migrasi per halaman, bandingkan visual, uji keyboard/fokus |
| `pg`/types salah | Sedang | `@types/pg`, tipe baris eksplisit, tes integrasi (`PG_TEST_ADMIN_URL`) |
| Deploy menyentuh Quran | Tinggi | Patuhi §7/§8 `CLAUDE.md`; jalankan `check-quran.sh` sebelum/sesudah |
| Dua frontend hidup bersamaan membingungkan | Rendah | Feature branch, cutover sekali di Fase 5 |

## 9. Keputusan (sudah dikonfirmasi 2026-12-01)

| # | Keputusan | Alasan / konsekuensi |
|---|---|---|
| 1 | **Migrasi penuh** (backend TS + frontend React + build) | Semua kode konsisten TypeScript; tidak ada campuran JS/TS jangka panjang |
| 2 | **TanStack Query** | Caching, polling dashboard, pagination, invalidasi setelah mutasi |
| 3 | **Build di GitHub Actions** | VPS tidak perlu devDeps/build; artefak dari runner Ubuntu + Node 22 |
| 4 | **Landing tetap statis** (`public/landing.html`) | Landing terang & publik tidak tercampur bundle aplikasi gelap |
| 5 | **React Router** | Path lama dipertahankan, tim familiar |
| 6 | **pnpm** | Sesuai aturan global; `pnpm-lock.yaml` di-commit, `package-lock.json` dihapus |
| 7 | **Tailwind v4** (CSS-first, `@tailwindcss/vite`) | Tanpa config JS; theme token via `@theme` |

## 10. Definition of Done

- [ ] `pnpm typecheck` bersih untuk server, client, dan shared.
- [ ] `pnpm test` lulus (baseline 54 route + tes unit + integrasi bila env tersedia).
- [ ] Semua halaman lama punya padanan React dan berfungsi (login, dashboard, projects, project tabs, editor, saldo, topup, expenses, activities, account).
- [ ] SSE realtime tetap berfungsi setelah reconnect.
- [ ] Landing `/` tetap publik dan tema terang.
- [ ] Deep link SPA (mis. `/projects/:slug/data/:table`) mengembalikan 200.
- [ ] `pnpm build` menghasilkan `dist/client` + `dist/server`; `pnpm start` menyajikan keduanya.
- [ ] `.github/workflows/deploy.yml` hijau dan deploy VPS berhasil; `/api/health` 200; Quran sehat sebelum/sesudah.
- [ ] `pnpm-lock.yaml` di-commit dan `package-lock.json` sudah dihapus.
- [ ] `CLAUDE.md`, `README.md`, dan dokumen ini diperbarui (stack, struktur, cara build/deploy).
- [ ] `public/js/**` lama dihapus setelah paritas (tidak ada kode mati).

## 11. Referensi cepat

- Baseline route: `test/routes.test.js` (54 path).
- Auth server: `src/http.js`, `src/clerk.js`, `src/auth.js`.
- Stripe alur static & SPA: `src/app.js`.
- Startup & scheduler: `src/server.js`.
- Env: `src/config.ts`, `.env.example`, `deploy/env.production.example`.
- Deploy: `deploy/deploy.sh`, `deploy/pg-portal.service`, `deploy/Caddyfile.snippet`.
- Target deploy: `.github/workflows/deploy.yml` (dibuat di Fase 6).
- Aturan kerja: `CLAUDE.md` §7 (deploy), §8 (keamanan), §11 (aturan AI).

## 12. Riwayat

| Tanggal | Perubahan |
|---|---|
| 2026-12-01 | Dokumen awal: analisa, arsitektur target, rencana 6 fase, risiko, keputusan terbuka. |
| 2026-12-01 | Keputusan final: migrasi penuh, TanStack Query, GitHub Actions, landing statis, React Router, pnpm, Tailwind v4. §7 diubah ke pipeline CI/CD. |
| 2026-12-01 | Fase 1a: pnpm + TypeScript tooling (`tsx`, `tsc`, tsconfig server) dan konversi modul murni (`config`, `crypto`, `ua`, `expenses`, `qris`, `attempts`, `notify`). `pnpm typecheck` & `pnpm test` lulus. |
| 2026-12-01 | Fase 1b: konversi inti backend & HTTP (`db`, `auth`, `clerk`, `http`, `realtime`, `app`, `server`, semua `routes/*`). |
| 2026-12-01 | Fase 1c: seluruh `src/**` kini TypeScript (termasuk `access`, `backup`, `editor`, `monitor`, `pooler`, `quota`, `saldo`, `sql`, `traffic`). `noImplicitAny: false` untuk modul legacy; `pnpm typecheck` & `pnpm test` lulus. Repo belum siap deploy sampai Fase 6 (build + pipeline). |
| 2026-12-01 | Fase 2 (scaffold): `index.html` Vite, `main.tsx`, `App.tsx` (router, ClerkProvider, layout), `lib/api.ts`, `lib/query.ts`, token Tailwind. `pnpm build:client` lulus. Smoke test: halaman login Clerk tampil dan redirect saat belum masuk. |
| 2026-12-01 | Fase 3–4 (kode ditulis, belum diuji paritas): semua view lama dipindah ke `src/client/pages/*` (dashboard, projects, project overview/logs/data/sql/backup, table editor, saldo + bagian developer, pengeluaran, aktivitas, akun). Komponen dasar di `components/ui.tsx`. Hook TanStack Query di `lib/queries.ts`, SSE di `lib/realtime.ts`. `pnpm typecheck` & `pnpm build:client` lulus. **Belum**: uji login sungguhan dan paritas aksi (CRUD, top-up, QRIS, backup) di browser. `public/js/**` lama belum dihapus (Fase 5). |
| 2026-12-01 | Fase 5 (cutover, kode): backend menyajikan `dist/client` (SPA fallback, 503 jika belum di-build); landing tetap `public/landing.html`. `public/js/**`, `index.html`, `style.css`, `views.css` dihapus. `publicDir: false` di Vite. Typecheck, build, dan 45 tes lulus; rute `/`, `/dashboard`, deep link, `/api/health` diuji lewat curl. **Belum**: CSP Caddy (`script-src`/`connect-src` `self`) perlu ditinjau untuk Clerk sebelum deploy (Fase 6). |
| 2026-12-01 | Fase 6 (kode): `package.json` (build = vite build + tsc server, start dari `dist/server/server.js`, dependency client dipindah ke devDependencies); `tsconfig.server.json` emit ke `dist/server`; `app.ts` mencari root via package.json; unit `pg-portal.service` ke `dist/server/server.js`; `deploy.sh` pakai pnpm; `.github/workflows/deploy.yml` (manual, environment production, tanpa trigger push). Dokumen `CLAUDE.md` (§2, §7) dan `README.md` diperbarui. Typecheck, 45 tes, build penuh, dan `pnpm start` dari `dist/` lulus secara lokal. **Belum**: pipeline belum pernah dijalankan di GitHub (secret VPS belum diatur); `corepack pnpm` di VPS belum diuji; CSP Caddy belum ditinjau; deploy ke VPS belum dilakukan. |
