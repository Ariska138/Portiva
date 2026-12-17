import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { ProjectApiTokenCreated, ProjectApiTokenList } from '../../shared/dto';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { dt } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { Button, Card, ErrorBox, H3, Hint, Input, Select, tdCls, thCls } from './ui';
import { useToast } from './toast';

type Scope = 'read' | 'read_write' | 'migrate';

const SCOPE_LABEL: Record<Scope, string> = {
  read: 'Baca saja (role visitor)',
  read_write: 'Baca & tulis (role app)',
  migrate: 'Migrasi (hanya POST /migrate, maks 90 hari atau lifetime)',
};

const STATUS_LABEL: Record<'active' | 'expired' | 'revoked', string> = {
  active: 'Aktif',
  expired: 'Kedaluwarsa',
  revoked: 'Dicabut',
};

// Contoh pemakaian untuk developer dan agen AI. Token asli hanya dimasukkan di sini saat baru dibuat.
function curlExample(baseUrl: string, token: string): string {
  return `curl -X POST ${baseUrl}/query \\
  -H "Authorization: Bearer ${token}" \\
  -H "content-type: application/json" \\
  -d '{"sql":"select 1 as ok","params":[]}'`;
}

// Kartu token API: membuat, menampilkan sekali, mendaftar, dan mencabut token untuk endpoint /query di subdomain.
export function ApiTokenCard({ slug }: { slug: string }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('read');
  const [days, setDays] = useState<string>('90');
  const [created, setCreated] = useState<ProjectApiTokenCreated | null>(null);

  const base = `/api/databases/${encodeURIComponent(slug)}/api-tokens`;
  const list = useQuery({ queryKey: queryKeys.apiTokens(slug), queryFn: () => api<ProjectApiTokenList>(base) });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: queryKeys.apiTokens(slug) });

  const createMut = useMutation({
    mutationFn: () =>
      api<ProjectApiTokenCreated>(base, { method: 'POST', body: { name, scope, expiresInDays: days === 'lifetime' ? 'lifetime' : Number(days) } }),
    onSuccess: (token) => {
      setCreated(token);
      setName('');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const revokeMut = useMutation({
    mutationFn: (id: number) => api(`${base}/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Token dicabut.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`Disalin: ${label}`);
    } catch {
      toast('Tidak bisa menyalin. Salin manual.');
    }
  };

  return (
    <Card>
      <H3>Token API (subdomain)</H3>
      <Hint>
        Aplikasi memanggil <code>POST {list.data?.baseUrl ?? 'https://cloud.finlup.id/v1/projects/<slug>'}/query</code> dengan
        header <code>Authorization: Bearer &lt;token&gt;</code>. Scope <em>read</em> hanya bisa membaca.
      </Hint>

      {created && (
        <div className="mt-3 space-y-2 rounded-md border border-line bg-surface p-3">
          <p className="text-sm">
            Token <strong>{created.name}</strong> (hanya tampil sekarang, simpan di tempat aman):
          </p>
          <code className="block break-all rounded bg-canvas p-2 text-xs">{created.token}</code>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => void copy(created.token, 'token')}>
              Salin token
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void copy(curlExample(list.data?.baseUrl ?? '', created.token), 'contoh curl')}>
              Salin contoh curl
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setCreated(null)}>
              Tutup
            </Button>
          </div>
        </div>
      )}

      <form
        className="mt-4 grid gap-3 md:grid-cols-[1fr_auto_auto_auto] md:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          createMut.mutate();
        }}
      >
        <label className="block text-sm">
          <span className="text-muted">Nama token</span>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="mis. aplikasi-web" required />
        </label>
        <label className="block text-sm">
          <span className="text-muted">Scope</span>
          <Select
            value={scope}
            onChange={(e) => {
              const next = e.target.value as Scope;
              setScope(next);
              // Token migrate maksimal 90 hari, atau lifetime. Pilihan di atas 90 hari diturunkan ke 90.
              if (next === 'migrate' && days !== 'lifetime' && Number(days) > 90) setDays('90');
            }}
          >
            <option value="read">{SCOPE_LABEL.read}</option>
            <option value="read_write">{SCOPE_LABEL.read_write}</option>
            <option value="migrate">{SCOPE_LABEL.migrate}</option>
          </Select>
        </label>
        <label className="block text-sm">
          <span className="text-muted">Masa berlaku</span>
          <Select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="7">7 hari</option>
            <option value="30">30 hari</option>
            <option value="90">90 hari</option>
            {scope !== 'migrate' && <option value="365">365 hari</option>}
            <option value="lifetime">Tanpa batas (lifetime)</option>
          </Select>
        </label>
        <Button type="submit" disabled={createMut.isPending || name.trim() === ''}>
          {createMut.isPending ? 'Membuat…' : 'Buat token'}
        </Button>
      </form>

      {list.isError && <ErrorBox>{messageOf(list.error)}</ErrorBox>}

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className={thCls}>Nama</th>
              <th className={thCls}>Prefix</th>
              <th className={thCls}>Scope</th>
              <th className={thCls}>Kedaluwarsa</th>
              <th className={thCls}>Terakhir dipakai</th>
              <th className={thCls}>Status</th>
              <th className={thCls} />
            </tr>
          </thead>
          <tbody>
            {(list.data?.items ?? []).map((t) => (
              <tr key={t.id}>
                <td className={tdCls}>{t.name}</td>
                <td className={`${tdCls} font-mono text-xs`}>{t.prefix}…</td>
                <td className={tdCls}>{t.scope === 'read' ? 'Baca' : t.scope === 'migrate' ? 'Migrasi' : 'Baca & tulis'}</td>
                <td className={tdCls}>{t.expiresAt ? dt(t.expiresAt) : 'Tanpa batas'}</td>
                <td className={tdCls}>{t.lastUsedAt ? dt(t.lastUsedAt) : '–'}</td>
                <td className={tdCls}>{STATUS_LABEL[t.status]}</td>
                <td className={tdCls}>
                  {t.status === 'active' && (
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={revokeMut.isPending}
                      onClick={() => {
                        if (window.confirm(`Cabut token "${t.name}"? Aplikasi yang memakainya langsung tidak bisa mengakses lagi.`)) {
                          revokeMut.mutate(t.id);
                        }
                      }}
                    >
                      Cabut
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {list.data && list.data.items.length === 0 && (
              <tr>
                <td className={tdCls} colSpan={7}>
                  Belum ada token.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
