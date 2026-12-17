// Dasbor developer: ringkasan, monitor VPS, aktivitas login lama, dan daftar tunggu.
import { Hono } from 'hono';
import { meta } from '../db.js';
import { listActivities } from '../auth.js';
import { collectMetrics, getHistory } from '../monitor.js';
import { requireDeveloper } from '../http.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/waitlist', requireDeveloper, async (c) => {
  const { rows } = await meta.query(`
    SELECT w.email, w.created_at, u.status
    FROM portal_waitlist w
    LEFT JOIN portal_users u ON u.username = w.email
    ORDER BY w.created_at DESC
    LIMIT 500
  `);
  return c.json({ items: rows });
});

router.get('/api/summary', requireDeveloper, async (c) => {
  const [{ rows: proj }, { rows: act }] = await Promise.all([
    meta.query('SELECT count(*)::int AS n FROM portal_projects'),
    meta.query(`SELECT
        count(*) FILTER (WHERE success = false AND event = 'login_failed' AND created_at > now() - interval '24 hours')::int AS failed_24h,
        count(*) FILTER (WHERE event IN ('login_blocked','bot_rejected') AND created_at > now() - interval '24 hours')::int AS blocked_24h,
        count(*) FILTER (WHERE success = true AND event = 'login_success' AND created_at > now() - interval '24 hours')::int AS success_24h
      FROM portal_activities`),
  ]);
  return c.json({ projects: proj[0].n, ...act[0] });
});

router.get('/api/monitor', requireDeveloper, async (c) => {
  return c.json(await collectMetrics());
});

router.get('/api/monitor/history', requireDeveloper, (c) => {
  return c.json(getHistory());
});

router.get('/api/activities', requireDeveloper, async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json(await listActivities({
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    result: c.req.query('result') ?? '',
    username: c.req.query('username') ?? '',
  }));
});

export default router;
