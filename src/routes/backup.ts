// Backup per project: status, jadwal, backup manual, unduh, dan hapus.
import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { backupDownload, deleteBackup, getBackupState, restoreBackup, runBackup, setSchedule } from '../backup.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/databases/:slug/backup', async (c) => {
  return c.json(await getBackupState(c.req.param('slug')));
});

router.put('/api/databases/:slug/backup/schedule', async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await setSchedule(c.req.param('slug'), body, c.get('user')));
});

router.post('/api/databases/:slug/backup/run', async (c) => {
  return c.json(await runBackup(c.req.param('slug'), 'manual', c.get('user')), 201);
});

// Unduhan berisi dump plaintext (format custom pg_dump), siap untuk pg_restore.
router.get('/api/databases/:slug/backup/:id/download', async (c) => {
  const d = await backupDownload(c.req.param('slug'), c.req.param('id'));
  const stream = Readable.from(d.stream);
  c.header('Content-Type', 'application/octet-stream');
  c.header('Content-Disposition', `attachment; filename="${c.req.param('slug')}-${d.id}.dump"`);
  return c.body(Readable.toWeb(stream) as ReadableStream);
});

// Restore menimpa database project. Body wajib { confirm: "<slug>" }.
router.post('/api/databases/:slug/backup/:id/restore', async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await restoreBackup(c.req.param('slug'), c.req.param('id'), { confirm: body.confirm }, c.get('user')));
});

router.delete('/api/databases/:slug/backup/:id', async (c) => {
  return c.json(await deleteBackup(c.req.param('slug'), c.req.param('id'), c.get('user')));
});

export default router;
