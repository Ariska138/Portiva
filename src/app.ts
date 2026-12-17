// Aplikasi Hono. Urutan pemasangan sama dengan versi Express sebelumnya:
// static, body JSON, route publik, autentikasi /api, loader project, route per domain,
// 404 JSON untuk /api, lalu fallback SPA untuk GET non-api.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Hono, type MiddlewareHandler } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { loadProject, onError, parseJsonBody, requireAuth } from './http.js';
import type { AppEnv } from './shared/types.js';
import publicRoutes from './routes/public.js';
import accountRoutes from './routes/account.js';
import dashboardRoutes from './routes/dashboard.js';
import adminRoutes from './routes/admin.js';
import userRoutes from './routes/users.js';
import saldoRoutes from './routes/saldo.js';
import topupRoutes from './routes/topups.js';
import expenseRoutes from './routes/expenses.js';
import financeRoutes from './routes/finance.js';
import databaseRoutes from './routes/databases.js';
import backupRoutes from './routes/backup.js';
import migrationRoutes from './routes/migrations.js';
import systemRoutes from './routes/system.js';
import editorRoutes from './routes/editor.js';
import mcpRoutes from './routes/mcp.js';
import oauthRoutes from './routes/oauth.js';
import sshKeyRoutes from './routes/ssh-keys.js';
import storageRoutes from './routes/storage.js';
import v1Routes from './routes/v1.js';
import dbHostRoutes from './routes/db-host.js';
import caddyAskRoutes from './routes/caddy-ask.js';
import { tokenApiSpecHandler } from './openapi.js';

const here = path.dirname(fileURLToPath(import.meta.url));

// Root project = folder terdekat yang berisi package.json. Berlaku baik dari src/ (dev) maupun dist/server/ (produksi).
function findProjectRoot(start: string): string {
  let dir = start;
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return start;
    dir = parent;
  }
}

const projectRoot = findProjectRoot(here);
// Landing statis (tanpa build) dan hasil build Vite untuk aplikasi React.
const publicDir = path.join(projectRoot, 'public');
const clientDir = path.join(projectRoot, 'dist', 'client');
// serveStatic membaca root relatif terhadap cwd.
const relativeToCwd = (dir: string) => path.relative(process.cwd(), dir);

// authMiddleware hanya diganti oleh tes (test/helpers/auth.js) untuk menyuntikkan akun tanpa Clerk.
// Produksi memanggil createApp() tanpa argumen, jadi selalu memakai requireAuth.
export function createApp(options: { authMiddleware?: MiddlewareHandler<AppEnv> } = {}): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.onError(onError);

  // Endpoint query per subdomain project. Dipasang sebelum static agar POST /query tidak dijawab SPA.
  app.route('/', dbHostRoutes);
  // Endpoint "ask" untuk Caddy (on-demand TLS). Hanya dari loopback; dipasang sebelum static dan SPA.
  app.route('/', caddyAskRoutes);

  // "/" menampilkan landing page publik. Aplikasi (dashboard, login, dst.) tetap di /dashboard dan seterusnya.
  app.use('/*', serveStatic({ root: relativeToCwd(publicDir), index: 'landing.html' }));
  // Aset hasil build (JS, CSS, gambar) dari Vite. Tidak ada index di sini; "/" sudah ditangani landing.
  app.use('/*', serveStatic({ root: relativeToCwd(clientDir) }));

  app.use('/api/*', parseJsonBody);

  // Route publik harus dipasang sebelum requireAuth.
  app.route('/', publicRoutes);

  app.use('/api/*', options.authMiddleware ?? requireAuth);
  app.use('/api/databases/*', loadProject);

  app.route('/', accountRoutes);
  app.route('/', dashboardRoutes);
  app.route('/', adminRoutes);
  app.route('/', userRoutes);
  app.route('/', saldoRoutes);
  app.route('/', topupRoutes);
  app.route('/', expenseRoutes);
  app.route('/', financeRoutes);
  app.route('/', databaseRoutes);
  // Storage file: API owner (sesi Clerk), /v1 (token storage), dan /f (unduh publik/private).
  app.route('/', storageRoutes);
  app.route('/', backupRoutes);
  app.route('/', migrationRoutes);
  app.route('/', systemRoutes);
  app.route('/', editorRoutes);
  // /mcp memakai token MCP (bukan Clerk), jadi tidak terkena requireAuth /api di atas.
  app.route('/', mcpRoutes);
  // OAuth: /.well-known/* dan /oauth/* publik; /api/oauth/* memakai sesi Clerk (sudah di atas).
  app.route('/', oauthRoutes);
  app.route('/', sshKeyRoutes);
  // Token API project (/v1): memakai Bearer pgp_pj_..., bukan sesi Clerk.
  app.route('/', v1Routes);
  // Spesifikasi OpenAPI jalur token (publik, tanpa rahasia). Hanya memuat route token, bukan seluruh app.
  app.get('/openapi/token-api.json', tokenApiSpecHandler);

  app.all('/api/*', (c) => c.json({ error: 'Endpoint tidak ditemukan.' }, 404));

  // Halaman di luar /api dikirim sebagai index.html hasil build (routing sisi klien, misalnya /projects/x).
  app.get('*', async (c) => {
    let html: string;
    try {
      html = await readFile(path.join(clientDir, 'index.html'), 'utf8');
    } catch {
      // Belum di-build. Di dev, buka Vite (port 5173) atau jalankan pnpm build:client.
      return c.text('UI belum di-build. Jalankan: pnpm build:client', 503);
    }
    c.header('Cache-Control', 'no-cache');
    return c.html(html);
  });

  return app;
}
