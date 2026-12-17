// Dashboard user biasa (bukan developer): ringkasan kuota, project, dan aktivitas.
import { Hono } from 'hono';
import { userDashboard } from '../dashboard.js';
import { PortalError } from '../db.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/dashboard/me', async (c) => {
  const data = await userDashboard(c.get('account'));
  if (!data) throw new PortalError(404, 'Akun tidak ditemukan.');
  return c.json(data);
});

export default router;
