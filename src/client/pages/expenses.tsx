import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { ExpenseRow, ExpensesState } from '../../shared/dto';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorText, H3, Hint, Input, ScrollCard, Select, thCls, tdCls, numCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { rupiah } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useExpenses } from '../lib/queries';

const CATEGORY: Record<string, string> = { vps: 'VPS', domain: 'Domain', lainnya: 'Lainnya' };
const PERIOD: Record<string, string> = { year: 'per tahun', month: 'per bulan', once: 'sekali' };

const invalidateExpenses = () => void queryClient.invalidateQueries({ queryKey: queryKeys.expenses });

function ExpenseForm() {
  const toast = useToast();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('vps');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'IDR' | 'USD'>('USD');
  const [fxRate, setFxRate] = useState('16000');
  const [taxPct, setTaxPct] = useState('0');
  const [period, setPeriod] = useState('year');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      api('/api/expenses', {
        method: 'POST',
        body: {
          name,
          category,
          amount: Number(amount),
          currency,
          fxRate: Number(fxRate),
          taxPct: Number(taxPct || 0),
          period,
          note,
        },
      }),
    onSuccess: () => {
      toast('Pengeluaran dicatat');
      setName('');
      setAmount('');
      setNote('');
      setError(null);
      invalidateExpenses();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    createMut.mutate();
  };

  const label = 'grid gap-1 text-xs text-muted';
  return (
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={onSubmit}>
      <label className={label}>
        Nama
        <Input placeholder="mis. VPS Ubuntu 24.04" maxLength={100} required value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className={label}>
        Kategori
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          {Object.entries(CATEGORY).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </Select>
      </label>
      <label className={label}>
        Nominal
        <Input type="number" step="any" min={0} placeholder="nominal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className={label}>
        Mata uang
        <Select value={currency} onChange={(e) => setCurrency(e.target.value as 'IDR' | 'USD')}>
          <option value="USD">USD</option>
          <option value="IDR">IDR</option>
        </Select>
      </label>
      {currency === 'USD' && (
        <label className={label}>
          Kurs USD→IDR
          <Input type="number" step="any" min={1} value={fxRate} onChange={(e) => setFxRate(e.target.value)} />
        </label>
      )}
      <label className={label}>
        PPN %
        <Input type="number" step="any" min={0} max={100} value={taxPct} onChange={(e) => setTaxPct(e.target.value)} />
      </label>
      <label className={label}>
        Periode
        <Select value={period} onChange={(e) => setPeriod(e.target.value)}>
          {Object.entries(PERIOD).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </Select>
      </label>
      <label className={`${label} sm:col-span-2 lg:col-span-3`}>
        Catatan
        <Input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="flex items-end">
        <Button type="submit" disabled={createMut.isPending}>
          Catat pengeluaran
        </Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </form>
  );
}

function ExpenseRowView({ e }: { e: ExpenseRow }) {
  const toast = useToast();
  const delMut = useMutation({
    mutationFn: () => api(`/api/expenses/${e.id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateExpenses(),
    onError: (err) => toast(messageOf(err)),
  });
  return (
    <tr>
      <td className={tdCls}>{e.name}</td>
      <td className={tdCls}>{CATEGORY[e.category] ?? e.category}</td>
      <td className={`${tdCls} ${numCls} text-right`}>
        {`${e.currency === 'USD' ? '$' + e.amount : rupiah(e.amount)}${e.taxPct ? ` + PPN ${e.taxPct}%` : ''}`}
      </td>
      <td className={tdCls}>{PERIOD[e.period]}</td>
      <td className={`${tdCls} ${numCls} text-right`}>{rupiah(e.period === 'once' ? e.onceIdr : e.annualIdr)}</td>
      <td className={tdCls}>
        <Button
          variant="danger"
          size="sm"
          disabled={delMut.isPending}
          onClick={() => {
            if (window.confirm(`Hapus pengeluaran "${e.name}"?`)) delMut.mutate();
          }}
        >
          Hapus
        </Button>
      </td>
    </tr>
  );
}

// Tab Pengeluaran di halaman Keuangan: catat, daftar, dan ringkasan biaya per tahun.
export function ExpensesTab() {
  const expenses = useExpenses(true);
  const data = expenses.data;

  return (
    <div className="grid gap-6">
      {expenses.isError && <ErrorText>{messageOf(expenses.error)}</ErrorText>}

      {data && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[
            { label: 'Biaya per tahun', value: data.totals.annualIdr, sub: 'VPS, domain, dan lainnya' },
            { label: 'Biaya per bulan', value: data.totals.monthlyIdr, sub: 'rata-rata' },
            { label: 'Sekali bayar', value: data.totals.onceIdr, sub: 'tidak berulang' },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-line bg-panel p-4">
              <div className="text-xs uppercase tracking-wide text-muted">{s.label}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{rupiah(s.value)}</div>
              <div className="mt-1 text-xs text-muted">{s.sub}</div>
            </div>
          ))}
        </div>
      )}

      <Card>
        <H3>Catat pengeluaran</H3>
        <ExpenseForm />
      </Card>

      <ScrollCard>
        <H3>Daftar pengeluaran</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Nama', 'Kategori', 'Nominal', 'Periode', 'Setahun', ''].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data?.items.length ? (
              data.items.map((e) => <ExpenseRowView key={e.id} e={e} />)
            ) : data ? (
              <Empty colSpan={6}>Belum ada pengeluaran dicatat.</Empty>
            ) : null}
          </tbody>
        </table>
      </ScrollCard>

    </div>
  );
}

// Titik impas: berapa project yang harus berjalan penuh agar biaya bulanan tertutup. Dipakai di Ringkasan Keuangan.
export function BreakEvenCard({ data }: { data: ExpensesState }) {
  return (
    <ScrollCard>
          <H3>Titik impas</H3>
          <Hint>
            {`Berapa project yang harus berjalan penuh (${data.assumptions.hoursPerMonth} jam per bulan) agar biaya bulanan tertutup, sesuai tarif usulan.`}
          </Hint>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {['Storage', 'Tarif', 'Pendapatan per project/bulan', 'Project dibutuhkan'].map((t) => (
                  <th key={t} className={thCls}>
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.breakEven.map((b) => (
                <tr key={b.label}>
                  <td className={tdCls}>{b.label}</td>
                  <td className={`${tdCls} ${numCls} text-right`}>{`${rupiah(b.rate)}/jam`}</td>
                  <td className={`${tdCls} ${numCls} text-right`}>{rupiah(b.revenuePerProjectMonthly)}</td>
                  <td className={`${tdCls} ${numCls} text-right`}>{b.projectsNeeded}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Hint>
            Angka ini belum memperhitungkan pendapatan nyata: pemotongan saldo per jam belum berjalan. Kurs dan PPN diisi
            per pengeluaran.
          </Hint>
    </ScrollCard>
  );
}
