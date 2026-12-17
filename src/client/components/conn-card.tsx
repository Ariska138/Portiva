import { useRef, useState } from 'react';
import type { ConnInfo, ConnReveal } from '../../shared/dto';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { Button, Card, H3, Hint } from './ui';
import { useToast } from './toast';

// Port lokal untuk tunnel SSH di laptop (PG_LOCAL_COPY_PORT, default 15432). Harus sama dengan PGP_LOCAL_PORT
// di scripts/pgportal-tunnel.sh dan LocalForward di ~/.ssh/config.
export const TUNNEL_LOCAL_PORT = 15432;

const PASSWORD_PLACEHOLDER = '<password>';

// Kartu connection string untuk tunnel SSH saja. String server (host publik:5432) sengaja tidak ditampilkan:
// PostgreSQL di VPS hanya mendengarkan localhost. VPS dan serverless memakai Token API (subdomain).
// Password selalu tersembunyi sampai pengguna menekan Tampilkan atau Salin. Endpoint reveal dicatat di server.
export function ConnCard({ slug, info, title = 'Connection string (tunnel SSH)' }: { slug: string; info: ConnInfo; title?: string }) {
  const toast = useToast();
  const cache = useRef<ConnReveal | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);

  const template = `postgresql://${info.user}:${PASSWORD_PLACEHOLDER}@localhost:${TUNNEL_LOCAL_PORT}/${info.database}?sslmode=disable`;
  const displayed = shown && cache.current ? cache.current.local.connectionString : template;

  const reveal = async (): Promise<ConnReveal> => {
    if (!cache.current) {
      cache.current = await api<ConnReveal>(`/api/databases/${encodeURIComponent(slug)}/connection`, { method: 'POST' });
    }
    return cache.current;
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  const onToggle = () =>
    run(async () => {
      if (!shown) await reveal();
      setShown(!shown);
    });

  const onCopy = () =>
    run(async () => {
      const data = await reveal();
      await navigator.clipboard.writeText(data.local.connectionString);
      toast('Disalin: DATABASE_URL (localhost)');
    });

  return (
    <Card>
      <H3>{title}</H3>
      <div className="break-all rounded-lg border border-line bg-bg p-3 font-mono text-xs">{displayed}</div>
      {info.hasPassword ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onToggle}>
            {shown ? 'Sembunyikan password' : 'Tampilkan password'}
          </Button>
          <Button size="sm" disabled={busy} onClick={onCopy}>
            Salin DATABASE_URL
          </Button>
        </div>
      ) : (
        <p className="text-sm text-warn">
          Password project ini belum tersimpan. Reset password di bagian Tindakan untuk mengaktifkan.
        </p>
      )}
      <Hint>
        String ini hanya berfungsi lewat tunnel SSH: jalankan tunnel dulu (tab Tunnel SSH), lalu biarkan terbuka. Untuk VPS
        atau serverless, pakai tab Token API.
      </Hint>
    </Card>
  );
}
