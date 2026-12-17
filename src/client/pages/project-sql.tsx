import { useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import type { ProjectDetail, SqlResult } from '../../shared/dto';
import { Button, Card, ErrorBox, H3, Hint, ScrollCard, thCls, tdCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { cellText } from '../lib/format';

// Sama dengan MAX_SQL di src/sql.ts. Batas server tetap berlaku; ini hanya untuk pesan lebih cepat.
const MAX_SQL_CHARS = 20000;
// Berkas SQL yang diimpor tidak boleh lebih besar dari ini (byte), supaya browser tidak membaca berkas raksasa.
const MAX_SQL_FILE_BYTES = 200 * 1024;

function SqlOutput({ result }: { result: SqlResult }) {
  const head = `${result.command ?? 'SQL'} · ${result.rowCount ?? 0} baris · ${result.durationMs} ms${
    result.truncated ? ' · menampilkan 500 pertama' : ''
  }`;
  if (!result.fields.length) {
    return (
      <Card>
        <p className="text-sm text-muted">{head}</p>
      </Card>
    );
  }
  return (
    <ScrollCard>
      <p className="text-sm text-muted">{head}</p>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {result.fields.map((f) => (
              <th key={f} className={thCls}>
                {f}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, i) => (
            <tr key={i}>
              {result.fields.map((f) => {
                const v = cellText(row[f]);
                return v === null ? (
                  <td key={f} className={`${tdCls} italic text-muted`}>
                    NULL
                  </td>
                ) : (
                  <td key={f} className={`${tdCls} max-w-xs truncate font-mono text-xs`} title={v}>
                    {v}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollCard>
  );
}

export default function ProjectSql() {
  const p = useOutletContext<ProjectDetail>();
  const [sql, setSql] = useState('');
  const [importNote, setImportNote] = useState<{ ok: boolean; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const run = useMutation({
    mutationFn: () => api<SqlResult>(`/api/databases/${encodeURIComponent(p.slug)}/sql`, { method: 'POST', body: { sql } }),
  });

  // Impor hanya memuat isi berkas ke editor. Tidak dijalankan: pengguna memeriksa dulu, lalu menekan Jalankan.
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_SQL_FILE_BYTES) {
      setImportNote({ ok: false, text: `Berkas terlalu besar (maks ${MAX_SQL_FILE_BYTES / 1024} KB).` });
      return;
    }
    const text = await file.text();
    if (text.length > MAX_SQL_CHARS) {
      setImportNote({ ok: false, text: `Isi berkas terlalu panjang (maks ${MAX_SQL_CHARS} karakter).` });
      return;
    }
    setSql(text);
    setImportNote({ ok: true, text: `Berkas "${file.name}" dimuat (${text.length} karakter). Periksa, lalu jalankan.` });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !run.isPending) run.mutate();
  };

  return (
    <div className="grid gap-5">
      <Card>
        <H3>SQL</H3>
        <textarea
          rows={10}
          spellCheck={false}
          placeholder="SELECT * FROM nama_tabel LIMIT 20;"
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={onKeyDown}
          className="w-full rounded-lg border border-line bg-bg p-3 font-mono text-sm text-text focus:border-accent focus:outline-none"
        />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={run.isPending} onClick={() => run.mutate()}>
            Jalankan (Ctrl/Cmd+Enter)
          </Button>
          <Button size="sm" variant="ghost" onClick={() => fileRef.current?.click()}>
            Impor file .sql
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".sql,text/plain,application/sql"
            className="hidden"
            onChange={(e) => void onFile(e)}
          />
        </div>
        {importNote && <p className={`text-sm ${importNote.ok ? 'text-muted' : 'text-crit'}`}>{importNote.text}</p>}
        <Hint>
          Dijalankan sebagai role project, hanya di database ini. Batas waktu 15 detik. Maksimal 500 baris ditampilkan.
          Setiap run dicatat di log.
        </Hint>
      </Card>

      {run.isPending && <p className="text-sm text-muted">Menjalankan...</p>}
      {run.isError && <ErrorBox>{messageOf(run.error)}</ErrorBox>}
      {run.data && <SqlOutput result={run.data} />}
    </div>
  );
}
