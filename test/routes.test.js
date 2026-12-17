import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

// Daftar route API dari versi Express sebelumnya. Migrasi ke Hono tidak boleh mengubah daftar ini.
const BASELINE = [
  // Storage file per project (routes/storage.ts)
  'delete /api/databases/:slug/storage/objects/*',
  'delete /api/databases/:slug/storage/tokens/:id',
  'get /api/databases/:slug/storage',
  'get /api/databases/:slug/storage/objects',
  'get /api/databases/:slug/storage/objects/*',
  'get /api/databases/:slug/storage/tokens',
  'post /api/databases/:slug/storage/enable',
  'post /api/databases/:slug/storage/tokens',
  'put /api/databases/:slug/storage/objects/*',
  'put /api/databases/:slug/storage/visibility',
  'delete /api/ssh-keys/:id',
  'get /api/ssh-keys',
  'post /api/ssh-keys',
  'delete /api/databases/:slug',
  'delete /api/databases/:slug/access/:id',
  'delete /api/databases/:slug/backup/:id',
  'delete /api/databases/:slug/tables/:table/rows',
  'delete /api/expenses/:id',
  'delete /api/finance/income/:id',
  'delete /api/mcp/tokens/:id',
  'get /api/activities',
  'get /api/config',
  'get /api/dashboard/me',
  'get /api/databases',
  'get /api/finance',
  'get /api/databases/:slug',
  'get /api/databases/:slug/access',
  'get /api/databases/:slug/attempts',
  'get /api/databases/:slug/backup',
  'get /api/databases/:slug/backup/:id/download',
  'get /api/databases/:slug/events',
  'get /api/databases/:slug/logs',
  'get /api/databases/:slug/tables',
  'get /api/databases/:slug/tables/:table/rows',
  'get /api/expenses',
  'get /api/health',
  'get /api/mcp/tokens',
  'get /api/me',
  'get /api/monitor',
  'get /api/monitor/history',
  'get /api/oauth/authorize',
  'get /api/qris',
  'get /api/qris/status',
  'get /api/saldo',
  'get /api/saldo/accounts',
  'get /api/saldo/accounts/:username/entries',
  'get /api/saldo/tokens',
  'get /api/saldo/tokens/:id/redemptions',
  'get /api/summary',
  'get /api/system/backups',
  'get /api/topups',
  'get /api/topups/info',
  'get /api/topups/method',
  'get /api/topups/pending',
  'get /api/users',
  'get /api/waitlist',
  'patch /api/databases/:slug/tables/:table/rows',
  'patch /api/users/:username/status',
  'post /api/databases',
  'post /api/databases/:slug/access',
  'post /api/databases/:slug/backup/:id/restore',
    'post /api/databases/:slug/backup/run',
  'get /api/databases/:slug/migrations/staged',
  'get /api/databases/:slug/migrations/staged/:id',
  'post /api/databases/:slug/migrations/staged/:id/rollback',
  'post /api/databases/:slug/connection',
  'post /api/databases/:slug/pause',
  'post /api/databases/:slug/reset-password',
  'post /api/databases/:slug/access-roles',
  'post /api/databases/:slug/resume',
  'post /api/databases/:slug/sql',
  'post /api/databases/:slug/tables',
  'post /api/databases/:slug/tables/:table/rows',
  'post /api/databases/import',
  'post /api/expenses',
  'post /api/finance/income',
  'post /api/mcp/tokens',
  'post /api/oauth/authorize',
  'post /api/payments/midtrans/notify',
  'post /api/saldo/accounts/:username/adjust',
  'post /api/saldo/redeem',
  'post /api/saldo/tokens',
  'post /api/saldo/tokens/:id/disable',
  'post /api/saldo/tokens/:id/reveal',
  'post /api/system/backups',
  'post /api/topups',
  'post /api/topups/:id/cancel',
  'post /api/topups/:id/confirm',
  'post /api/topups/:id/pay',
  'post /api/topups/:id/sync',
  'post /api/waitlist',
  'put /api/databases/:slug/backup/schedule',
  'put /api/databases/:slug/plan',
  'get /api/databases/:slug/api-tokens',
  'post /api/databases/:slug/api-tokens',
  'delete /api/databases/:slug/api-tokens/:id',
  'put /api/qris',
  'put /api/topups/bank/:id',
  'post /api/topups/bank',
  'delete /api/topups/bank/:id',
  'put /api/topups/method',
];

const PUBLIC = new Set(['get /api/health', 'get /api/config', 'post /api/waitlist', 'post /api/payments/midtrans/notify']);
const fill = (p) => p.replace(/:slug/g, 'uji').replace(/:id/g, '1').replace(/:username/g, 'user').replace(/:table/g, 'tabel');

const app = createApp();

test('daftar route API sama dengan baseline', () => {
  const honoRoutes = [...new Set(app.routes
    .filter((r) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) && r.path.startsWith('/api/'))
    .map((r) => `${r.method.toLowerCase()} ${r.path}`))].sort();
  assert.deepEqual(honoRoutes, [...BASELINE].sort());
});

test('route yang dilindungi menolak request tanpa token dengan 401', async () => {
  for (const route of BASELINE) {
    if (PUBLIC.has(route)) continue;
    const [method, p] = route.split(' ');
    const res = await app.request(fill(p), { method: method.toUpperCase() });
    assert.equal(res.status, 401, route);
  }
});

test('endpoint MCP menolak request tanpa token', async () => {
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(res.status, 401);
});

test('route publik tetap terbuka tanpa login', async () => {
  assert.equal((await app.request('/api/health')).status, 200);
  assert.equal((await app.request('/api/config')).status, 200);
  const waitlist = await app.request('/api/waitlist', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ website: 'bot' }), // honeypot: 201 tanpa menyentuh database
  });
  assert.equal(waitlist.status, 201);
});

test('halaman di luar /api tetap dilayani (landing dan fallback SPA)', async () => {
  assert.equal((await app.request('/')).status, 200);
  assert.equal((await app.request('/projects/contoh')).status, 200);
  assert.equal((await app.request('/api/tidak-ada')).status, 401);
});
