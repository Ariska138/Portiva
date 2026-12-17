// Keuangan (pemasukan, pengeluaran, saldo bersih). Hanya developer.
import { Hono } from 'hono';
import { createIncome, deleteIncome, getFinanceYear } from '../finance.js';
import { requireDeveloper } from '../http.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/finance', requireDeveloper, async (c) => {
  return c.json(await getFinanceYear(c.req.query('year')));
});

router.post('/api/finance/income', requireDeveloper, async (c) => {
  return c.json(await createIncome(c.get('body') ?? {}, c.get('user')), 201);
});

router.delete('/api/finance/income/:id', requireDeveloper, async (c) => {
  return c.json(await deleteIncome(Number(c.req.param('id'))));
});

export default router;
