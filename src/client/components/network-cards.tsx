import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { queryClient, queryKeys } from '../lib/query';
import { useAccess, useAttempts } from '../lib/queries';
import { useToast } from './toast';
import { Button, Card, Empty, H3, Hint, Input, ScrollCard, thCls, tdCls, numCls } from './ui';

// Daftar izin jaringan per project (IP, CIDR, atau domain).
export function AccessCard({ slug }: { slug: string }) {
  const toast = useToast();
  const access = useAccess(slug);
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.projectAccess(slug) });

  const addMut = useMutation({
    mutationFn: (v: string) => api(`/api/databases/${encodeURIComponent(slug)}/access`, { method: 'POST', body: { value: v } }),
    onSuccess: () => {
      setValue('');
      setError(null);
      void refresh();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const delMut = useMutation({
    mutationFn: (id: number) => api(`/api/databases/${encodeURIComponent(slug)}/access/${id}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
    onError: (err) => toast(messageOf(err)),
  });

  // Tambah domain dulu, baru hapus izin localhost. Kalau domain ditolak, localhost tetap ada.
  const replaceMut = useMutation({
    mutationFn: async (domain: string) => {
      await api(`/api/databases/${encodeURIComponent(slug)}/access`, { method: 'POST', body: { value: domain } });
      const local = (access.data ?? []).filter((r) => r.label === 'localhost');
      for (const r of local) {
        await api(`/api/databases/${encodeURIComponent(slug)}/access/${r.id}`, { method: 'DELETE' });
      }
      return local.length;
    },
    onSuccess: (removed, domain) => {
      setValue('');
      setError(null);
      toast(`Localhost diganti dengan ${domain}${removed ? '' : ' (localhost sudah tidak ada)'}`);
      void refresh();
    },
    onError: (err) => {
      setError(messageOf(err));
      void refresh();
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    addMut.mutate(value.trim());
  };

  const onReplace = () => {
    const domain = value.trim().toLowerCase();
    setError(null);
    if (!domain || domain === 'localhost') {
      setError('Isi domain rumah (mis. rumah.ddns.net) di kolom, lalu tekan tombol ini.');
      return;
    }
    if (!window.confirm(`Ganti localhost dengan ${domain}?\nKoneksi dari localhost (termasuk SSH tunnel) ke project ini akan berhenti. Akses lewat domain mengikuti IP yang sedang dipakai domain itu.`)) return;
    replaceMut.mutate(domain);
  };

  return (
    <Card>
      <H3>Akses jaringan</H3>
      <Hint>
        Localhost (127.0.0.1 dan ::1) diizinkan secara default. Hapus untuk memblokir koneksi lokal ke project ini. Ketik
        &quot;localhost&quot; untuk mengembalikannya. Domain dikonversi ke IP dan diperbarui otomatis.
      </Hint>
      <ul className="grid gap-2">
        {access.data?.length ? (
          access.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <code className="rounded bg-bg px-1.5 py-0.5 text-xs">{r.cidr}</code>
              {r.label === 'localhost' && (
                <span className="rounded-md bg-accent/15 px-2 py-0.5 text-xs text-accent">localhost (bawaan)</span>
              )}
              {r.label && r.label !== 'localhost' && <span className="text-xs text-muted">dari {r.label}</span>}
              <Button variant="danger" size="sm" disabled={delMut.isPending} onClick={() => delMut.mutate(r.id)}>
                Hapus
              </Button>
            </li>
          ))
        ) : access.data ? (
          <Empty>Tidak ada izin. Database tidak bisa diakses dari mana pun.</Empty>
        ) : null}
      </ul>
      <form className="flex flex-wrap gap-2" onSubmit={onSubmit}>
        <Input
          className="min-w-64 flex-1"
          placeholder="IP (203.0.113.5), CIDR (203.0.113.0/24), domain, atau localhost"
          maxLength={253}
          required
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" size="md" disabled={addMut.isPending || replaceMut.isPending}>
          Tambah izin
        </Button>
        <Button variant="ghost" size="md" disabled={addMut.isPending || replaceMut.isPending} onClick={onReplace}>
          Ganti localhost dengan domain
        </Button>
      </form>
      {error && <p className="text-sm text-crit">{error}</p>}
    </Card>
  );
}

// Percobaan koneksi yang tercatat dari log PostgreSQL. Bisa langsung ditambahkan sebagai izin.
export function AttemptsCard({ slug }: { slug: string }) {
  const toast = useToast();
  const attempts = useAttempts(slug);

  const addMut = useMutation({
    mutationFn: (ip: string) => api(`/api/databases/${encodeURIComponent(slug)}/access`, { method: 'POST', body: { value: ip } }),
    onSuccess: (_data, ip) => {
      toast(`Izin untuk ${ip} ditambahkan`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.projectAccess(slug) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projectAttempts(slug) });
    },
    onError: (err) => toast(messageOf(err)),
  });

  const data = attempts.data;
  const note = data ? (data.available
    ? 'Dicatat dari log PostgreSQL: koneksi yang ditolak dan yang diizinkan (diizinkan butuh log_connections = on). Jika IP belum terdaftar, tambahkan sebagai izin.'
    : (data.note ?? '')) : '';

  return (
    <ScrollCard>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <H3>Percobaan koneksi</H3>
        <Button variant="ghost" size="sm" onClick={() => void attempts.refetch()}>
          Muat ulang
        </Button>
      </div>
      <Hint>{note}</Hint>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {['Waktu', 'Hasil', 'IP', 'User', 'Status izin', 'Alasan', ''].map((t) => (
              <th key={t} className={thCls}>
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data?.items.length ? (
            data.items.map((a, i) => (
              <tr key={`${a.ts}-${i}`}>
                <td className={`${tdCls} ${numCls}`}>{a.ts}</td>
                <td className={`${tdCls} ${a.result === 'allowed' ? 'text-ok' : 'text-crit'}`}>
                  {a.result === 'allowed' ? 'Diizinkan' : 'Diblokir'}
                </td>
                <td className={`${tdCls} ${numCls}`}>{a.ip ?? '(socket)'}</td>
                <td className={tdCls}>{a.user ?? '–'}</td>
                <td className={`${tdCls} ${a.registered ? 'text-ok' : 'text-muted'}`}>
                  {a.registered ? 'Terdaftar' : 'Belum terdaftar'}
                </td>
                <td className={`${tdCls} text-muted`}>
                  {a.reason === 'no_entry' ? 'tidak ada aturan yang cocok' : a.reason === 'rule_reject' ? 'ditolak aturan' : '–'}
                </td>
                <td className={tdCls}>
                  {!a.registered && a.ip ? (
                    <Button size="sm" disabled={addMut.isPending} onClick={() => addMut.mutate(a.ip as string)}>
                      Tambah izin
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))
          ) : data ? (
            <Empty colSpan={7}>Belum ada percobaan koneksi tercatat.</Empty>
          ) : null}
        </tbody>
      </table>
    </ScrollCard>
  );
}
