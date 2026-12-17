// Pengeluaran operasional dan analisa titik impas. Hanya developer.
import { Hono } from 'hono';
import { createExpense, deleteExpense, getExpenseSummary } from '../expenses.js';
import { requireDeveloper } from '../http.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

router.get('/api/expenses', requireDeveloper, async (c) => {
  return c.json(await getExpenseSummary());
});

router.post('/api/expenses', requireDeveloper, async (c) => {
  return c.json(await createExpense(c.get('body') ?? {}, c.get('user')), 201);
});

router.delete('/api/expenses/:id', requireDeveloper, async (c) => {
  return c.json(await deleteExpense(Number(c.req.param('id'))));
});

export default router;
