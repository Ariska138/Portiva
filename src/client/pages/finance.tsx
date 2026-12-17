import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { ExpensesState, FinanceState } from '../../shared/dto';
import { TabBar } from '../components/tabs';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorText, H3, Hint, Input, PageTitle, ScrollCard, Select, thCls, tdCls, numCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { dt, rupiah } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useExpenses, useFinance } from '../lib/queries';
import { BreakEvenCard, ExpensesTab } from './expenses';

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

type Tab = 'ringkasan' | 'pemasukan' | 'pengeluaran';
const TABS: { id: Tab; label: string }[] = [
  { id: 'ringkasan', label: 'Ringkasan' },
  { id: 'pemasukan', label: 'Pemasukan' },
  { id: 'pengeluaran', label: 'Pengeluaran' },
];

const invalidateFinance = () => void queryClient.invalidateQueries({ queryKey: queryKeys.finance });

function StatCard({ label, value, sub, cls = '' }: { label: string; value: number; sub: string; cls?: string }) {
  return (
    <div className="rounded-xl border border-line bg-panel p-4">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${cls}`}>{rupiah(value)}</div>
      <div className="mt-1 text-xs text-muted">{sub}</div>
    </div>
  );
}

// Ringkasan tahun terpilih: total, tabel per bulan, dan titik impas.
function Ringkasan({ data, expenses }: { data: FinanceState; expenses: ExpensesState | undefined }) {
  const { totals, months } = data;
  return (
    <div className="grid gap-6">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard label={`Pemasukan ${data.year}`} value={totals.income} sub="top-up dibayar + pemasukan lain" cls="text-ok" />
        <StatCard label={`Pengeluaran ${data.year}`} value={totals.expense} sub="VPS, domain, dan lainnya" cls="text-crit" />
        <StatCard
          label="Saldo bersih"
          value={totals.net}
          sub="pemasukan dikurangi pengeluaran"
          cls={totals.net >= 0 ? 'text-ok' : 'text-crit'}
        />
      </div>

      <ScrollCard>
        <H3>Per bulan</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Bulan', 'Top-up', 'Pemasukan lain', 'Pemakaian saldo', 'Pengeluaran', 'Saldo bersih', 'Kumulatif'].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <td className={tdCls}>{MONTHS[m.month - 1]}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{rupiah(m.topupIncome)}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{rupiah(m.manualIncome)}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{rupiah(m.usageIncome)}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{rupiah(m.expense)}</td>
                <td className={`${tdCls} ${numCls} text-right ${m.net >= 0 ? 'text-ok' : 'text-crit'}`}>{rupiah(m.net)}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{rupiah(m.cumulative)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <Hint>
          Pengeluaran "per tahun" dibagi 12 dan dihitung sejak bulan pencatatan. "Sekali" dihitung di bulan pencatatannya.
          Pemakaian per jam belum dihitung sebagai pemasukan, karena pemotongan saldo per jam belum berjalan.
        </Hint>
      </ScrollCard>

      {expenses && <BreakEvenCard data={expenses} />}
    </div>
  );
}

function IncomeForm() {
  const toast = useToast();
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mut = useMutation({
    mutationFn: () =>
      api('/api/finance/income', { method: 'POST', body: { name, amount: Number(amount), occurredOn: date, note } }),
    onSuccess: () => {
      toast('Pemasukan dicatat');
      setName('');
      setAmount('');
      setNote('');
      setError(null);
      invalidateFinance();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    mut.mutate();
  };

  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={onSubmit}>
      <label className="grid gap-1 text-sm">
        Nama pemasukan
        <Input value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} placeholder="mis. transfer langsung" />
      </label>
      <label className="grid gap-1 text-sm">
        Nominal (Rp)
        <Input type="number" min={1} step={1} value={amount} required onChange={(e) => setAmount(e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">
        Tanggal
        <Input type="date" value={date} required onChange={(e) => setDate(e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">
        Catatan
        <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="sm:col-span-2 flex justify-end">
        <Button type="submit" disabled={mut.isPending}>
          Catat pemasukan
        </Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </form>
  );
}

function IncomeList({ data }: { data: FinanceState }) {
  const toast = useToast();
  const delMut = useMutation({
    mutationFn: (id: number) => api(`/api/finance/income/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Pemasukan dihapus');
      invalidateFinance();
    },
    onError: (err) => toast(messageOf(err)),
  });

  return (
    <ScrollCard>
      <H3>Pemasukan {data.year}</H3>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {['Tanggal', 'Keterangan', 'Sumber', 'Nominal', ''].map((t) => (
              <th key={t} className={thCls}>
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.items.length ? (
            data.items.map((it) => (
              <tr key={`${it.kind}-${it.id}`}>
                <td className={`${tdCls} text-muted`}>{it.kind === 'topup' ? dt(it.date) : it.date}</td>
                <td className={tdCls}>
                  {it.label}
                  {it.note && <span className="block text-xs text-muted">{it.note}</span>}
                </td>
                <td className={tdCls}>{it.kind === 'topup' ? 'Top-up' : 'Manual'}</td>
                <td className={`${tdCls} ${numCls} text-right text-ok`}>{rupiah(it.amount)}</td>
                <td className={tdCls}>
                  {it.kind === 'manual' && (
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={delMut.isPending}
                      onClick={() => {
                        if (window.confirm(`Hapus pemasukan "${it.label}"?`)) delMut.mutate(it.id);
                      }}
                    >
                      Hapus
                    </Button>
                  )}
                </td>
              </tr>
            ))
          ) : (
            <Empty colSpan={5}>Belum ada pemasukan di tahun ini.</Empty>
          )}
        </tbody>
      </table>
    </ScrollCard>
  );
}

export default function FinancePage() {
  const [tab, setTab] = useState<Tab>('ringkasan');
  const [year, setYear] = useState<number | undefined>(undefined);
  const finance = useFinance(year);
  const expenses = useExpenses(tab === 'ringkasan');
  const data = finance.data;

  return (
    <div className="grid gap-6">
      <PageTitle title="Keuangan">
        {data && (
          <Select value={String(data.year)} onChange={(e) => setYear(Number(e.target.value))} aria-label="Tahun">
            {data.years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        )}
      </PageTitle>

      <TabBar tabs={TABS} value={tab} onChange={setTab} />

      {finance.isError && <ErrorText>{messageOf(finance.error)}</ErrorText>}

      {tab === 'ringkasan' && data && <Ringkasan data={data} expenses={expenses.data} />}
      {tab === 'pemasukan' && data && (
        <div className="grid gap-6">
          <Card>
            <H3>Catat pemasukan lain</H3>
            <Hint>Untuk pemasukan di luar top-up portal, misalnya transfer langsung. Top-up yang sudah dibayar masuk otomatis.</Hint>
            <IncomeForm />
          </Card>
          <IncomeList data={data} />
        </div>
      )}
      {tab === 'pengeluaran' && <ExpensesTab />}
    </div>
  );
}
