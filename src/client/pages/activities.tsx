import { useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Empty, ErrorText, Hint, Input, Pager, PageTitle, ScrollCard, Select, Button, thCls, tdCls, numCls } from '../components/ui';
import { messageOf } from '../lib/errors';
import { dt } from '../lib/format';
import { useActivities } from '../lib/queries';

// Riwayat aktivitas login lama. Pencatatan baru sudah berhenti sejak login pindah ke Clerk (lihat CLAUDE.md §4.10).
export const EVENT_TEXT: Record<string, string> = {
  login_success: 'Login berhasil',
  login_failed: 'Login gagal',
  login_blocked: 'Diblokir (terlalu sering)',
  bot_rejected: 'Ditolak (bot)',
  logout: 'Logout',
  password_changed: 'Ganti password',
  password_change_failed: 'Ganti password gagal',
};

const LIMIT = 50;

export default function ActivitiesPage() {
  const [params, setParams] = useSearchParams();
  const result = params.get('result') ?? '';
  const username = params.get('username') ?? '';
  const page = Math.max(Number(params.get('page')) || 1, 1);
  const data = useActivities({ result, username, page });

  const [selected, setSelected] = useState(result);
  const [userText, setUserText] = useState(username);

  const onFilter = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams();
    if (selected) next.set('result', selected);
    if (userText.trim()) next.set('username', userText.trim());
    setParams(next);
  };

  const pages = data.data ? Math.max(Math.ceil(data.data.total / LIMIT), 1) : 1;
  const linkFor = (p: number) => {
    const next = new URLSearchParams();
    if (result) next.set('result', result);
    if (username) next.set('username', username);
    next.set('page', String(p));
    return `?${next}`;
  };

  return (
    <div className="grid gap-5">
      <PageTitle title="Aktivitas">
        {data.data && <span className="text-sm text-muted">{data.data.total} catatan</span>}
      </PageTitle>

      <form className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel p-4" onSubmit={onFilter}>
        <Select value={selected} onChange={(e) => setSelected(e.target.value)}>
          <option value="">Semua hasil</option>
          <option value="success">Berhasil</option>
          <option value="failed">Gagal</option>
          <option value="blocked">Diblokir / bot</option>
        </Select>
        <Input placeholder="Cari username" maxLength={64} value={userText} onChange={(e) => setUserText(e.target.value)} />
        <Button type="submit" size="sm">
          Terapkan
        </Button>
      </form>

      <Hint>
        Semua percobaan login (berhasil, gagal, diblokir, ditolak bot), logout, dan ganti password. IP dan perangkat
        dicatat dari request. Arahkan kursor ke baris untuk melihat User-Agent lengkap.
      </Hint>
      {data.isError && <ErrorText>{messageOf(data.error)}</ErrorText>}

      <ScrollCard>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Waktu', 'Kejadian', 'Username', 'Hasil', 'IP', 'Browser', 'OS', 'Perangkat', 'Alasan'].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.data?.items.length ? (
              data.data.items.map((a, i) => (
                <tr key={`${a.createdAt}-${i}`} title={a.userAgent ?? ''}>
                  <td className={`${tdCls} ${numCls}`}>{dt(a.createdAt)}</td>
                  <td className={tdCls}>{EVENT_TEXT[a.event] ?? a.event}</td>
                  <td className={tdCls}>{a.username ?? '–'}</td>
                  <td className={`${tdCls} ${a.success ? 'text-ok' : 'text-crit'}`}>{a.success ? 'Berhasil' : 'Gagal'}</td>
                  <td className={`${tdCls} ${numCls}`}>{a.ip ?? '–'}</td>
                  <td className={tdCls}>{a.browser ?? '–'}</td>
                  <td className={tdCls}>{a.os ?? '–'}</td>
                  <td className={tdCls}>{a.device ?? '–'}</td>
                  <td className={`${tdCls} text-muted`}>{a.reason ?? '–'}</td>
                </tr>
              ))
            ) : data.data ? (
              <Empty colSpan={9}>Tidak ada aktivitas.</Empty>
            ) : null}
          </tbody>
        </table>
      </ScrollCard>

      {data.data && <Pager page={page} pages={pages} linkFor={linkFor} />}
    </div>
  );
}
