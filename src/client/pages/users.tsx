import { useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import type { UserRow } from '../../shared/dto';
import type { UserStatus } from '../../shared/types';
import { useToast } from '../components/toast';
import {
  Button,
  Empty,
  ErrorText,
  Hint,
  Input,
  Pager,
  PageTitle,
  ScrollCard,
  Select,
  tdCls,
  thCls,
  numCls,
} from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes, dt, rupiah } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useMe, useUsers } from '../lib/queries';

const LIMIT = 50;

const STATUS_ORDER: UserStatus[] = ['waiting', 'accepted', 'suspended', 'blocked'];

const STATUS_TEXT: Record<UserStatus, string> = {
  waiting: 'Menunggu',
  accepted: 'Diterima',
  suspended: 'Ditangguhkan',
  blocked: 'Diblokir',
};

const STATUS_CLASS: Record<UserStatus, string> = {
  waiting: 'bg-warn/15 text-warn',
  accepted: 'bg-ok/10 text-ok',
  suspended: 'bg-crit/10 text-crit',
  blocked: 'bg-crit/15 text-crit',
};

// Developer mengelola status akun. Pendaftar baru lewat daftar tunggu berstatus "waiting".
export default function UsersPage() {
  const toast = useToast();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const q = params.get('q') ?? '';
  const page = Math.max(Number(params.get('page')) || 1, 1);
  const data = useUsers({ status, q, page });

  const [search, setSearch] = useState(q);

  const update = useMutation({
    mutationFn: ({ username, next }: { username: string; next: UserStatus }) =>
      api(`/api/users/${encodeURIComponent(username)}/status`, { method: 'PATCH', body: { status: next } }),
    onSuccess: () => {
      toast('Status akun diperbarui');
      void queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => toast(messageOf(err)),
  });

  const setFilter = (nextStatus: string) => {
    const next = new URLSearchParams();
    if (nextStatus) next.set('status', nextStatus);
    if (q) next.set('q', q);
    setParams(next);
  };

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    const next = new URLSearchParams();
    if (status) next.set('status', status);
    if (search.trim()) next.set('q', search.trim());
    setParams(next);
  };

  const counts = data.data?.counts;
  const pages = data.data ? Math.max(Math.ceil(data.data.total / LIMIT), 1) : 1;
  const linkFor = (p: number) => {
    const next = new URLSearchParams();
    if (status) next.set('status', status);
    if (q) next.set('q', q);
    next.set('page', String(p));
    return `?${next}`;
  };

  return (
    <div className="grid gap-5">
      <PageTitle title="Pengguna">
        {data.data && <span className="text-sm text-muted">{data.data.total} akun</span>}
      </PageTitle>

      <Hint>
        Pendaftar lewat daftar tunggu otomatis berstatus <strong>Menunggu</strong>. Ubah ke <strong>Diterima</strong>{' '}
        agar bisa login. Status tidak membuat akun Clerk: buat akun Clerk dulu dengan email/username yang sama.{' '}
        <strong>Ditangguhkan</strong> dan <strong>Diblokir</strong> menutup akses portal (bukan akses database project).
      </Hint>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setFilter('')}
          className={`rounded-lg border px-3 py-1.5 text-sm ${
            status === '' ? 'border-accent/60 bg-accent/15 text-accent' : 'border-line text-muted hover:text-text'
          }`}
        >
          Semua{counts ? ` (${STATUS_ORDER.reduce((sum, s) => sum + counts[s], 0)})` : ''}
        </button>
        {STATUS_ORDER.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setFilter(s)}
            className={`rounded-lg border px-3 py-1.5 text-sm ${
              status === s ? 'border-accent/60 bg-accent/15 text-accent' : 'border-line text-muted hover:text-text'
            }`}
          >
            {STATUS_TEXT[s]}
            {counts ? ` (${counts[s]})` : ''}
          </button>
        ))}
      </div>

      <form className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel p-4" onSubmit={onSearch}>
        <Input
          placeholder="Cari username atau email"
          maxLength={254}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Button type="submit" size="sm">
          Cari
        </Button>
      </form>

      {data.isError && <ErrorText>{messageOf(data.error)}</ErrorText>}

      <ScrollCard>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Akun', 'Email', 'Role', 'Status', 'Kuota', 'Project', 'Saldo', 'Dibuat', 'Ubah status'].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.data?.items.length ? (
              data.data.items.map((u) => (
                <UserRowView
                  key={u.username}
                  u={u}
                  self={u.username === me.data?.username}
                  pending={update.isPending}
                  onChange={(next) => update.mutate({ username: u.username, next })}
                />
              ))
            ) : data.data ? (
              <Empty colSpan={9}>Tidak ada akun.</Empty>
            ) : null}
          </tbody>
        </table>
      </ScrollCard>

      {data.data && <Pager page={page} pages={pages} linkFor={linkFor} />}
    </div>
  );
}

function UserRowView({
  u,
  self,
  pending,
  onChange,
}: {
  u: UserRow;
  self: boolean;
  pending: boolean;
  onChange: (next: UserStatus) => void;
}) {
  return (
    <tr>
      <td className={tdCls}>
        {u.username}
        {self && <span className="ml-2 text-xs text-muted">(akun Anda)</span>}
      </td>
      <td className={`${tdCls} text-muted`}>{u.email ?? '–'}</td>
      <td className={tdCls}>{u.role}</td>
      <td className={tdCls}>
        <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_CLASS[u.status]}`}>
          {STATUS_TEXT[u.status]}
        </span>
        {u.statusChangedAt && (
          <div className="mt-1 text-xs text-muted">
            {u.statusChangedBy ?? 'sistem'}, {dt(u.statusChangedAt)}
          </div>
        )}
      </td>
      <td className={`${tdCls} ${numCls}`}>{bytes(u.quotaBytes)}</td>
      <td className={`${tdCls} ${numCls}`}>{u.maxProjects}</td>
      <td className={`${tdCls} ${numCls} text-right`}>{rupiah(u.balance)}</td>
      <td className={`${tdCls} text-muted`}>{dt(u.createdAt)}</td>
      <td className={tdCls}>
        <Select
          aria-label={`Ubah status ${u.username}`}
          value={u.status}
          disabled={self || pending}
          onChange={(e) => onChange(e.target.value as UserStatus)}
        >
          {STATUS_ORDER.map((s) => (
            <option key={s} value={s}>
              {STATUS_TEXT[s]}
            </option>
          ))}
        </Select>
      </td>
    </tr>
  );
}
