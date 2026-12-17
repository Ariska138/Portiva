// Keuangan: pemasukan (top-up yang sudah dibayar + pemasukan manual), pengeluaran (portal_expenses),
// dan saldo bersih per bulan. Hanya developer (lihat routes/finance.ts).
//
// Aturan perhitungan (UTC, satu tahun kalender):
// - Top-up: nominal yang ditransfer (payable_amount, termasuk kode unik), dihitung di bulan paid_at.
// - Pengeluaran "month": dihitung tiap bulan sejak bulan pencatatan.
// - Pengeluaran "year": dibagi 12, dihitung tiap bulan sejak bulan pencatatan.
// - Pengeluaran "once": dihitung di bulan pencatatan saja.
// - Token saldo dan penyesuaian tidak dihitung sebagai pemasukan (tidak ada uang masuk).
// - Pemakaian per jam: tagihan saldo (kind 'charge') dihitung sebagai pemasukan di bulan terjadinya.
import { PortalError, meta } from './db.js';
import { idrAmount } from './expenses.js';

const MAX_INCOME = 1_000_000_000_000; // batas wajar satu pemasukan manual (Rp 1 triliun)
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function ensureFinanceSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_income (
      id          bigserial PRIMARY KEY,
      name        text NOT NULL,
      amount      bigint NOT NULL CHECK (amount > 0),
      note        text NOT NULL DEFAULT '',
      occurred_on date NOT NULL,
      created_by  text NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    )`);
}

export interface IncomeInput {
  name: string;
  amount: number;
  occurredOn: string;
  note: string;
}

function validateIncome(body: unknown): IncomeInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length < 1 || name.length > 100) throw new PortalError(400, 'Nama pemasukan wajib diisi (maks 100 karakter).');
  const amount = Number(b.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_INCOME) {
    throw new PortalError(400, 'Nominal pemasukan harus bilangan bulat positif.');
  }
  const occurredOn = typeof b.occurredOn === 'string' ? b.occurredOn : '';
  if (!DATE_RE.test(occurredOn) || Number.isNaN(Date.parse(occurredOn))) {
    throw new PortalError(400, 'Tanggal pemasukan tidak valid (format YYYY-MM-DD).');
  }
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
  return { name, amount, occurredOn, note };
}

export async function createIncome(body: unknown, actor: string): Promise<{ id: number }> {
  const i = validateIncome(body);
  const { rows } = await meta.query(
    `INSERT INTO portal_income (name, amount, note, occurred_on, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [i.name, i.amount, i.note, i.occurredOn, actor],
  );
  return { id: Number(rows[0].id) };
}

export async function deleteIncome(id: number): Promise<{ deleted: true }> {
  const { rowCount } = await meta.query('DELETE FROM portal_income WHERE id = $1', [id]);
  if (!rowCount) throw new PortalError(404, 'Pemasukan tidak ditemukan.');
  return { deleted: true };
}

export interface MonthRow {
  month: number; // 1..12
  topupIncome: number;
  manualIncome: number;
  usageIncome: number;
  income: number;
  expense: number;
  net: number;
  cumulative: number; // saldo bersih kumulatif sejak 1 Januari tahun ini
}

export interface IncomeItem {
  kind: 'topup' | 'manual';
  id: number;
  date: string; // ISO timestamp (topup) atau YYYY-MM-DD (manual)
  label: string;
  amount: number;
  note: string;
}

export async function getFinanceYear(yearInput: unknown) {
  const year = Number(yearInput ?? new Date().getUTCFullYear());
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new PortalError(400, 'Tahun tidak valid.');
  const start = new Date(Date.UTC(year, 0, 1));
  const end = new Date(Date.UTC(year + 1, 0, 1));
  const startDate = `${year}-01-01`;
  const endDate = `${year + 1}-01-01`;

  const [topups, manual, usage, expenses, firstRow] = await Promise.all([
    meta.query(
      `SELECT id, username, payable_amount, paid_at FROM portal_topups
       WHERE status = 'paid' AND paid_at >= $1 AND paid_at < $2 ORDER BY paid_at DESC`,
      [start, end],
    ),
    meta.query(
      `SELECT id, name, amount, note, to_char(occurred_on, 'YYYY-MM-DD') AS occurred_on FROM portal_income
       WHERE occurred_on >= $1 AND occurred_on < $2 ORDER BY occurred_on DESC, id DESC`,
      [startDate, endDate],
    ),
    meta.query(
      `SELECT created_at, amount FROM portal_saldo_entries
       WHERE kind = 'charge' AND created_at >= $1 AND created_at < $2`,
      [start, end],
    ),
    meta.query(
      `SELECT amount, currency, fx_rate, tax_pct, period, created_at FROM portal_expenses`,
    ),
    meta.query(
      `SELECT LEAST(
         (SELECT min(paid_at) FROM portal_topups WHERE status = 'paid'),
         (SELECT min(created_at) FROM portal_expenses),
         (SELECT min(occurred_on)::timestamptz FROM portal_income)
       ) AS first_at`,
    ),
  ]);

  const months: MonthRow[] = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    topupIncome: 0,
    manualIncome: 0,
    usageIncome: 0,
    income: 0,
    expense: 0,
    net: 0,
    cumulative: 0,
  }));

  for (const t of topups.rows) {
    const m = new Date(t.paid_at).getUTCMonth();
    months[m].topupIncome += Number(t.payable_amount);
  }
  for (const u of usage.rows) {
    const m = new Date(u.created_at).getUTCMonth();
    months[m].usageIncome += -Number(u.amount);
  }
  for (const r of manual.rows) {
    const m = Number(String(r.occurred_on).slice(5, 7)) - 1;
    months[m].manualIncome += Number(r.amount);
  }

  for (const e of expenses.rows) {
    const created = new Date(e.created_at);
    const idr = idrAmount({ amount: Number(e.amount), taxPct: Number(e.tax_pct), fxRate: Number(e.fx_rate) });
    for (const row of months) {
      const monthStart = Date.UTC(year, row.month - 1, 1);
      const monthEnd = Date.UTC(year, row.month, 1);
      if (e.period === 'once') {
        if (created.getTime() >= monthStart && created.getTime() < monthEnd) row.expense += idr;
      } else if (created.getTime() < monthEnd) {
        row.expense += e.period === 'year' ? idr / 12 : idr;
      }
    }
  }

  let running = 0;
  for (const row of months) {
    row.topupIncome = Math.round(row.topupIncome);
    row.manualIncome = Math.round(row.manualIncome);
    row.usageIncome = Math.round(row.usageIncome);
    row.expense = Math.round(row.expense);
    row.income = row.topupIncome + row.manualIncome + row.usageIncome;
    row.net = row.income - row.expense;
    running += row.net;
    row.cumulative = running;
  }

  const totals = months.reduce(
    (t, m) => ({ income: t.income + m.income, expense: t.expense + m.expense, net: t.net + m.net }),
    { income: 0, expense: 0, net: 0 },
  );

  const items: IncomeItem[] = [
    ...topups.rows.map((t) => ({
      kind: 'topup' as const,
      id: Number(t.id),
      date: new Date(t.paid_at).toISOString(),
      label: `Top-up #${t.id} · ${t.username}`,
      amount: Number(t.payable_amount),
      note: '',
    })),
    ...manual.rows.map((r) => ({
      kind: 'manual' as const,
      id: Number(r.id),
      date: r.occurred_on,
      label: r.name,
      amount: Number(r.amount),
      note: r.note,
    })),
  ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const firstYear = firstRow.rows[0]?.first_at ? new Date(firstRow.rows[0].first_at).getUTCFullYear() : year;
  const lastYear = Math.max(year, new Date().getUTCFullYear());
  const years: number[] = [];
  for (let y = Math.min(firstYear, year); y <= lastYear; y++) years.push(y);

  return { year, years, months, totals: { income: totals.income, expense: totals.expense, net: totals.net }, items };
}
