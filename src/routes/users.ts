// Manajemen pengguna (developer): daftar akun, filter status, dan ubah status.
// Pendaftar lewat daftar tunggu muncul di sini dengan status "waiting".
import { Hono } from 'hono';
import { listUsers, setUserStatus } from '../auth.js';
import { requireDeveloper } from '../http.js';
import { writeTunnelKeys } from '../ssh-keys.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/users', requireDeveloper, async (c) => {
  const result = await listUsers({
    status: c.req.query('status') ?? '',
    q: c.req.query('q') ?? '',
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
  });
  return c.json(result);
});

router.patch('/api/users/:username/status', requireDeveloper, async (c) => {
  const username = String(c.req.param('username')).toLowerCase();
  // Cegah developer mengunci dirinya sendiri.
  if (username === c.get('account').username) {
    return c.json({ error: 'Tidak bisa mengubah status akun sendiri.' }, 400);
  }
  const body = c.get('body') ?? {};
  const result = await setUserStatus(username, body.status, c.get('user'));
  // Akun yang tidak lagi accepted kehilangan kunci tunnel-nya.
  await writeTunnelKeys().catch((err) => console.error('[ssh-keys] tulis gagal:', (err as Error).message));
  return c.json(result);
});

export default router;
