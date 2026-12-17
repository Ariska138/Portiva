import { Fragment, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { PaymentMethod, PaymentSettings, PendingTopup, SaldoAccount, SaldoToken, SaldoTokenStatus, TopupAccount, TopupBank } from '../../shared/dto';
import { BANK_NAMES } from '../lib/banks';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorText, H3, Hint, Input, ScrollCard, thCls, tdCls, numCls } from '../components/ui';
import { authFetch, api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { dt, rupiah } from '../lib/format';
import { useAuthedBlobUrl } from '../lib/blob';
import { queryClient, queryKeys } from '../lib/query';
import { usePaymentMethod, useQrisStatus, useTokenRedemptions } from '../lib/queries';

const invalidate = (keys: readonly (readonly unknown[])[]) => {
  for (const k of keys) void queryClient.invalidateQueries({ queryKey: k });
};

// Metode pembayaran top-up. Manual = transfer ke rekening; otomatis = Midtrans (perlu kunci di server).
export function PaymentMethodSection() {
  const toast = useToast();
  const payment = usePaymentMethod();
  const [error, setError] = useState<string | null>(null);
  const current: PaymentSettings | undefined = payment.data;

  const saveMut = useMutation({
    mutationFn: (method: PaymentMethod) =>
      api<PaymentSettings>('/api/topups/method', { method: 'PUT', body: { method } }),
    onSuccess: () => {
      toast('Metode pembayaran disimpan');
      setError(null);
      invalidate([queryKeys.paymentMethod]);
    },
    onError: (err) => setError(messageOf(err)),
  });

  return (
    <Card>
      <H3>Metode pembayaran top-up</H3>
      <Hint>
        Manual: user transfer ke rekening, lalu developer mengonfirmasi. Otomatis: user membayar lewat Midtrans dan saldo masuk
        setelah pembayaran diterima.
      </Hint>
      <div role="radiogroup" aria-label="Metode pembayaran" className="grid gap-2 text-sm">
        {(['manual', 'midtrans'] as const).map((m) => (
          <label key={m} className="flex items-center gap-2">
            <input
              type="radio"
              name="payment-method"
              value={m}
              checked={current?.method === m}
              disabled={!current || saveMut.isPending || (m === 'midtrans' && !current.midtransReady)}
              onChange={() => saveMut.mutate(m)}
            />
            {m === 'manual' ? 'Manual (transfer bank + kode unik)' : 'Otomatis (Midtrans)'}
          </label>
        ))}
      </div>
      {current && !current.midtransReady && (
        <div className="grid gap-2 rounded-lg border border-line bg-bg p-3 text-sm">
          <div className="font-medium">Midtrans belum siap. Langkah setup:</div>
          <ol className="ml-5 grid list-decimal gap-1 text-muted">
            <li>Buka dashboard Midtrans (Sandbox untuk uji coba), lalu menu Settings &gt; Access Keys.</li>
            <li>Salin Server Key dan Client Key. Sandbox memakai awalan SB-Mid-.</li>
            <li>
              Di server, isi <code>MIDTRANS_SERVER_KEY</code>, <code>MIDTRANS_CLIENT_KEY</code>, dan{' '}
              <code>MIDTRANS_ENV</code> (<code>sandbox</code> atau <code>production</code>). Di VPS: /etc/pg-portal/env.
            </li>
            <li>Restart layanan pg-portal, lalu muat ulang halaman ini.</li>
            <li>
              Di dashboard Midtrans, isi Payment Notification URL dengan{' '}
              <code>{`${window.location.origin}/api/payments/midtrans/notify`}</code>.
            </li>
            <li>Jika memakai production, pastikan CSP Caddy sudah mengizinkan domain Midtrans (lihat deploy/Caddyfile.snippet).</li>
          </ol>
          <Hint>Kunci tidak pernah ditampilkan di halaman ini. Contoh variabel ada di .env.example.</Hint>
        </div>
      )}
      {payment.isError && <ErrorText>{messageOf(payment.error)}</ErrorText>}
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}

const MAX_BANK_ACCOUNTS = 10;

// Daftar rekening tujuan top-up manual. Disimpan di database, bukan di repo atau env.
export function BankSection({ info }: { info: TopupBank }) {
  const toast = useToast();
  const [editing, setEditing] = useState<TopupAccount | null>(null);
  const [adding, setAdding] = useState(false);

  const delMut = useMutation({
    mutationFn: (id: string) => api(`/api/topups/bank/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Rekening dihapus');
      invalidate([queryKeys.topupInfo]);
    },
    onError: (err) => toast(messageOf(err)),
  });

  const formOpen = adding || editing !== null;
  const full = info.accounts.length >= MAX_BANK_ACCOUNTS;

  return (
    <Card>
      <H3>Rekening top-up (manual)</H3>
      <Hint>
        {info.configured
          ? `${info.accounts.length} dari ${MAX_BANK_ACCOUNTS} rekening. User memilih salah satu saat top-up.`
          : 'Belum ada rekening. Top-up manual dinonaktifkan sampai rekening ditambah.'}
      </Hint>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Bank', 'Nomor rekening', 'Atas nama', ''].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {info.accounts.map((a) => (
              <tr key={a.id}>
                <td className={tdCls}>{a.bankName}</td>
                <td className={`${tdCls} ${numCls}`}>{a.accountNumber}</td>
                <td className={tdCls}>{a.accountName}</td>
                <td className={tdCls}>
                  <div className="flex gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={formOpen}
                      onClick={() => {
                        setAdding(false);
                        setEditing(a);
                      }}
                    >
                      Ubah
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={delMut.isPending || formOpen}
                      onClick={() => {
                        if (window.confirm(`Hapus rekening ${a.bankName} ${a.accountNumber}?`)) delMut.mutate(a.id);
                      }}
                    >
                      Hapus
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {!info.accounts.length && <Empty colSpan={4}>Belum ada rekening.</Empty>}
          </tbody>
        </table>
      </div>
      {formOpen ? (
        <BankForm
          key={editing?.id ?? 'new'}
          initial={editing}
          onDone={() => {
            setAdding(false);
            setEditing(null);
          }}
        />
      ) : (
        <div>
          <Button size="sm" disabled={full} onClick={() => setAdding(true)}>
            Tambah rekening
          </Button>
        </div>
      )}
    </Card>
  );
}

// Form tambah atau ubah rekening. Nama bank bisa diketik untuk mencari dari daftar bank.
function BankForm({ initial, onDone }: { initial: TopupAccount | null; onDone: () => void }) {
  const toast = useToast();
  const [bankName, setBankName] = useState(initial?.bankName ?? '');
  const [accountNumber, setAccountNumber] = useState(initial?.accountNumber ?? '');
  const [accountName, setAccountName] = useState(initial?.accountName ?? '');
  const [error, setError] = useState<string | null>(null);

  const saveMut = useMutation({
    mutationFn: () => {
      const body = { bankName, accountNumber, accountName };
      return initial
        ? api(`/api/topups/bank/${encodeURIComponent(initial.id)}`, { method: 'PUT', body })
        : api('/api/topups/bank', { method: 'POST', body });
    },
    onSuccess: () => {
      toast(initial ? 'Rekening diperbarui' : 'Rekening ditambahkan');
      setError(null);
      invalidate([queryKeys.topupInfo]);
      onDone();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    saveMut.mutate();
  };

  return (
    <form className="grid gap-2 sm:grid-cols-2" onSubmit={onSubmit}>
      <Input
        list="bank-names"
        placeholder="Ketik untuk mencari bank"
        maxLength={40}
        value={bankName}
        onChange={(e) => setBankName(e.target.value)}
        aria-label="Nama bank"
      />
      <datalist id="bank-names">
        {BANK_NAMES.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>
      <Input
        placeholder="nomor rekening"
        maxLength={40}
        inputMode="numeric"
        value={accountNumber}
        onChange={(e) => setAccountNumber(e.target.value)}
        aria-label="Nomor rekening"
      />
      <Input
        placeholder="atas nama"
        maxLength={60}
        value={accountName}
        onChange={(e) => setAccountName(e.target.value)}
        aria-label="Atas nama"
      />
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={saveMut.isPending}>
          {initial ? 'Simpan perubahan' : 'Tambah rekening'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Batal
        </Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </form>
  );
}

// Unggah atau ganti gambar QRIS. Berkas dikirim sebagai body mentah.
export function QrisSection() {
  const toast = useToast();
  const status = useQrisStatus();
  const preview = useAuthedBlobUrl(status.data?.available ? '/api/qris' : null);
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);

  const uploadMut = useMutation({
    mutationFn: async (f: File) => {
      await authFetch('/api/qris', { method: 'PUT', headers: { 'Content-Type': f.type }, body: f });
    },
    onSuccess: () => {
      toast('QRIS diperbarui');
      setError(null);
      setFile(null);
      invalidate([queryKeys.qrisStatus]);
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onUpload = () => {
    if (!file) {
      setError('Pilih berkas gambar dulu.');
      return;
    }
    uploadMut.mutate(file);
  };

  const st = status.data;
  return (
    <Card>
      <H3>QRIS pembayaran</H3>
      <Hint>
        {status.isError
          ? 'Status QRIS tidak dapat dimuat.'
          : st
            ? st.available
              ? `QRIS aktif, diunggah ${dt(st.updatedAt)}.`
              : 'Belum ada QRIS. User tidak bisa membayar top-up sampai QRIS diunggah.'
            : 'Memuat...'}
      </Hint>
      {preview && <img src={preview} alt="QRIS saat ini" className="max-h-72 w-fit rounded-lg bg-white p-2" />}
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Berkas QRIS"
          className="text-sm text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-line file:px-3 file:py-1.5 file:text-text"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <Button size="sm" disabled={uploadMut.isPending} onClick={onUpload}>
          Unggah QRIS
        </Button>
      </div>
      <Hint>PNG, JPG, atau WEBP, maksimal 2 MB. Gambar ini ditampilkan ke user saat membuat top-up.</Hint>
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}

// Konfirmasi transfer masuk. Nominal yang diterima harus tepat sama dengan nominal bayar.
export function PendingTopupsSection({ items }: { items: PendingTopup[] }) {
  return (
    <ScrollCard>
      <H3>Top-up menunggu transfer</H3>
      <Hint>
        Cocokkan transfer masuk dengan kode unik (tiga digit terakhir nominal bayar), lalu konfirmasi nominal yang
        diterima.
      </Hint>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {['Akun', 'Bayar', 'Saldo', 'Kode', 'Konfirmasi'].map((t) => (
              <th key={t} className={thCls}>
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.length ? (
            items.map((t) => <PendingRow key={t.id} t={t} />)
          ) : (
            <Empty colSpan={5}>Tidak ada top-up yang menunggu.</Empty>
          )}
        </tbody>
      </table>
    </ScrollCard>
  );
}

function PendingRow({ t }: { t: PendingTopup }) {
  const toast = useToast();
  const [received, setReceived] = useState('');
  const confirmMut = useMutation({
    mutationFn: () =>
      api(`/api/topups/${t.id}/confirm`, { method: 'POST', body: { received: Number(received) } }),
    onSuccess: () => {
      toast(`Top-up ${t.username} dikonfirmasi`);
      invalidate([queryKeys.pendingTopups, queryKeys.saldo, queryKeys.topups]);
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    confirmMut.mutate();
  };

  return (
    <tr>
      <td className={tdCls}>{t.username}</td>
      <td className={`${tdCls} ${numCls} text-right`}>{rupiah(t.payableAmount)}</td>
      <td className={`${tdCls} ${numCls} text-right`}>{rupiah(t.baseAmount)}</td>
      <td className={`${tdCls} text-muted`}>
        {`kode ${String(t.uniqueCode).padStart(3, '0')}, sampai ${dt(t.expiresAt)}`}
      </td>
      <td className={tdCls}>
        <form className="flex gap-2" onSubmit={onSubmit}>
          <Input
            type="number"
            step={1}
            placeholder="nominal diterima"
            aria-label="Nominal diterima"
            value={received}
            onChange={(e) => setReceived(e.target.value)}
            className="w-36"
          />
          <Button type="submit" size="sm" disabled={confirmMut.isPending}>
            Konfirmasi
          </Button>
        </form>
      </td>
    </tr>
  );
}

// Melihat saldo semua akun, menyesuaikan saldo, dan membuat token.
export function AccountsSection({ items }: { items: SaldoAccount[] }) {
  const toast = useToast();
  const [username, setUsername] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const adjustMut = useMutation({
    mutationFn: () => {
      const u = username.trim().toLowerCase();
      return api<{ balance: number }>(`/api/saldo/accounts/${encodeURIComponent(u)}/adjust`, {
        method: 'POST',
        body: { amount: Number(amount), note },
      }).then((r) => ({ ...r, username: u }));
    },
    onSuccess: (r) => {
      toast(`Saldo ${r.username} sekarang ${rupiah(r.balance)}`);
      setError(null);
      setAmount('');
      setNote('');
      invalidate([queryKeys.saldoAccounts, queryKeys.saldo]);
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    adjustMut.mutate();
  };

  return (
    <>
      <ScrollCard>
        <H3>Saldo semua akun</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Akun', 'Role', 'Saldo', ''].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.length ? (
              items.map((a) => (
                <tr key={a.username}>
                  <td className={tdCls}>{a.username}</td>
                  <td className={tdCls}>{a.role}</td>
                  <td className={`${tdCls} ${numCls} text-right`}>{rupiah(a.balance)}</td>
                  <td className={tdCls}>
                    <Button variant="ghost" size="sm" onClick={() => setUsername(a.username)}>
                      Sesuaikan
                    </Button>
                  </td>
                </tr>
              ))
            ) : (
              <Empty colSpan={4}>Belum ada akun.</Empty>
            )}
          </tbody>
        </table>
      </ScrollCard>

      <Card>
        <H3>Sesuaikan saldo</H3>
        <Hint>Isi negatif untuk mengurangi. Saldo tidak bisa minus. Catatan wajib diisi.</Hint>
        <form className="flex flex-wrap gap-2" onSubmit={onSubmit}>
          <Input
            list="saldo-accounts"
            placeholder="username atau email"
            maxLength={254}
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <datalist id="saldo-accounts">
            {items.map((a) => (
              <option key={a.username} value={a.username} />
            ))}
          </datalist>
          <Input
            type="number"
            step={1}
            placeholder="contoh: 50000 atau -10000"
            required
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          <Input
            placeholder="alasan, mis. transfer 12 Des"
            maxLength={200}
            required
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" disabled={adjustMut.isPending}>
            Terapkan
          </Button>
        </form>
        {error && <ErrorText>{error}</ErrorText>}
      </Card>
    </>
  );
}

const TOKEN_STATUS: Record<SaldoTokenStatus, { label: string; cls: string }> = {
  active: { label: 'Aktif', cls: 'text-ok' },
  used: { label: 'Habis dipakai', cls: 'text-muted' },
  expired: { label: 'Kedaluwarsa', cls: 'text-crit' },
  disabled: { label: 'Nonaktif', cls: 'text-crit' },
};

const TOKEN_COLS = ['Nominal', 'Catatan', 'Dibuat', 'Pemakaian', 'Kedaluwarsa', 'Status', ''];

// Riwayat pemakaian satu token: siapa menukar, berapa, dan kapan.
function RedemptionRows({ id }: { id: number }) {
  const q = useTokenRedemptions(id);
  return (
    <tr>
      <td colSpan={TOKEN_COLS.length} className={`${tdCls} bg-bg`}>
        {q.isError && <ErrorText>{messageOf(q.error)}</ErrorText>}
        {q.data && q.data.items.length === 0 && <Hint>Belum ada yang menukar token ini.</Hint>}
        {q.data && q.data.items.length > 0 && (
          <ul className="grid gap-1 text-sm">
            {q.data.items.map((r, i) => (
              <li key={`${r.username}-${i}`}>{`${r.username} menukar ${rupiah(r.amount)} pada ${dt(r.redeemedAt)}`}</li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}

// Token saldo: buat (nominal, batas pemakaian, kedaluwarsa), lihat kode lagi, riwayat, dan nonaktifkan.
export function TokensSection({ items }: { items: SaldoToken[] }) {
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [maxUses, setMaxUses] = useState('1');
  const [expiresOn, setExpiresOn] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ code: string; amount: number } | null>(null);
  const [shown, setShown] = useState<Record<number, string>>({});
  const [history, setHistory] = useState<number | null>(null);

  const createMut = useMutation({
    mutationFn: () =>
      api<{ code: string; amount: number }>('/api/saldo/tokens', {
        method: 'POST',
        body: {
          amount: Number(amount),
          note,
          maxUses: Number(maxUses),
          // Akhir hari yang dipilih, waktu lokal browser.
          expiresAt: expiresOn ? new Date(`${expiresOn}T23:59:59`).toISOString() : null,
        },
      }),
    onSuccess: (r) => {
      setCreated(r);
      setError(null);
      invalidate([queryKeys.saldoTokens]);
    },
    onError: (err) => setError(messageOf(err)),
  });

  const revealMut = useMutation({
    mutationFn: (id: number) => api<{ code: string }>(`/api/saldo/tokens/${id}/reveal`, { method: 'POST' }),
    onSuccess: (r, id) => {
      setShown((s) => ({ ...s, [id]: r.code }));
      invalidate([queryKeys.saldoTokens]);
    },
    onError: (err) => toast(messageOf(err)),
  });

  const disableMut = useMutation({
    mutationFn: (id: number) => api(`/api/saldo/tokens/${id}/disable`, { method: 'POST' }),
    onSuccess: () => {
      toast('Token dinonaktifkan');
      invalidate([queryKeys.saldoTokens]);
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCreated(null);
    createMut.mutate();
  };

  return (
    <>
      <Card>
        <H3>Buat token saldo</H3>
        <Hint>Token dibagikan ke pengguna, lalu ditukar di halaman Saldo. Satu user hanya bisa memakai satu token sekali.</Hint>
        <form className="flex flex-wrap items-end gap-2" onSubmit={onSubmit}>
          <label className="grid gap-1 text-xs text-muted">
            Nominal
            <Input type="number" step={1} min={1} placeholder="mis. 50000" required value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="grid gap-1 text-xs text-muted">
            Bisa dipakai (orang)
            <Input type="number" step={1} min={1} max={1000} required value={maxUses} onChange={(e) => setMaxUses(e.target.value)} className="w-32" />
          </label>
          <label className="grid gap-1 text-xs text-muted">
            Kedaluwarsa (opsional)
            <Input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          </label>
          <label className="grid gap-1 text-xs text-muted">
            Catatan
            <Input placeholder="untuk siapa" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Button type="submit" disabled={createMut.isPending}>
            Buat token
          </Button>
        </form>
        {error && <ErrorText>{error}</ErrorText>}
        {created && (
          <div className="grid gap-2 rounded-lg border border-line bg-bg p-3 text-sm">
            <p>{`Token ${rupiah(created.amount)}. Kode juga bisa dilihat lagi di daftar di bawah.`}</p>
            <code className="break-all font-mono text-base">{created.code}</code>
          </div>
        )}
      </Card>

      <ScrollCard>
        <H3>Daftar token</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {TOKEN_COLS.map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.length ? (
              items.map((t) => (
                <Fragment key={t.id}>
                  <tr>
                    <td className={`${tdCls} ${numCls} text-right`}>{rupiah(t.amount)}</td>
                    <td className={tdCls}>{t.note || '–'}</td>
                    <td className={`${tdCls} text-muted`}>{`${t.createdBy}, ${dt(t.createdAt)}`}</td>
                    <td className={`${tdCls} ${numCls}`}>{`${t.uses} / ${t.maxUses}`}</td>
                    <td className={`${tdCls} text-muted`}>{t.expiresAt ? dt(t.expiresAt) : '–'}</td>
                    <td className={`${tdCls} ${TOKEN_STATUS[t.status].cls}`}>{TOKEN_STATUS[t.status].label}</td>
                    <td className={tdCls}>
                      <div className="flex flex-wrap gap-2">
                        {t.hasCode && (
                          <Button variant="ghost" size="sm" disabled={revealMut.isPending} onClick={() => revealMut.mutate(t.id)}>
                            Lihat kode
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => setHistory(history === t.id ? null : t.id)}>
                          Riwayat
                        </Button>
                        {t.status === 'active' && (
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={disableMut.isPending}
                            onClick={() => {
                              if (window.confirm('Nonaktifkan token ini? Token tidak bisa ditukar lagi.')) disableMut.mutate(t.id);
                            }}
                          >
                            Nonaktifkan
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {shown[t.id] && (
                    <tr>
                      <td colSpan={TOKEN_COLS.length} className={`${tdCls} bg-bg`}>
                        <code className="break-all font-mono">{shown[t.id]}</code>
                      </td>
                    </tr>
                  )}
                  {history === t.id && <RedemptionRows id={t.id} />}
                </Fragment>
              ))
            ) : (
              <Empty colSpan={TOKEN_COLS.length}>Belum ada token.</Empty>
            )}
          </tbody>
        </table>
      </ScrollCard>
    </>
  );
}
