// Pencatatan pengeluaran operasional (VPS, domain, lainnya) dan analisa titik impas terhadap tarif saldo.
// Hanya developer yang memakai modul ini. Semua nilai akhir dihitung dalam rupiah per tahun.
import { meta, PortalError } from './db.js';

// Tarif usulan per jam per project (lihat analisa harga). Diubah di sini jika tarif berubah.
const MB = 1024 * 1024;
export const TARIFF_PER_HOUR = [
  { label: '50 MB', bytes: 50 * MB, rate: 7 },
  { label: '125 MB', bytes: 125 * MB, rate: 35 },
  { label: '256 MB', bytes: 256 * MB, rate: 69 },
  { label: '512 MB', bytes: 512 * MB, rate: 139 },
  { label: '1 GB', bytes: 1024 * MB, rate: 278 },
] as const;
export const HOURS_PER_MONTH = 720;
const CATEGORIES = ['vps', 'domain', 'lainnya'];
const PERIODS = ['year', 'month', 'once'];
const CURRENCIES = ['IDR', 'USD'];

export type ExpenseCategory = (typeof CATEGORIES)[number];
export type ExpensePeriod = (typeof PERIODS)[number];
export type ExpenseCurrency = (typeof CURRENCIES)[number];

export interface ExpenseInput {
  name: string;
  category: ExpenseCategory;
  amount: number;
  currency: ExpenseCurrency;
  fxRate: number;
  taxPct: number;
  period: ExpensePeriod;
  note: string;
}

export interface Expense {
  id: number;
  name: string;
  category: ExpenseCategory;
  amount: number;
  currency: ExpenseCurrency;
  fxRate: number;
  taxPct: number;
  period: ExpensePeriod;
  note: string;
  createdBy: string;
  createdAt: Date;
  annualIdr: number;
  onceIdr: number;
}

export async function ensureExpenseSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_expenses (
      id          bigserial PRIMARY KEY,
      name        text NOT NULL,
      category    text NOT NULL CHECK (category IN ('vps', 'domain', 'lainnya')),
      amount      numeric(18, 2) NOT NULL CHECK (amount > 0),
      currency    text NOT NULL CHECK (currency IN ('IDR', 'USD')),
      fx_rate     numeric(12, 2) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
      tax_pct     numeric(5, 2) NOT NULL DEFAULT 0 CHECK (tax_pct >= 0 AND tax_pct <= 100),
      period      text NOT NULL CHECK (period IN ('year', 'month', 'once')),
      note        text NOT NULL DEFAULT '',
      created_by  text NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    )`);
}

const num = (v: unknown): number => (v === undefined || v === null || v === '' ? NaN : Number(v));

function validate(body: any): ExpenseInput {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 100) throw new PortalError(400, 'Nama pengeluaran wajib diisi (2 sampai 100 karakter).');
  if (!CATEGORIES.includes(body.category)) throw new PortalError(400, 'Kategori tidak dikenal.');
  if (!CURRENCIES.includes(body.currency)) throw new PortalError(400, 'Mata uang harus IDR atau USD.');
  if (!PERIODS.includes(body.period)) throw new PortalError(400, 'Periode harus year, month, atau once.');
  const amount = num(body.amount);
  if (!(amount > 0) || amount > 1e12) throw new PortalError(400, 'Nominal harus lebih dari nol.');
  const fxRate = body.currency === 'USD' ? num(body.fxRate) : 1;
  if (!(fxRate > 0) || fxRate > 1e9) throw new PortalError(400, 'Kurs USD ke IDR harus lebih dari nol.');
  const tax = body.taxPct === undefined || body.taxPct === '' ? 0 : num(body.taxPct);
  if (!(tax >= 0 && tax <= 100)) throw new PortalError(400, 'PPN harus antara 0 dan 100 persen.');
  return {
    name,
    category: body.category,
    amount,
    currency: body.currency,
    fxRate,
    taxPct: tax,
    period: body.period,
    note: typeof body.note === 'string' ? body.note.trim().slice(0, 300) : '',
  };
}

export async function createExpense(body: unknown, actor: string): Promise<{ id: number }> {
  const e = validate(body);
  const { rows } = await meta.query(
    `INSERT INTO portal_expenses (name, category, amount, currency, fx_rate, tax_pct, period, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [e.name, e.category, e.amount, e.currency, e.fxRate, e.taxPct, e.period, e.note, actor],
  );
  return { id: rows[0].id };
}

export async function deleteExpense(id: string | number): Promise<{ deleted: true }> {
  const { rowCount } = await meta.query('DELETE FROM portal_expenses WHERE id = $1', [id]);
  if (!rowCount) throw new PortalError(404, 'Pengeluaran tidak ditemukan.');
  return { deleted: true };
}

// Nilai dalam rupiah. Pajak dihitung dari nominal, lalu dikonversi kurs bila USD.
export function idrAmount(e: Pick<Expense, 'amount' | 'taxPct' | 'fxRate'>): number {
  return e.amount * (1 + e.taxPct / 100) * e.fxRate;
}

export interface ExpenseSummary {
  items: Expense[];
  totals: { annualIdr: number; monthlyIdr: number; onceIdr: number };
  byCategory: Record<string, number>;
  breakEven: Array<{ label: string; rate: number; revenuePerProjectMonthly: number; projectsNeeded: number }>;
  assumptions: { hoursPerMonth: number; tariff: typeof TARIFF_PER_HOUR };
}

export async function getExpenseSummary(): Promise<ExpenseSummary> {
  const { rows } = await meta.query(
    `SELECT id, name, category, amount, currency, fx_rate, tax_pct, period, note, created_by, created_at
     FROM portal_expenses ORDER BY id`,
  );
  const items: Expense[] = rows.map((r: any) => {
    const e = {
      id: r.id,
      name: r.name,
      category: r.category,
      amount: Number(r.amount),
      currency: r.currency,
      fxRate: Number(r.fx_rate),
      taxPct: Number(r.tax_pct),
      period: r.period,
      note: r.note,
      createdBy: r.created_by,
      createdAt: r.created_at,
      annualIdr: 0,
      onceIdr: 0,
    };
    const base = idrAmount(e);
    e.annualIdr = e.period === 'year' ? base : e.period === 'month' ? base * 12 : 0;
    e.onceIdr = e.period === 'once' ? base : 0;
    return e;
  });

  const annual = items.reduce((s, e) => s + e.annualIdr, 0);
  const monthly = annual / 12;
  const once = items.reduce((s, e) => s + e.onceIdr, 0);
  // Berapa project yang harus berjalan penuh (720 jam) per bulan agar biaya bulanan tertutup.
  const breakEven = TARIFF_PER_HOUR.map((t) => {
    const revenuePerProject = t.rate * HOURS_PER_MONTH;
    return {
      label: t.label,
      rate: t.rate,
      revenuePerProjectMonthly: revenuePerProject,
      projectsNeeded: monthly > 0 ? Math.ceil(monthly / revenuePerProject) : 0,
    };
  });
  const byCategory: Record<string, number> = {};
  for (const e of items) byCategory[e.category] = (byCategory[e.category] ?? 0) + e.annualIdr;

  return {
    items,
    totals: { annualIdr: Math.round(annual), monthlyIdr: Math.round(monthly), onceIdr: Math.round(once) },
    byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, Math.round(v)])),
    breakEven,
    assumptions: { hoursPerMonth: HOURS_PER_MONTH, tariff: TARIFF_PER_HOUR },
  };
}
