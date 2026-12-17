// Top-up transfer bank dengan kode unik, dan gambar QRIS untuk pembayarannya.
import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { PortalError } from '../db.js';
import { getQris, qrisStatus, saveQris, QRIS_MAX_BYTES, QRIS_TYPES } from '../qris.js';
import type { QrisMime } from '../qris.js';
import {
  addTopupBank, cancelTopup, confirmTopup, createTopup, deleteTopupBank, getPaymentSettings, getTopupBankInfo,
  listTopups, payMidtransTopup, setPaymentMethod, syncMidtransTopup, updateTopupBank,
} from '../saldo.js';
import { requireDeveloper } from '../http.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

// QRIS: developer mengunggah, user yang sudah masuk melihat.
router.get('/api/qris/status', async (c) => {
  return c.json(await qrisStatus());
});

router.get('/api/qris', async (c) => {
  const img = await getQris();
  if (!img) throw new PortalError(404, 'QRIS belum diunggah. Hubungi tim Finlup.');
  c.header('Content-Type', img.mime);
  c.header('Cache-Control', 'private, max-age=300');
  return c.body(new Uint8Array(img.data));
});

async function parseQrisBody(c: Context<AppEnv>, next: Next): Promise<void> {
  const contentType = c.req.header('content-type') ?? '';
  const declaredType = contentType.split(';')[0].trim();
  if (!QRIS_TYPES.includes(declaredType.toLowerCase() as QrisMime)) return next();
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.byteLength > QRIS_MAX_BYTES) throw new PortalError(413, 'Ukuran berkas terlalu besar.');
  c.set('body', buf);
  return next();
}

router.put('/api/qris', requireDeveloper, parseQrisBody, async (c) => {
  const declaredType = c.req.header('content-type')?.split(';')[0].trim() ?? '';
  return c.json(await saveQris(c.get('body') ?? Buffer.alloc(0), declaredType, c.get('user')));
});

// Top-up transfer: user membuat permintaan (mendapat nominal bayar + kode unik), developer mengonfirmasi transfer masuk.
router.post('/api/topups', async (c) => {
  const body = c.get('body') ?? {};
  const bankId = typeof body.bankId === 'string' ? body.bankId : null;
  return c.json(await createTopup({ username: c.get('user'), amount: Number(body.amount), bankId }), 201);
});

router.get('/api/topups/info', async (c) => {
  return c.json(await getTopupBankInfo());
});

// Daftar rekening tujuan top-up (manual). Developer menambah, mengubah, dan menghapus.
router.post('/api/topups/bank', requireDeveloper, async (c) => {
  return c.json(await addTopupBank({ ...(c.get('body') ?? {}), actor: c.get('user') }), 201);
});

router.put('/api/topups/bank/:id', requireDeveloper, async (c) => {
  return c.json(await updateTopupBank({ ...(c.get('body') ?? {}), id: c.req.param('id'), actor: c.get('user') }));
});

router.delete('/api/topups/bank/:id', requireDeveloper, async (c) => {
  return c.json(await deleteTopupBank({ id: c.req.param('id'), actor: c.get('user') }));
});

// Metode pembayaran top-up: manual (rekening + kode unik) atau otomatis (Midtrans Snap).
router.get('/api/topups/method', async (c) => {
  return c.json(await getPaymentSettings());
});

router.put('/api/topups/method', requireDeveloper, async (c) => {
  return c.json(await setPaymentMethod({ method: (c.get('body') ?? {}).method, actor: c.get('user') }));
});

// Token Snap untuk permintaan Midtrans yang masih menunggu (pemilik atau developer).
router.post('/api/topups/:id/pay', async (c) => {
  return c.json(await payMidtransTopup({
    id: Number(c.req.param('id')),
    username: c.get('user'),
    isDeveloper: c.get('account')?.role === 'developer',
  }));
});

// Sinkron status dari Midtrans setelah popup Snap ditutup. Kredit tetap hanya sekali.
router.post('/api/topups/:id/sync', async (c) => {
  return c.json(await syncMidtransTopup({
    id: Number(c.req.param('id')),
    username: c.get('user'),
    isDeveloper: c.get('account')?.role === 'developer',
  }));
});

router.get('/api/topups', async (c) => {
  return c.json({ items: await listTopups({ username: c.get('user') as any }) });
});

router.get('/api/topups/pending', requireDeveloper, async (c) => {
  return c.json({ items: await listTopups({ pendingOnly: true, limit: 200 }) });
});

router.post('/api/topups/:id/confirm', requireDeveloper, async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await confirmTopup({
    id: Number(c.req.param('id')),
    received: Number(body.received),
    actor: c.get('user'),
  }));
});

router.post('/api/topups/:id/cancel', async (c) => {
  return c.json(await cancelTopup({
    id: Number(c.req.param('id')),
    username: c.get('user'),
    isDeveloper: c.get('account')?.role === 'developer',
  }));
});

export default router;
