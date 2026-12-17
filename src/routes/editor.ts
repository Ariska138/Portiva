// Editor data: daftar tabel, baris (cari, tambah, ubah, hapus), dan stream SSE perubahan baris.
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { deleteRow, insertRow, listRows, listTables, updateRow } from '../editor.js';
import { findProject } from '../db.js';
import { canSubscribe, publish, subscribe } from '../realtime.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/databases/:slug/tables', async (c) => {
  return c.json(await listTables(c.req.param('slug')));
});

router.get('/api/databases/:slug/tables/:table/rows', async (c) => {
  c.header('Cache-Control', 'no-store');
  const q = c.req.query('q');
  return c.json(await listRows(c.req.param('slug'), c.req.param('table'), {
    q: typeof q === 'string' ? q : '',
    page: c.req.query('page') as any,
    limit: c.req.query('limit') as any,
  }));
});

router.post('/api/databases/:slug/tables/:table/rows', async (c) => {
  const body = c.get('body') ?? {};
  const row = await insertRow(c.req.param('slug'), c.req.param('table'), body.values, c.get('user'));
  publish(c.req.param('slug'), { op: 'insert', table: c.req.param('table') });
  return c.json(row, 201);
});

router.patch('/api/databases/:slug/tables/:table/rows', async (c) => {
  const body = c.get('body') ?? {};
  const row = await updateRow(c.req.param('slug'), c.req.param('table'), body.pk, body.values, c.get('user'));
  publish(c.req.param('slug'), { op: 'update', table: c.req.param('table') });
  return c.json(row);
});

router.delete('/api/databases/:slug/tables/:table/rows', async (c) => {
  const body = c.get('body') ?? {};
  const result = await deleteRow(c.req.param('slug'), c.req.param('table'), body.pk, c.get('user'));
  publish(c.req.param('slug'), { op: 'delete', table: c.req.param('table') });
  return c.json(result);
});

// Stream SSE: perubahan baris di project ini (tahap 1, hanya dari editor portal).
// Auth sama dengan endpoint lain (header Bearer, lewat requireAuth).
router.get('/api/databases/:slug/events', async (c) => {
  await findProject(c.req.param('slug')); // 404 jika project tidak ada
  const user = c.get('user');
  if (!canSubscribe(user)) return c.json({ error: 'Terlalu banyak koneksi realtime. Tutup tab lain lalu coba lagi.' }, 429);
  c.header('Cache-Control', 'no-cache, no-transform');
  c.header('X-Accel-Buffering', 'no');
  return streamSSE(c, async (stream) => {
    let done: () => void = () => {};
    const finished = new Promise<void>((resolve) => { done = () => resolve(); });
    const sink = {
      write: (text: string) => { stream.write(text).catch(() => {}); },
      end: () => { stream.close().catch(() => {}); done(); },
      onClose: (fn: () => void) => { stream.onAbort(() => { fn(); done(); }); },
    };
    const cleanup = subscribe(c.req.param('slug'), user, sink);
    if (!cleanup) { done(); return; }
    await stream.write('retry: 3000\n\n');
    await stream.write(': connected\n\n');
    await finished;
  });
});

export default router;
