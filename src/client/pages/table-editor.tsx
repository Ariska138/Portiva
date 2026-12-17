import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { ColumnInfo, RowsPage } from '../../shared/dto';
import { useToast } from '../components/toast';
import { Button, Crumbs, Empty, ErrorText, Hint, Input, Pager, PageTitle, ScrollCard, thCls, tdCls, btnClass } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { cellText } from '../lib/format';
import { queryClient } from '../lib/query';
import { useRows } from '../lib/queries';
import { useProjectEvents } from '../lib/realtime';

type Row = Record<string, unknown>;
type DialogState = { mode: 'insert' } | { mode: 'edit'; row: Row };

const rowsPath = (slug: string, table: string) =>
  `/api/databases/${encodeURIComponent(slug)}/tables/${encodeURIComponent(table)}/rows`;

export default function TableEditorPage() {
  const { slug = '', table = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const page = Math.max(Number(params.get('page')) || 1, 1);
  const rows = useRows(slug, table, { q, page });
  const toast = useToast();
  const [searchText, setSearchText] = useState(q);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const dialogOpenRef = useRef(false);
  dialogOpenRef.current = dialog !== null;

  // Perubahan dari editor lain. Saat dialog terbuka, jangan muat ulang (agar isian tidak hilang).
  useProjectEvents(slug, (ev) => {
    if (ev.table !== table) return;
    if (dialogOpenRef.current) {
      toast('Ada perubahan dari editor lain. Tutup dialog lalu muat ulang untuk melihatnya.');
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['projects', slug, 'tables', table] });
  });

  const deleteMut = useMutation({
    mutationFn: (row: Row) => {
      const data = rows.data;
      const pk: Row = {};
      for (const name of data?.pk ?? []) pk[name] = row[name];
      return api(rowsPath(slug, table), { method: 'DELETE', body: { pk } });
    },
    onSuccess: () => {
      toast('Baris dihapus');
      void queryClient.invalidateQueries({ queryKey: ['projects', slug, 'tables', table] });
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    const t = searchText.trim();
    setParams(t ? { q: t, page: '1' } : { page: '1' });
  };

  const onDelete = (row: Row) => {
    const data = rows.data;
    if (!data) return;
    const label = data.pk.map((k) => `${k}=${row[k]}`).join(', ');
    if (!window.confirm(`Hapus baris (${label}) dari tabel ${table}?\nTindakan ini tidak bisa dibatalkan.`)) return;
    deleteMut.mutate(row);
  };

  const data: RowsPage | undefined = rows.data;
  const pages = data ? Math.max(Math.ceil(data.total / data.limit), 1) : 1;
  const pageLink = (p: number) => {
    const next = new URLSearchParams();
    if (q) next.set('q', q);
    next.set('page', String(p));
    return `?${next}`;
  };

  return (
    <div className="grid gap-5">
      <Crumbs
        items={[
          { to: '/projects', text: 'Projects' },
          { to: `/projects/${slug}`, text: slug },
          { to: `/projects/${slug}/data`, text: 'Data' },
          { text: table },
        ]}
      />
      <PageTitle title={table}>
        {data && <span className="text-sm text-muted">{data.total} baris</span>}
      </PageTitle>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-panel p-4">
        <form className="flex flex-wrap items-center gap-2" onSubmit={onSearch}>
          <Input
            name="q"
            placeholder="Cari di semua kolom…"
            maxLength={100}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            className="w-64"
          />
          <Button type="submit" size="sm">
            Cari
          </Button>
          {q && (
            <Link to={`/projects/${slug}/data/${encodeURIComponent(table)}`} className={btnClass('ghost', 'sm')}>
              Reset
            </Link>
          )}
        </form>
        {data?.editable ? (
          <Button size="sm" onClick={() => setDialog({ mode: 'insert' })}>
            Tambah baris
          </Button>
        ) : (
          data && <Hint>Tabel tanpa primary key: hanya baca.</Hint>
        )}
      </div>

      {rows.isError && <ErrorText>{messageOf(rows.error)}</ErrorText>}

      <ScrollCard>
        {data && (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {data.columns.map((c) => (
                  <th key={c.name} className={thCls}>
                    <div className="flex items-center gap-1 normal-case text-text">
                      {c.name}
                      {data.pk.includes(c.name) && <span title="Primary key">🔑</span>}
                    </div>
                    <div className="font-normal normal-case text-muted">
                      {c.type}
                      {c.notnull ? ' · NOT NULL' : ''}
                    </div>
                  </th>
                ))}
                {data.editable && <th className={thCls}>Aksi</th>}
              </tr>
            </thead>
            <tbody>
              {data.rows.length ? (
                data.rows.map((row, i) => (
                  <tr key={i}>
                    {data.columns.map((c) => {
                      const v = cellText(row[c.name]);
                      return v === null ? (
                        <td key={c.name} className={`${tdCls} italic text-muted`}>
                          NULL
                        </td>
                      ) : (
                        <td key={c.name} className={`${tdCls} max-w-xs truncate font-mono text-xs`} title={v}>
                          {v}
                        </td>
                      );
                    })}
                    {data.editable && (
                      <td className={tdCls}>
                        <div className="flex gap-2">
                          <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: 'edit', row })}>
                            Ubah
                          </Button>
                          <Button variant="danger" size="sm" disabled={deleteMut.isPending} onClick={() => onDelete(row)}>
                            Hapus
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              ) : (
                <Empty colSpan={data.columns.length + (data.editable ? 1 : 0)}>
                  {q ? 'Tidak ada baris yang cocok.' : 'Tabel kosong.'}
                </Empty>
              )}
            </tbody>
          </table>
        )}
        {!data && !rows.isError && <p className="text-sm text-muted">Memuat baris…</p>}
      </ScrollCard>

      {data && <Pager page={page} pages={pages} linkFor={pageLink} />}

      {data && dialog && (
        <RowDialog
          key={dialog.mode === 'edit' ? JSON.stringify(dialog.row) : 'insert'}
          state={dialog}
          table={table}
          data={data}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void queryClient.invalidateQueries({ queryKey: ['projects', slug, 'tables', table] });
          }}
          slug={slug}
        />
      )}
    </div>
  );
}

interface RowDialogProps {
  state: DialogState;
  table: string;
  data: RowsPage;
  slug: string;
  onClose: () => void;
  onSaved: () => void;
}

interface FieldState {
  value: string;
  isNull: boolean;
  initial: string;
  initialNull: boolean;
}

function initialField(col: ColumnInfo, row: Row | null): FieldState {
  const raw = row ? row[col.name] : undefined;
  const isNull = row ? raw === null : false;
  const text = row && raw !== null ? (cellText(raw) ?? '') : '';
  return { value: text, isNull, initial: text, initialNull: isNull };
}

function RowDialog({ state, table, data, slug, onClose, onSaved }: RowDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const isEdit = state.mode === 'edit';
  const row = isEdit ? state.row : null;
  const pkSet = new Set(data.pk);

  const [fields, setFields] = useState<Record<string, FieldState>>(() =>
    Object.fromEntries(data.columns.map((c) => [c.name, initialField(c, row)])),
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (d && !d.open) d.showModal();
  }, []);

  const mut = useMutation({
    mutationFn: (body: { values: Row; pk?: Row }) =>
      isEdit
        ? api(rowsPath(slug, table), { method: 'PATCH', body: { pk: body.pk, values: body.values } })
        : api(rowsPath(slug, table), { method: 'POST', body: { values: body.values } }),
    onSuccess: () => {
      toast(isEdit ? 'Baris diperbarui' : 'Baris ditambahkan');
      onSaved();
    },
    onError: (err) => setError(messageOf(err)),
  });

  const setField = (name: string, patch: Partial<FieldState>) =>
    setFields((f) => ({ ...f, [name]: { ...f[name], ...patch } }));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const values: Row = {};
    const pk: Row = {};
    for (const col of data.columns) {
      const f = fields[col.name];
      const current: string | null = f.isNull ? null : f.value;
      if (pkSet.has(col.name)) {
        if (isEdit && row) pk[col.name] = row[col.name];
        continue;
      }
      if (!isEdit) {
        if (f.isNull) values[col.name] = null;
        else if (current === '' && col.hasDefault) continue;
        else values[col.name] = current;
      } else {
        const before = f.initialNull ? null : f.initial;
        if (current !== before) values[col.name] = current;
      }
    }
    if (isEdit && Object.keys(values).length === 0) {
      setError('Tidak ada perubahan.');
      return;
    }
    mut.mutate({ values, pk: isEdit ? pk : undefined });
  };

  const title = isEdit ? `Ubah baris di ${table}` : `Tambah baris ke ${table}`;

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      className="m-auto w-[min(92vw,36rem)] rounded-xl border border-line bg-panel p-0 text-text backdrop:bg-black/60"
    >
      <form className="grid gap-3 p-5" onSubmit={onSubmit}>
        <h3 className="text-base font-semibold">{title}</h3>
        {data.columns.map((c) => {
          const f = fields[c.name];
          const isPk = pkSet.has(c.name);
          const disabled = (isEdit && isPk) || f.isNull;
          return (
            <div key={c.name} className="grid gap-1">
              <label htmlFor={`f-${c.name}`} className="text-xs text-muted">
                {`${c.name} · ${c.type}${c.notnull ? ' · NOT NULL' : ''}${isPk ? ' · PK' : ''}`}
              </label>
              <Input
                id={`f-${c.name}`}
                value={f.value}
                disabled={disabled}
                onChange={(e) => setField(c.name, { value: e.target.value })}
                placeholder={c.hasDefault && !isEdit ? 'kosong = pakai default' : c.type}
              />
              {!c.notnull && (
                <label className="flex items-center gap-1.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={f.isNull}
                    onChange={(e) => setField(c.name, { isNull: e.target.checked })}
                  />
                  NULL
                </label>
              )}
            </div>
          );
        })}
        {error && <ErrorText>{error}</ErrorText>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={() => dialogRef.current?.close()}>
            Batal
          </Button>
          <Button type="submit" disabled={mut.isPending}>
            {isEdit ? 'Simpan' : 'Tambah'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
