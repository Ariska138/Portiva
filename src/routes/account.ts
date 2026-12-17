// Akun yang sedang masuk.
import { Hono } from 'hono';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/me', (c) => {
  const account = c.get('account');
  return c.json({ username: c.get('user'), role: account.role, email: account.email });
});

export default router;
