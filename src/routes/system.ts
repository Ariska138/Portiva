// Backup sistem penuh. Hanya developer. Tidak ada unduhan atau pemulihan lewat portal (lihat docs/backup-restore.md).
import { Hono } from 'hono';
import { listSystemBackups, runSystemBackup } from '../system-backup.js';
import { requireDeveloper } from '../http.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/system/backups', requireDeveloper, async (c) => {
  return c.json({ items: await listSystemBackups() });
});

router.post('/api/system/backups', requireDeveloper, async (c) => {
  return c.json(await runSystemBackup('manual', c.get('user')), 201);
});

export default router;
