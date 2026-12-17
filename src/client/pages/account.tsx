import { useState } from 'react';
import { useClerk } from '@clerk/react';
import { useMutation } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import type { McpTokenCreated } from '../../shared/dto';
import { Modal } from '../components/modal';
import { useToast } from '../components/toast';
import { TabBar } from '../components/tabs';
import { Button, Card, Empty, ErrorText, H3, Hint, Input, inputCls, PageTitle, ScrollCard, tdCls, thCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { dt } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useMcpTokens, useMe, useSshKeys } from '../lib/queries';

function mcpConfig(endpoint: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'finlupdb': {
          command: 'npx',
          args: [
            '-y',
            'mcp-remote',
            endpoint,
            '--header',
            `Authorization: Bearer ${token}`,
          ],
        },
      },
    },
    null,
    2,
  );
}

// Klien yang mendukung OAuth cukup memakai endpoint. mcp-remote membuka browser untuk login dan persetujuan.
function mcpConfigOAuth(endpoint: string): string {
  return JSON.stringify(
    { mcpServers: { 'finlupdb': { command: 'npx', args: ['-y', 'mcp-remote', endpoint] } } },
    null,
    2,
  );
}

const MCP_PROMPT = `Kamu terhubung ke database PostgreSQL melalui MCP server "finlupdb".

Aturan kerja:
1. Panggil list_projects untuk menemukan slug project. Setelah itu gunakan search_schema dan describe_table sebelum menulis query. Jangan mengarang nama tabel atau kolom.
2. Untuk akun non-developer, baca data lewat sample_rows. Tool SQL bebas (run_read_query, run_write_query) hanya tersedia untuk developer.
3. Sebelum mengubah data, jelaskan rencana perubahan dan minta konfirmasi pengguna. Jangan pernah menjalankan DDL (CREATE/ALTER/DROP/TRUNCATE) atau perintah administratif.
4. Jangan meminta connection string, password, atau kredensial database. Akses data hanya lewat tool MCP.
5. Jika hasil terpotong (truncated=true), persempit query dengan WHERE atau LIMIT, lalu ulangi.
6. Laporkan error apa adanya; jangan mengulang perintah yang sama tanpa perubahan.`;

function CopyBlock({ text, label, toast }: { text: string; label: string; toast: (m: string) => void }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} disalin`);
    } catch {
      toast(`Gagal menyalin ${label.toLowerCase()}. Salin manual dari kotaknya.`);
    }
  };
  return (
    <div className="grid gap-2">
      <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-line bg-bg p-3 text-xs">{text}</pre>
      <div>
        <Button variant="ghost" size="sm" onClick={() => void copy()}>
          Salin {label.toLowerCase()}
        </Button>
      </div>
    </div>
  );
}

type IntegrationId = 'oauth' | 'pat' | 'prompt';
const INTEGRATIONS: { id: IntegrationId; label: string; hint: string }[] = [
  { id: 'oauth', label: 'OAuth (disarankan)', hint: 'Tidak perlu token. Login dan persetujuan dilakukan di browser saat pertama kali terhubung.' },
  { id: 'pat', label: 'Token PAT', hint: 'Untuk klien yang tidak mendukung OAuth. Token dikirim lewat header Authorization.' },
  { id: 'prompt', label: 'Prompt agent', hint: 'Tempel ke instruksi sistem agent agar memakai tool MCP dengan aman.' },
];

// Popup integrasi. Isi konfigurasi PAT memakai token yang baru dibuat bila ada (hanya tampil sekali).
function IntegrationBody({
  id,
  endpoint,
  token,
  toast,
}: {
  id: IntegrationId;
  endpoint: string;
  token: string | null;
  toast: (m: string) => void;
}) {
  const info = INTEGRATIONS.find((i) => i.id === id)!;
  return (
    <div className="grid gap-3">
      <Hint>{info.hint}</Hint>
      {id === 'oauth' && <CopyBlock text={mcpConfigOAuth(endpoint)} label="Konfigurasi OAuth" toast={toast} />}
      {id === 'pat' && (
        <>
          {!token && (
            <Hint>Belum ada token yang baru dibuat di halaman ini. Ganti &lt;token&gt; dengan token PAT Anda.</Hint>
          )}
          <CopyBlock text={mcpConfig(endpoint, token ?? '<token>')} label="Konfigurasi PAT" toast={toast} />
        </>
      )}
      {id === 'prompt' && <CopyBlock text={MCP_PROMPT} label="Prompt agent" toast={toast} />}
    </div>
  );
}

// Popup buat token: nama token, lalu token ditampilkan sekali di dalam popup yang sama.
function CreateTokenBody({ onCreated }: { onCreated: (t: McpTokenCreated) => void }) {
  const toast = useToast();
  const [name, setName] = useState('Agent AI');
  const [created, setCreated] = useState<McpTokenCreated | null>(null);

  const createMut = useMutation({
    mutationFn: () => api<McpTokenCreated>('/api/mcp/tokens', { method: 'POST', body: { name } }),
    onSuccess: (token) => {
      setCreated(token);
      onCreated(token);
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens });
    },
    onError: (err) => toast(messageOf(err)),
  });

  if (created) {
    return (
      <div className="grid gap-2 rounded-lg border border-line bg-bg p-3">
        <p className="text-sm">
          Token baru untuk <strong>{created.name}</strong> (hanya tampil sekarang):
        </p>
        <code className="break-all rounded bg-bg p-2 text-xs">{created.token}</code>
        <Hint>Simpan token di konfigurasi agent. Setelah popup ditutup, token tidak bisa ditampilkan lagi.</Hint>
      </div>
    );
  }

  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        createMut.mutate();
      }}
    >
      <Hint>Token berlaku 365 hari dan memberi akses baca dan tulis ke semua project milik akun ini.</Hint>
      <label className="grid gap-1 text-sm">
        Nama token
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      </label>
      <div className="flex justify-end">
        <Button type="submit" disabled={createMut.isPending || name.trim() === ''}>
          Buat token MCP
        </Button>
      </div>
    </form>
  );
}

function McpTab() {
  const tokens = useMcpTokens();
  const toast = useToast();
  const endpoint = `${window.location.origin}/mcp`;
  const [popup, setPopup] = useState<'create' | IntegrationId | null>(null);
  const [latest, setLatest] = useState<McpTokenCreated | null>(null);

  const revokeMut = useMutation({
    mutationFn: (id: number) => api(`/api/mcp/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: (_res, id) => {
      if (latest?.id === id) setLatest(null);
      toast('Token MCP dicabut');
      void queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens });
    },
    onError: (err) => toast(messageOf(err)),
  });

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-1">
          <H3>Token MCP</H3>
          <Hint>Hubungkan agent AI eksternal ke database project Anda. Token dan konfigurasi integrasi tersedia lewat tombol di bawah.</Hint>
        </div>
        <Button onClick={() => setPopup('create')}>Buat token</Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {INTEGRATIONS.map((i) => (
          <Button key={i.id} variant="ghost" size="sm" onClick={() => setPopup(i.id)}>
            Integrasi: {i.label}
          </Button>
        ))}
      </div>

      <ScrollCard>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-muted">
              <th className={thCls}>Nama</th>
              <th className={thCls}>Prefix</th>
              <th className={thCls}>Dibuat</th>
              <th className={thCls}>Terakhir dipakai</th>
              <th className={thCls}>Kedaluwarsa</th>
              <th className={thCls} />
            </tr>
          </thead>
          <tbody>
            {tokens.data?.length === 0 && <Empty colSpan={6}>Belum ada token MCP.</Empty>}
            {tokens.data?.map((token) => (
              <tr key={token.id} className="border-t border-line">
                <td className={tdCls}>{token.name}</td>
                <td className={tdCls}>{token.prefix}…</td>
                <td className={tdCls}>{dt(token.createdAt)}</td>
                <td className={tdCls}>{dt(token.lastUsedAt)}</td>
                <td className={tdCls}>{dt(token.expiresAt)}</td>
                <td className={tdCls}>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={revokeMut.isPending}
                    onClick={() => {
                      if (window.confirm(`Cabut token "${token.name}"? Agent yang memakainya langsung ditolak.`)) {
                        revokeMut.mutate(token.id);
                      }
                    }}
                  >
                    Cabut
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollCard>
      {tokens.isError && <ErrorText>{messageOf(tokens.error)}</ErrorText>}

      {popup === 'create' && (
        <Modal title="Buat token MCP" onClose={() => setPopup(null)}>
          {() => <CreateTokenBody onCreated={setLatest} />}
        </Modal>
      )}
      {popup && popup !== 'create' && (
        <Modal title={`Integrasi: ${INTEGRATIONS.find((i) => i.id === popup)?.label ?? ''}`} onClose={() => setPopup(null)}>
          {() => (
            <IntegrationBody id={popup} endpoint={endpoint} token={latest?.token ?? null} toast={toast} />
          )}
        </Modal>
      )}
    </div>
  );
}

function ProfileTab() {
  const me = useMe();
  const clerk = useClerk();
  const [error, setError] = useState<string | null>(null);

  const openProfile = () => {
    setError(null);
    try {
      clerk.openUserProfile();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  return (
    <Card>
      {me.data && (
        <p className="text-sm">
          Masuk sebagai <strong>{me.data.username}</strong>
        </p>
      )}
      {me.isError && <ErrorText>{messageOf(me.error)}</ErrorText>}
      <Hint>Password dan keamanan akun dikelola lewat Clerk.</Hint>
      <div>
        <Button onClick={openProfile}>Kelola akun &amp; ganti password</Button>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}

// Kunci SSH untuk membuka tunnel ke database (satu baris public key per perangkat).
function SshKeysTab() {
  const toast = useToast();
  const keys = useSshKeys();
  const me = useMe();
  const [label, setLabel] = useState('');
  const [publicKey, setPublicKey] = useState('');
  const [forUser, setForUser] = useState('');
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.sshKeys });

  const addMut = useMutation({
    mutationFn: () => {
      const target = forUser.trim();
      return api('/api/ssh-keys', {
        method: 'POST',
        body: { label: label.trim(), publicKey: publicKey.trim(), ...(target ? { username: target } : {}) },
      });
    },
    onSuccess: () => {
      setLabel('');
      setPublicKey('');
      setForUser('');
      setError(null);
      toast('Kunci SSH ditambahkan.');
      void refresh();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const revokeMut = useMutation({
    mutationFn: (id: number) => api(`/api/ssh-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('Kunci dicabut.');
      void refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const active = (keys.data?.items ?? []).filter((k) => !k.revokedAt);

  return (
    <Card>
      <H3>Kunci SSH untuk tunnel database</H3>
      <Hint>
        Tempelkan public key (isi file .pub), satu baris per perangkat. Jangan tempelkan private key. Kunci ini hanya bisa membuka
        tunnel ke PostgreSQL di server, bukan shell. Bisa juga untuk rekan: isi username akun portal mereka (harus sudah terdaftar).
      </Hint>
      {keys.isError && <ErrorText>{messageOf(keys.error)}</ErrorText>}
      {active.length === 0 ? (
        <Empty>Belum ada kunci.</Empty>
      ) : (
        <ul className="grid gap-2 text-sm">
          {active.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-2">
              <strong>{k.label}</strong>
              {k.username !== me.data?.username && <span className="text-xs text-muted">untuk {k.username}</span>}
              <span className="text-muted">{k.keyType}</span>
              <code className="rounded bg-bg px-1.5 py-0.5 text-xs">{k.fingerprint}</code>
              <span className="text-xs text-muted">{k.projectSlug ? `project: ${k.projectSlug}` : 'semua project'}</span>
              <span className="text-xs text-muted">{dt(k.createdAt)}</span>
              {k.addedBy && k.addedBy !== k.username && <span className="text-xs text-muted">didaftarkan oleh {k.addedBy}</span>}
              <Button variant="danger" size="sm" disabled={revokeMut.isPending} onClick={() => revokeMut.mutate(k.id)}>
                Cabut
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          addMut.mutate();
        }}
      >
        <Input
          placeholder="Username rekan (kosongkan = akun saya)"
          maxLength={64}
          value={forUser}
          onChange={(e) => setForUser(e.target.value)}
        />
        <Input placeholder="Label perangkat, mis. Laptop kantor" maxLength={80} required value={label} onChange={(e) => setLabel(e.target.value)} />
        <textarea
          className={inputCls}
          rows={3}
          placeholder="ssh-ed25519 AAAA... komentar"
          required
          value={publicKey}
          onChange={(e) => setPublicKey(e.target.value)}
        />
        <div>
          <Button type="submit" disabled={addMut.isPending}>
            Tambah kunci
          </Button>
        </div>
      </form>
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}

type AccountTab = 'profil' | 'mcp' | 'ssh';
const ACCOUNT_TABS: { id: AccountTab; label: string }[] = [
  { id: 'profil', label: 'Profil' },
  { id: 'mcp', label: 'MCP' },
  { id: 'ssh', label: 'SSH' },
];

export default function AccountPage() {
  // Tab bisa dibuka langsung lewat ?tab=ssh (mis. dari tombol di halaman Tunnel SSH project).
  const [params] = useSearchParams();
  const [tab, setTab] = useState<AccountTab>(() => (params.get('tab') === 'ssh' ? 'ssh' : 'profil'));
  return (
    <div className="grid gap-6">
      <PageTitle title="Akun" />
      <TabBar tabs={ACCOUNT_TABS} value={tab} onChange={setTab} />
      {tab === 'profil' ? <ProfileTab /> : tab === 'mcp' ? <McpTab /> : <SshKeysTab />}
    </div>
  );
}
