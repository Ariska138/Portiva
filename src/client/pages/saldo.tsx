import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { PaymentSettings, SaldoBilling, Topup, TopupAccount, TopupBank, TopupStatus } from '../../shared/dto';
import { Modal } from '../components/modal';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorText, H3, Hint, Input, PageTitle, ScrollCard, Select, thCls, tdCls, numCls } from '../components/ui';
import { useAuthedBlobUrl } from '../lib/blob';
import { openSnapPayment } from '../lib/midtrans';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { dt, rupiah } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useMe, usePaymentMethod, usePendingTopups, useSaldo, useSaldoTokens, useDeveloperSaldo, useTopupInfo, useTopups } from '../lib/queries';
import { AccountsSection, BankSection, PaymentMethodSection, PendingTopupsSection, QrisSection, TokensSection } from './saldo-dev';

const KIND_TEXT: Record<string, string> = { token: 'Token', adjust: 'Penyesuaian', charge: 'Pemakaian', topup: 'Top-up' };
const TOPUP_STATUS: Record<TopupStatus, string> = {
  pending: 'Menunggu pembayaran',
  paid: 'Dibayar',
  expired: 'Kedaluwarsa',
  cancelled: 'Dibatalkan',
};
const TOPUP_AMOUNTS = [50000, 100000, 250000, 500000, 1000000];

// Tab developer. "saya" adalah tampilan saldo milik akun sendiri (sama dengan tampilan user biasa).
type Tab = 'saya' | 'topup-masuk' | 'akun' | 'token' | 'rekening';
const DEV_TABS: { id: Tab; label: string }[] = [
  { id: 'saya', label: 'Saldo saya' },
  { id: 'topup-masuk', label: 'Top-up masuk' },
  { id: 'akun', label: 'Akun' },
  { id: 'token', label: 'Token' },
  { id: 'rekening', label: 'Rekening & QRIS' },
];

const invalidate = (keys: readonly (readonly unknown[])[]) => {
  for (const k of keys) void queryClient.invalidateQueries({ queryKey: k });
};

function BankInfo({ account, amount }: { account: TopupAccount; amount?: number }) {
  return (
    <div className="grid gap-1 rounded-lg border border-line bg-bg p-3 font-mono text-sm">
      <div>{`${account.bankName}: ${account.accountNumber}`}</div>
      <div>{`a.n. ${account.accountName}`}</div>
      {amount !== undefined && <div>{`Nominal: ${rupiah(amount)}`}</div>}
    </div>
  );
}

interface CreatedTopup {
  id: number;
  payableAmount: number;
  baseAmount: number;
  snapToken?: string;
  // Rekening yang dipilih saat permintaan dibuat (manual).
  account?: TopupAccount;
}

// Isi popup top-up. Metode manual: pilih nominal, transfer ke rekening sesuai kode unik.
// Metode otomatis (Midtrans): pilih nominal, lalu bayar lewat popup Snap. Saldo masuk setelah pembayaran terverifikasi.
function TopupBody({ items, bank, payment }: { items: Topup[]; bank: TopupBank | null; payment: PaymentSettings }) {
  const toast = useToast();
  const [amount, setAmount] = useState(String(TOPUP_AMOUNTS[0]));
  const [created, setCreated] = useState<CreatedTopup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const accounts = bank?.accounts ?? [];
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const automatic = payment.method === 'midtrans';
  const ready = automatic ? payment.midtransReady : Boolean(bank?.configured && account);
  const qris = useAuthedBlobUrl(created && !automatic ? '/api/qris' : null);

  const payWith = (topupId: number, snapToken: string) => {
    setError(null);
    openSnapPayment(
      { topupId, snapToken, clientKey: payment.clientKey, scriptUrl: payment.scriptUrl },
      () => invalidate([queryKeys.topups, queryKeys.saldo]),
    ).catch((err) => toast(messageOf(err)));
  };

  const createMut = useMutation({
    mutationFn: () =>
      api<CreatedTopup>('/api/topups', {
        method: 'POST',
        body: { amount: Number(amount), bankId: automatic ? undefined : account?.id },
      }),
    onSuccess: (t) => {
      setError(null);
      invalidate([queryKeys.topups, queryKeys.saldo]);
      if (automatic && t.snapToken) {
        payWith(t.id, t.snapToken);
        return;
      }
      setCreated({ ...t, account });
    },
    onError: (err) => setError(messageOf(err)),
  });

  const payMut = useMutation({
    mutationFn: (id: number) => api<{ snapToken: string }>(`/api/topups/${id}/pay`, { method: 'POST' }),
    onSuccess: (r, id) => payWith(id, r.snapToken),
    onError: (err) => toast(messageOf(err)),
  });

  const cancelMut = useMutation({
    mutationFn: (id: number) => api(`/api/topups/${id}/cancel`, { method: 'POST' }),
    onSuccess: () => {
      toast('Permintaan top-up dibatalkan');
      invalidate([queryKeys.topups]);
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    createMut.mutate();
  };

  return (
    <div className="grid gap-4">
      {automatic ? (
        <Hint>
          Bayar lewat Midtrans (QRIS, transfer virtual account, atau e-wallet). Saldo masuk otomatis setelah pembayaran diterima.
        </Hint>
      ) : (
        <>
          <Hint>Pilih nominal, lalu transfer tepat sesuai nominal bayar. Saldo masuk setelah tim Finlup mengonfirmasi transfer.</Hint>
          {accounts.length > 1 && (
            <label className="grid gap-1 text-sm">
              <span className="text-muted">Transfer ke rekening</span>
              <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {`${a.bankName} · ${a.accountNumber}`}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {account && <BankInfo account={account} />}
        </>
      )}
      <form className="flex flex-wrap gap-2" onSubmit={onSubmit}>
        <Select value={amount} onChange={(e) => setAmount(e.target.value)}>
          {TOPUP_AMOUNTS.map((n) => (
            <option key={n} value={String(n)}>
              {rupiah(n)}
            </option>
          ))}
        </Select>
        <Button type="submit" disabled={!ready || createMut.isPending}>
          {automatic ? 'Bayar dengan Midtrans' : 'Buat permintaan top-up'}
        </Button>
      </form>
      {!ready && automatic && <ErrorText>Pembayaran otomatis belum tersedia. Hubungi tim Finlup.</ErrorText>}
      {error && <ErrorText>{error}</ErrorText>}
      {created && !automatic && created.account && (
        <div className="grid gap-3 rounded-lg border border-line bg-bg p-4 text-sm">
          <p>{`Transfer tepat ${rupiah(created.payableAmount)} untuk menambah saldo ${rupiah(created.baseAmount)}.`}</p>
          <p>Transfer tepat sesuai nominal berikut ke rekening:</p>
          <BankInfo account={created.account} amount={created.payableAmount} />
          <Hint>Tiga digit terakhir adalah kode unik pembayaran Anda. Jangan dibulatkan. Permintaan berlaku 24 jam.</Hint>
          {qris && <img src={qris} alt="QRIS pembayaran" className="max-h-72 w-fit rounded-lg bg-white p-2" />}
        </div>
      )}
      <div className="grid gap-2">
        <H3>Permintaan top-up</H3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {['Bayar', 'Saldo', 'Status', 'Waktu', ''].map((t) => (
                  <th key={t} className={thCls}>
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.length ? (
                items.map((t) => (
                  <tr key={t.id}>
                    <td className={`${tdCls} ${numCls} text-right`}>{rupiah(t.payableAmount)}</td>
                    <td className={`${tdCls} ${numCls} text-right`}>{rupiah(t.baseAmount)}</td>
                    <td className={tdCls}>{TOPUP_STATUS[t.status] ?? t.status}</td>
                    <td className={`${tdCls} text-muted`}>
                      {t.status === 'pending' ? `sampai ${dt(t.expiresAt)}` : dt(t.paidAt ?? t.createdAt)}
                    </td>
                    <td className={tdCls}>
                      {t.status === 'pending' && t.provider === 'midtrans' && (
                        <Button size="sm" disabled={payMut.isPending} onClick={() => payMut.mutate(t.id)}>
                          Bayar
                        </Button>
                      )}
                      {t.status === 'pending' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={cancelMut.isPending}
                          onClick={() => {
                            if (window.confirm('Batalkan permintaan top-up ini?')) cancelMut.mutate(t.id);
                          }}
                        >
                          Batalkan
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <Empty colSpan={5}>Belum ada permintaan top-up.</Empty>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// Isi popup tukar token: satu kolom kode, saldo bertambah bila kode valid.
function RedeemBody({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const redeemMut = useMutation({
    mutationFn: () => api<{ amount: number }>('/api/saldo/redeem', { method: 'POST', body: { code } }),
    onSuccess: (r) => {
      toast(`Saldo bertambah ${rupiah(r.amount)}`);
      invalidate([queryKeys.saldo]);
      onDone();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    redeemMut.mutate();
  };

  return (
    <form className="grid gap-3" onSubmit={onSubmit}>
      <Hint>Masukkan kode token dari tim Finlup. Setiap kode hanya bisa dipakai sekali.</Hint>
      <Input
        placeholder="XXXX-XXXX-XXXX-XXXX"
        maxLength={24}
        autoComplete="off"
        aria-label="Kode token"
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
      {error && <ErrorText>{error}</ErrorText>}
      <div className="flex justify-end">
        <Button type="submit" disabled={redeemMut.isPending || code.trim() === ''}>
          Tukar token
        </Button>
      </div>
    </form>
  );
}

// Teks tagihan per jam: tarif mengikuti paket tiap project, jumlah project aktif, dan perkiraan sisa jam dari saldo.
function billingText(b: SaldoBilling | undefined): string {
  if (!b) return ' ';
  const tarif = 'Tarif per jam mengikuti paket storage tiap project (50 MB–1 GB).';
  if (b.projectCount === 0 && b.pausedCount === 0) return `${tarif} Saldo dipotong per jam setelah project dibuat.`;
  const cost = `${b.projectCount} project aktif = ${rupiah(b.hourlyCost)} per jam.`;
  const paused = b.pausedCount > 0 ? ` ${b.pausedCount} project dijeda tidak ditagih.` : '';
  const left = b.hoursLeft === null ? '' : ` Saldo cukup sekitar ${b.hoursLeft} jam.`;
  return `${tarif} ${cost}${paused}${left}`;
}

// Tampilan saldo milik akun sendiri: saldo saat ini, tombol popup, dan riwayat saldo.
function MySaldo() {
  const saldo = useSaldo();
  const topups = useTopups();
  const bank = useTopupInfo();
  const payment = usePaymentMethod();
  const [popup, setPopup] = useState<'topup' | 'redeem' | null>(null);
  const topupReady = payment.data
    ? payment.data.method === 'midtrans' ? payment.data.midtransReady : Boolean(bank.data?.configured)
    : false;

  return (
    <div className="grid gap-6">
      <Card>
        <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="grid gap-1">
            <div className="text-xs uppercase tracking-wide text-muted">Saldo saat ini</div>
            <div className="text-3xl font-semibold tabular-nums">{saldo.data ? rupiah(saldo.data.balance) : '–'}</div>
            <Hint>{billingText(saldo.data?.billing)}</Hint>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setPopup('topup')} disabled={!topupReady}>
              Top-up
            </Button>
            <Button variant="ghost" onClick={() => setPopup('redeem')}>
              Tukar token
            </Button>
          </div>
        </div>
        {saldo.isError && <ErrorText>{messageOf(saldo.error)}</ErrorText>}
      </Card>

      <ScrollCard>
        <H3>Riwayat saldo</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Waktu', 'Jenis', 'Nominal', 'Saldo setelah', 'Catatan'].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {saldo.data?.entries.length ? (
              saldo.data.entries.map((x, i) => (
                <tr key={`${x.createdAt}-${i}`}>
                  <td className={`${tdCls} ${numCls}`}>{dt(x.createdAt)}</td>
                  <td className={tdCls}>{KIND_TEXT[x.kind] ?? x.kind}</td>
                  <td className={`${tdCls} ${numCls} text-right ${x.amount > 0 ? 'text-ok' : 'text-crit'}`}>
                    {(x.amount > 0 ? '+' : '') + rupiah(x.amount)}
                  </td>
                  <td className={`${tdCls} ${numCls} text-right`}>{rupiah(x.balanceAfter)}</td>
                  <td className={`${tdCls} text-muted`}>{x.note || '–'}</td>
                </tr>
              ))
            ) : saldo.data ? (
              <Empty colSpan={5}>Belum ada transaksi saldo.</Empty>
            ) : null}
          </tbody>
        </table>
      </ScrollCard>

      {popup === 'topup' && payment.data && topups.data && (
        <Modal title="Top-up saldo" onClose={() => setPopup(null)}>
          {() => <TopupBody items={topups.data.items} bank={bank.data ?? null} payment={payment.data} />}
        </Modal>
      )}
      {popup === 'redeem' && (
        <Modal title="Tukar token" onClose={() => setPopup(null)}>
          {(close) => <RedeemBody onDone={close} />}
        </Modal>
      )}
    </div>
  );
}

// Tab khusus developer. Isi tiap tab memakai komponen yang sudah ada di saldo-dev.tsx.
function DeveloperTabs({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <div className="flex flex-wrap gap-1 border-b border-line">
      {DEV_TABS.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onTab(t.id)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm ${
            tab === t.id ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text'
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export default function SaldoPage() {
  const me = useMe();
  const isDev = me.data?.role === 'developer';
  const [tab, setTab] = useState<Tab>('saya');
  const bank = useTopupInfo();
  const devAccounts = useDeveloperSaldo(isDev && tab === 'akun');
  const devTokens = useSaldoTokens(isDev && tab === 'token');
  const devPending = usePendingTopups(isDev && tab === 'topup-masuk');

  let body: ReactNode;
  if (!isDev || tab === 'saya') {
    body = <MySaldo />;
  } else if (tab === 'topup-masuk') {
    body = devPending.data ? <PendingTopupsSection items={devPending.data.items} /> : <Hint>Memuat…</Hint>;
  } else if (tab === 'akun') {
    body = devAccounts.data ? <AccountsSection items={devAccounts.data.items} /> : <Hint>Memuat…</Hint>;
  } else if (tab === 'token') {
    body = devTokens.data ? <TokensSection items={devTokens.data.items} /> : <Hint>Memuat…</Hint>;
  } else {
    body = (
      <div className="grid gap-6">
        <PaymentMethodSection />
        {bank.data ? <BankSection info={bank.data} /> : <Hint>Memuat…</Hint>}
        <QrisSection />
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      <PageTitle title="Saldo" />
      {isDev && <DeveloperTabs tab={tab} onTab={setTab} />}
      {body}
    </div>
  );
}
