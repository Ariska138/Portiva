// Route tanpa login. Dipasang sebelum requireAuth (lihat app.js).
import { Hono } from 'hono';
import { config } from '../config.js';
import { addToWaitlist } from '../auth.js';
import { handleMidtransNotification } from '../saldo.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/;
const normalizeLogin = (v: unknown): unknown => (typeof v === 'string' ? v.trim().toLowerCase() : v);

// Health check tanpa login (untuk uptime monitor eksternal).
router.get('/api/health', (c) => c.json({ ok: true }));

// Daftar tunggu: siapa saja bisa mendaftar emailnya. Pendaftar langsung masuk sebagai akun
// portal berstatus "waiting" (default), lalu developer menyetujui lewat menu Pengguna.
router.post('/api/waitlist', async (c) => {
  const body = c.get('body') ?? {};
  if (body.website) return c.json({ ok: true }, 201); // honeypot
  const email = normalizeLogin(body.email);
  if (typeof email !== 'string' || email.length > 254 || !EMAIL_RE.test(email)) {
    return c.json({ error: 'Masukkan email yang valid.' }, 400);
  }
  await addToWaitlist(email);
  return c.json({ ok: true }, 201);
});

// Webhook pembayaran Midtrans. Tanpa sesi: keaslian diverifikasi dengan signature_key dan status ulang dari API.
router.post('/api/payments/midtrans/notify', async (c) => {
  return c.json(await handleMidtransNotification(c.get('body') ?? {}));
});

// Public: konfigurasi untuk browser. Hanya publishable key, bukan secret key.
router.get('/api/config', (c) => c.json({ clerkPublishableKey: config.clerk.publishableKey }));

export default router;
