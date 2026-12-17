import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { SshKeyItem } from '../../shared/dto';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { dt } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { Button, Card, Empty, ErrorBox, H3, Hint, Input, tdCls, thCls } from './ui';
import { useToast } from './toast';

// Kunci SSH yang di-scope ke satu project: daftar, tambah, dan cabut. Scope ini hanya untuk pengelolaan di portal.
// Akses tunnel di VPS tetap lewat satu user pgtunnel (lihat docs/tunnel-ssh.md).
export function ProjectSshKeysCard({ slug }: { slug: string }) {
  const toast = useToast();
  const [label, setLabel] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [error, setError] = useState<string | null>(null);

  const key = queryKeys.projectSshKeys(slug);
  const list = useQuery({
    queryKey: key,
    queryFn: () => api<{ items: SshKeyItem[] }>(`/api/ssh-keys?project=${encodeURIComponent(slug)}`),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: queryKeys.sshKeys });
  };

  const addMut = useMutation({
    mutationFn: () =>
      api('/api/ssh-keys', { method: 'POST', body: { label: label.trim(), publicKey: publicKey.trim(), projectSlug: slug } }),
    onSuccess: () => {
      setLabel('');
      setPublicKey('');
      setError(null);
      toast('Kunci SSH ditambahkan untuk project ini.');
      refresh();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const revokeMut = useMutation({
    mutationFn: (id: number) => api(`/api/ssh-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Kunci dicabut.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    addMut.mutate();
  };

  const active = (list.data?.items ?? []).filter((k) => !k.revokedAt);

  return (
    <Card>
      <H3>Kunci SSH untuk project ini</H3>
      <Hint>
        Daftar ini hanya untuk pengelolaan. Kunci di sini tetap membuka tunnel yang sama ke server, jadi akses ke database
        tetap dibatasi oleh role dan password project.
      </Hint>
      {list.isError && <ErrorBox>{messageOf(list.error)}</ErrorBox>}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              {['Label', 'Milik', 'Fingerprint', 'Ditambahkan', ''].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.length ? (
              active.map((k) => (
                <tr key={k.id}>
                  <td className={tdCls}>{k.label}</td>
                  <td className={tdCls}>{k.username}</td>
                  <td className={`${tdCls} break-all font-mono text-xs`}>{k.fingerprint}</td>
                  <td className={tdCls}>{dt(k.createdAt)}</td>
                  <td className={tdCls}>
                    <Button variant="danger" size="sm" disabled={revokeMut.isPending} onClick={() => revokeMut.mutate(k.id)}>
                      Cabut
                    </Button>
                  </td>
                </tr>
              ))
            ) : list.data ? (
              <Empty colSpan={5}>Belum ada kunci untuk project ini.</Empty>
            ) : null}
          </tbody>
        </table>
      </div>
      <form className="mt-4 grid gap-3" onSubmit={onSubmit}>
        <label className="block text-sm">
          <span className="text-muted">Label</span>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="mis. laptop-kantor" required />
        </label>
        <label className="block text-sm">
          <span className="text-muted">Public key (satu baris, mulai dengan ssh-ed25519)</span>
          <Input
            value={publicKey}
            onChange={(e) => setPublicKey(e.target.value)}
            placeholder="ssh-ed25519 AAAA... komentar"
            required
            className="font-mono text-xs"
          />
        </label>
        <div>
          <Button type="submit" disabled={addMut.isPending || !label.trim() || !publicKey.trim()}>
            {addMut.isPending ? 'Menambahkan…' : 'Tambah kunci'}
          </Button>
        </div>
      </form>
      {error && <p className="text-sm text-crit">{error}</p>}
    </Card>
  );
}
