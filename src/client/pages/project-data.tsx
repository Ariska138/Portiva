import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useOutletContext } from 'react-router-dom';
import type { ProjectDetail, TableSummary } from '../../shared/dto';
import { useToast } from '../components/toast';
import { Button, Empty, H3, Hint, Input, ScrollCard, Select, ErrorText, thCls, tdCls, numCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useTables } from '../lib/queries';

export const COLUMN_TYPES = ['text', 'varchar(255)', 'integer', 'bigint', 'numeric', 'boolean', 'date', 'timestamptz', 'uuid', 'jsonb'];
const DEFAULT_MODES = [
  { value: 'none', label: 'tanpa default' },
  { value: 'now', label: 'now() (tanggal)' },
  { value: 'uuid', label: 'uuid acak' },
  { value: 'literal', label: 'nilai tetap' },
];

interface ColumnDraft {
  id: number;
  name: string;
  type: string;
  pk: boolean;
  notNull: boolean;
  defMode: string;
  defVal: string;
}

let nextId = 1;
function newColumn(preset: Partial<ColumnDraft> = {}): ColumnDraft {
  return {
    id: nextId++,
    name: '',
    type: 'text',
    pk: false,
    notNull: false,
    defMode: 'none',
    defVal: '',
    ...preset,
  };
}

// Form tambah tabel dalam <dialog> (pola yang sama dengan "Tambah baris" di editor tabel).
function CreateTableDialog({ slug, onClose }: { slug: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const [name, setName] = useState('');
  const [cols, setCols] = useState<ColumnDraft[]>(() => [newColumn({ name: 'id', type: 'bigint', pk: true, notNull: true })]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
  }, []);

  const update = (id: number, patch: Partial<ColumnDraft>) =>
    setCols((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const createMut = useMutation({
    mutationFn: () =>
      api(`/api/databases/${encodeURIComponent(slug)}/tables`, {
        method: 'POST',
        body: {
          name: name.trim(),
          columns: cols.map((c) => ({
            name: c.name.trim(),
            type: c.type,
            pk: c.pk,
            nullable: !c.notNull,
            default: { mode: c.defMode, value: c.defVal },
          })),
        },
      }),
    onSuccess: () => {
      toast(`Tabel "${name.trim()}" dibuat`);
      setError(null);
      dialogRef.current?.close(); // memicu onClose
    },
    onError: (err) => setError(messageOf(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    createMut.mutate();
  };

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-[min(96vw,60rem)] overflow-auto rounded-xl border border-line bg-panel p-0 text-text backdrop:bg-black/60"
    >
      <div className="grid gap-3 p-5">
      <H3>Tambah tabel</H3>
      <Hint>
        Tabel dibuat di schema public. Pilih tipe dari daftar. Centang PK untuk primary key (bisa lebih dari satu kolom).
      </Hint>
      <form className="grid gap-3" onSubmit={onSubmit}>
        <Input
          placeholder="nama_tabel"
          maxLength={63}
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="max-w-sm"
        />
        <div className="grid gap-2">
          {cols.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="nama_kolom"
                maxLength={63}
                value={c.name}
                onChange={(e) => update(c.id, { name: e.target.value })}
              />
              <Select value={c.type} onChange={(e) => update(c.id, { type: e.target.value })}>
                {COLUMN_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
              <label className="flex items-center gap-1 text-sm">
                <input type="checkbox" checked={c.pk} onChange={(e) => update(c.id, { pk: e.target.checked })} />
                PK
              </label>
              <label className="flex items-center gap-1 text-sm">
                <input
                  type="checkbox"
                  checked={c.notNull}
                  onChange={(e) => update(c.id, { notNull: e.target.checked })}
                />
                wajib
              </label>
              <Select value={c.defMode} onChange={(e) => update(c.id, { defMode: e.target.value })}>
                {DEFAULT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </Select>
              <Input
                placeholder="nilai"
                maxLength={200}
                value={c.defVal}
                onChange={(e) => update(c.id, { defVal: e.target.value })}
              />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCols((cs) => cs.filter((x) => x.id !== c.id))}
                aria-label="Hapus kolom"
              >
                ✕
              </Button>
            </div>
          ))}
        </div>
        <div>
          <Button variant="ghost" size="sm" onClick={() => setCols((cs) => [...cs, newColumn()])}>
            + kolom
          </Button>
        </div>
        {error && <ErrorText>{error}</ErrorText>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={() => dialogRef.current?.close()}>
            Batal
          </Button>
          <Button type="submit" disabled={createMut.isPending}>
            Buat tabel
          </Button>
        </div>
      </form>
      </div>
    </dialog>
  );
}

export default function ProjectData() {
  const p = useOutletContext<ProjectDetail>();
  const tables = useTables(p.slug);
  const [adding, setAdding] = useState(false);

  // Dialog ditutup (berhasil atau dibatalkan): lepas dari layar dan muat ulang daftar tabel.
  const onDialogClose = () => {
    setAdding(false);
    void queryClient.invalidateQueries({ queryKey: queryKeys.tables(p.slug) });
  };

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-semibold">Tabel di schema public</h3>
        <Button size="sm" onClick={() => setAdding(true)}>
          Tambah tabel
        </Button>
      </div>

      <ScrollCard>
        {tables.isError && <ErrorText>{messageOf(tables.error)}</ErrorText>}
        {tables.data && tables.data.length > 0 ? (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {[
                  { label: 'Tabel', right: false },
                  { label: 'Baris (perkiraan)', right: true },
                  { label: 'Kolom', right: true },
                  { label: 'Ukuran', right: true },
                  { label: 'Mode', right: false },
                  { label: 'Aksi', right: true },
                ].map((c) => (
                  <th key={c.label} className={`${thCls} ${c.right ? 'text-right' : ''}`}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tables.data.map((t: TableSummary) => (
                <tr key={t.name}>
                  <td className={tdCls}>
                    <Link to={`/projects/${p.slug}/data/${encodeURIComponent(t.name)}`} className="text-accent hover:underline">
                      {t.name}
                    </Link>
                  </td>
                  <td className={`${tdCls} ${numCls} text-right`}>
                    {t.estimatedRows === null ? (
                      <span className="text-muted" title="Belum pernah di-ANALYZE">belum dihitung</span>
                    ) : (
                      t.estimatedRows.toLocaleString('id-ID')
                    )}
                  </td>
                  <td className={`${tdCls} ${numCls} text-right`}>{t.columnCount}</td>
                  <td className={`${tdCls} ${numCls} text-right`}>{bytes(t.sizeBytes)}</td>
                  <td className={`${tdCls} ${t.editable ? 'text-ok' : 'text-muted'}`}>
                    {t.editable ? 'Bisa diedit' : 'Hanya baca (tanpa primary key)'}
                  </td>
                  <td className={`${tdCls} text-right`}>
                    <Link
                      to={`/projects/${p.slug}/data/${encodeURIComponent(t.name)}`}
                      className="inline-block rounded-md border border-line px-2.5 py-1 text-xs font-medium text-accent hover:underline"
                    >
                      Detail
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : tables.data ? (
          <Empty>Belum ada tabel di schema public.</Empty>
        ) : null}
      </ScrollCard>

      {adding && <CreateTableDialog slug={p.slug} onClose={onDialogClose} />}
    </div>
  );
}
