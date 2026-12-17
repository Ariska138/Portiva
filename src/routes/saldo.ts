// Saldo per akun dan token saldo. Setiap akun melihat saldonya sendiri; developer mengelola akun lain.
import { Hono } from 'hono';
import {
  adjustBalance, createToken, disableToken, getBalance, getBilling, listAccounts, listEntries, listRedemptions,
  listTokens, redeemToken, revealToken,
} from '../saldo.js';
import { requireDeveloper } from '../http.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/saldo', async (c) => {
  const balance = await getBalance(c.get('user'));
  return c.json({ balance, entries: await listEntries(c.get('user')), billing: await getBilling(c.get('user')) });
});

router.post('/api/saldo/redeem', async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await redeemToken(c.get('user'), body.code));
});

router.get('/api/saldo/accounts', requireDeveloper, async (c) => {
  return c.json({ items: await listAccounts() });
});

router.get('/api/saldo/accounts/:username/entries', requireDeveloper, async (c) => {
  return c.json({ items: await listEntries(String(c.req.param('username')).toLowerCase()) });
});

router.post('/api/saldo/accounts/:username/adjust', requireDeveloper, async (c) => {
  const body = c.get('body') ?? {};
  const username = String(c.req.param('username')).toLowerCase();
  const result = await adjustBalance({ username, amount: body.amount, note: body.note, actor: c.get('user') });
  return c.json(result);
});

router.get('/api/saldo/tokens', requireDeveloper, async (c) => {
  return c.json({ items: await listTokens() });
});

router.post('/api/saldo/tokens', requireDeveloper, async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await createToken({
    amount: body.amount,
    note: body.note,
    maxUses: body.maxUses === undefined ? 1 : Number(body.maxUses),
    expiresAt: body.expiresAt || null,
    actor: c.get('user'),
  }), 201);
});

router.post('/api/saldo/tokens/:id/reveal', requireDeveloper, async (c) => {
  return c.json(await revealToken({ id: Number(c.req.param('id')), actor: c.get('user') }));
});

router.post('/api/saldo/tokens/:id/disable', requireDeveloper, async (c) => {
  return c.json(await disableToken({ id: Number(c.req.param('id')), actor: c.get('user') }));
});

router.get('/api/saldo/tokens/:id/redemptions', requireDeveloper, async (c) => {
  return c.json({ items: await listRedemptions(Number(c.req.param('id'))) });
});

export default router;
