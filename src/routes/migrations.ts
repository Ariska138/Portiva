// Migrasi yang di-stage lewat API (src/staged-migrations.ts): daftar, detail, dan rollback. Hanya developer.
import { Hono, type Context } from 'hono';
import { requireDeveloper } from '../http.js';
import { PortalError } from '../db.js';
import { getStaged, listStaged, rollbackStaged } from '../staged-migrations.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

function param(c: Context<AppEnv>, key: string): string {
  const value = c.req.param(key);
  if (!value) throw new PortalError(400, 'Parameter tidak lengkap.');
  return value;
}

function stagedId(c: Context<AppEnv>): string {
  const raw = param(c, 'id');
  if (!/^\d{1,18}$/.test(raw)) throw new PortalError(400, 'ID migrasi tidak valid.');
  return raw;
}

router.get('/api/databases/:slug/migrations/staged', requireDeveloper, async (c) => {
  return c.json({ items: await listStaged(param(c, 'slug')) });
});

router.get('/api/databases/:slug/migrations/staged/:id', requireDeveloper, async (c) => {
  return c.json(await getStaged(param(c, 'slug'), stagedId(c)));
});

// Rollback: menjalankan SQL pembalik (down) dalam transaksi, setelah backup pengaman. Hanya migrasi terbaru.
router.post('/api/databases/:slug/migrations/staged/:id/rollback', requireDeveloper, async (c) => {
  return c.json(await rollbackStaged(param(c, 'slug'), stagedId(c), c.get('user')));
});

export default router;
