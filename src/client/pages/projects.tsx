import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { Managed, ProjectCreated, ProjectListItem } from '../../shared/dto';
import { ConnCard } from '../components/conn-card';
import { useToast } from '../components/toast';
import { Button, Card, Empty, H3, Hint, Input, ManagedBadge, PageTitle, ScrollCard, Select, thCls, tdCls, numCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes, dt } from '../lib/format';
import { DEFAULT_PLAN_BYTES, PLAN_OPTIONS } from '../lib/plans';
import { queryClient, queryKeys } from '../lib/query';
import { useProjects } from '../lib/queries';

interface Created {
  title: string;
  info: ProjectCreated;
}

type ManagedFilter = 'all' | Managed;
type ExistFilter = 'all' | 'ok' | 'missing';
type SortKey = 'slug' | 'createdAt' | 'size';
type SortDir = 'asc' | 'desc';

const SORT_LABEL: Record<SortKey, string> = {
  slug: 'Nama',
  createdAt: 'Tanggal dibuat',
  size: 'Ukuran',
};

function toConnInfo(c: ProjectCreated) {
  return { user: c.user, database: c.database, host: c.host, port: c.port, sslmode: c.sslmode, hasPassword: true };
}

function sizeOf(r: ProjectListItem): number | null {
  if (r.sizeBytes === null || r.sizeBytes === '') return null;
  const n = Number(r.sizeBytes);
  return Number.isFinite(n) ? n : null;
}

export default function ProjectsPage() {
  const projects = useProjects();
  const [created, setCreated] = useState<Created | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);

  const [q, setQ] = useState('');
  const [managedFilter, setManagedFilter] = useState<ManagedFilter>('all');
  const [existFilter, setExistFilter] = useState<ExistFilter>('all');
  const [sortKey, setSortKey] = useState<SortKey>('slug');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const all = projects.data ?? [];
  const filtersActive = q.trim() !== '' || managedFilter !== 'all' || existFilter !== 'all';

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = all.filter((r) => {
      if (managedFilter !== 'all' && r.managed !== managedFilter) return false;
      if (existFilter === 'ok' && !r.exists) return false;
      if (existFilter === 'missing' && r.exists) return false;
      if (!needle) return true;
      return [r.slug, r.database, r.role, r.note].some((s) => s.toLowerCase().includes(needle));
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortKey === 'size') {
        const av = sizeOf(a);
        const bv = sizeOf(b);
        // Ukuran kosong selalu di akhir, apa pun arahnya.
        if (av === null || bv === null) {
          if (av === bv) return 0;
          return av === null ? 1 : -1;
        }
        return (av - bv) * dir;
      }
      if (sortKey === 'createdAt') return (Date.parse(a.createdAt) - Date.parse(b.createdAt)) * dir;
      return a.slug.localeCompare(b.slug) * dir;
    });
  }, [all, q, managedFilter, existFilter, sortKey, sortDir]);

  const resetFilters = () => {
    setQ('');
    setManagedFilter('all');
    setExistFilter('all');
  };

  return (
    <div className="grid gap-6">
      <PageTitle title="Projects" />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-muted">
          {projects.data ? `${rows.length} dari ${all.length} project` : ''}
        </div>
        <Button onClick={() => setDialogOpen(true)}>Tambah project</Button>
      </div>

      {created && (
        <ConnCard slug={created.info.slug} info={toConnInfo(created.info)} title={created.title} />
      )}

      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            className="min-w-[14rem] flex-1"
            placeholder="Cari nama, database, role, atau catatan"
            aria-label="Cari project"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <Select
            className="w-auto"
            aria-label="Filter jenis"
            value={managedFilter}
            onChange={(e) => setManagedFilter(e.target.value as ManagedFilter)}
          >
            <option value="all">Semua jenis</option>
            <option value="created">Dibuat portal</option>
            <option value="imported">Didaftarkan</option>
          </Select>
          <Select
            className="w-auto"
            aria-label="Filter status project"
            value={existFilter}
            onChange={(e) => setExistFilter(e.target.value as ExistFilter)}
          >
            <option value="all">Semua status</option>
            <option value="ok">Ada di server</option>
            <option value="missing">Tidak ada di server</option>
          </Select>
          <Select
            className="w-auto"
            aria-label="Urutkan berdasarkan"
            value={sortKey}
            onChange={(e) => setSortKey(e.target.value as SortKey)}
          >
            {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
              <option key={k} value={k}>
                Urut: {SORT_LABEL[k]}
              </option>
            ))}
          </Select>
          <Button
            variant="ghost"
            aria-label={sortDir === 'asc' ? 'Urutan naik, klik untuk turun' : 'Urutan turun, klik untuk naik'}
            onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
          >
            {sortDir === 'asc' ? 'Naik ↑' : 'Turun ↓'}
          </Button>
          {filtersActive && (
            <Button variant="ghost" onClick={resetFilters}>
              Reset filter
            </Button>
          )}
        </div>
      </Card>

      <ScrollCard>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Nama', 'Database / Role', 'Ukuran', 'Dibuat', 'Catatan'].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.slug}>
                <td className={tdCls}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link to={`/projects/${r.slug}`} className="font-medium text-accent hover:underline">
                      {r.slug}
                    </Link>
                    <ManagedBadge managed={r.managed} />
                  </div>
                  {!r.exists && <div className="text-xs text-crit">database tidak ada di server</div>}
                </td>
                <td className={tdCls}>
                  <div>{r.database}</div>
                  <div className="text-xs text-muted">{r.role}</div>
                </td>
                <td className={`${tdCls} ${numCls} text-right`}>{bytes(r.sizeBytes)}</td>
                <td className={`${tdCls} ${numCls}`}>{dt(r.createdAt)}</td>
                <td className={tdCls}>{r.note || '–'}</td>
              </tr>
            ))}
            {projects.data && all.length === 0 && <Empty colSpan={5}>Belum ada project.</Empty>}
            {projects.data && all.length > 0 && rows.length === 0 && (
              <Empty colSpan={5}>Tidak ada project yang cocok dengan filter.</Empty>
            )}
          </tbody>
        </table>
        {projects.isError && <p className="text-sm text-crit">{messageOf(projects.error)}</p>}
      </ScrollCard>

      <AddProjectDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onDone={(c) => {
          setDialogOpen(false);
          setCreated(c);
        }}
      />
    </div>
  );
}

interface AddDialogProps {
  open: boolean;
  onClose: () => void;
  onDone: (c: Created) => void;
}

function AddProjectDialog({ open, onClose, onDone }: AddDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      className="m-auto w-[min(92vw,36rem)] rounded-xl border border-line bg-panel p-0 text-text backdrop:bg-black/60"
    >
      {/* Isi dialog hanya dirender saat terbuka, sehingga isian selalu kosong setiap dibuka. */}
      {open && <AddProjectBody onClose={onClose} onDone={onDone} />}
    </dialog>
  );
}

function AddProjectBody({ onClose, onDone }: Omit<AddDialogProps, 'open'>) {
  const toast = useToast();
  const [tab, setTab] = useState<'create' | 'import'>('create');

  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [plan, setPlan] = useState(String(DEFAULT_PLAN_BYTES));
  const [iName, setIName] = useState('');
  const [iDb, setIDb] = useState('');
  const [iNote, setINote] = useState('');

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.projects });

  const createMut = useMutation({
    mutationFn: () => api<ProjectCreated>('/api/databases', { method: 'POST', body: { name: name.trim(), note: note.trim(), plan: Number(plan) } }),
    onSuccess: (data) => {
      refresh();
      onDone({ title: `Project "${data.slug}" siap`, info: data });
    },
    onError: (err) => toast(messageOf(err)),
  });

  const importMut = useMutation({
    mutationFn: () =>
      api<ProjectCreated>('/api/databases/import', {
        method: 'POST',
        body: { name: iName.trim(), database: iDb.trim(), note: iNote.trim() },
      }),
    onSuccess: (data) => {
      refresh();
      onDone({ title: `Database "${data.database}" terdaftar sebagai "${data.slug}"`, info: data });
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onCreate = (e: FormEvent) => {
    e.preventDefault();
    createMut.mutate();
  };
  const onImport = (e: FormEvent) => {
    e.preventDefault();
    importMut.mutate();
  };

  const tabCls = (active: boolean) =>
    `flex-1 rounded-lg px-3 py-1.5 text-sm font-medium ${active ? 'bg-accent text-white' : 'text-muted hover:bg-line'}`;

  return (
    <div className="grid gap-4 p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold">Tambah project</h3>
        <Button variant="ghost" size="sm" onClick={onClose}>
          Tutup
        </Button>
      </div>

      <div role="tablist" className="flex gap-1 rounded-lg border border-line p-1">
        <button type="button" role="tab" aria-selected={tab === 'create'} className={tabCls(tab === 'create')} onClick={() => setTab('create')}>
          Buat baru
        </button>
        <button type="button" role="tab" aria-selected={tab === 'import'} className={tabCls(tab === 'import')} onClick={() => setTab('import')}>
          Daftarkan yang ada
        </button>
      </div>

      {tab === 'create' ? (
        <form className="grid gap-3" onSubmit={onCreate}>
          <Input
            placeholder="nama_project (a-z, 0-9, _)"
            pattern="[a-z][a-z0-9_]{2,30}"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Input placeholder="Catatan (opsional)" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          <label className="grid gap-1 text-sm">
            Paket storage
            <Select value={plan} onChange={(e) => setPlan(e.target.value)} aria-label="Paket storage">
              {PLAN_OPTIONS.map((o) => (
                <option key={o.bytes} value={o.bytes}>
                  {o.label} (Rp {o.rate}/jam)
                </option>
              ))}
            </Select>
          </label>
          <div className="flex items-center justify-between gap-3">
            <Hint>Password hanya ditampilkan sekali. Reset password untuk mendapatkan connection string baru. Tagihan per jam mengikuti paket.</Hint>
            <Button type="submit" disabled={createMut.isPending}>
              Generate
            </Button>
          </div>
        </form>
      ) : (
        <form className="grid gap-3" onSubmit={onImport}>
          <Input
            placeholder="nama project, mis. quran_insight"
            pattern="[a-z][a-z0-9_]{2,30}"
            required
            value={iName}
            onChange={(e) => setIName(e.target.value)}
          />
          <Input placeholder="nama database di server" required value={iDb} onChange={(e) => setIDb(e.target.value)} />
          <Input placeholder="Catatan (opsional)" maxLength={200} value={iNote} onChange={(e) => setINote(e.target.value)} />
          <div className="flex items-center justify-between gap-3">
            <Hint>Database tidak dibuat ulang dan datanya tidak diubah. Password role aplikasi tidak berubah.</Hint>
            <Button type="submit" disabled={importMut.isPending}>
              Daftarkan
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
