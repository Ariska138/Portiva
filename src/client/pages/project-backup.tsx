import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import type { BackupRow, BackupState, ProjectDetail } from '../../shared/dto';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorText, H3, Hint, ScrollCard, Select, thCls, tdCls, numCls } from '../components/ui';
import { api, fetchBlobUrl } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes, dt } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useBackup } from '../lib/queries';

function scheduleText(s: BackupState['schedule']): string {
  if (!s.enabled) return 'Backup terjadwal nonaktif.';
  const next = s.nextRunAt ? `Berikutnya: ${dt(s.nextRunAt)}` : '';
  const last = s.lastStatus
    ? ` · terakhir: ${s.lastStatus === 'ok' ? 'berhasil' : 'gagal'} ${dt(s.lastRunAt)}`
    : '';
  return `${next}${last}`;
}

export default function ProjectBackup() {
  const p = useOutletContext<ProjectDetail>();
  const toast = useToast();
  const state = useBackup(p.slug);
  const base = `/api/databases/${encodeURIComponent(p.slug)}/backup`;

  // Pilihan jadwal di form. Nilai awal diisi dari server saat data pertama tiba.
  const [enabled, setEnabled] = useState<'0' | '1'>('0');
  const [loadedOnce, setLoadedOnce] = useState(false);
  if (state.data && !loadedOnce) {
    setEnabled(state.data.schedule.enabled ? '1' : '0');
    setLoadedOnce(true);
  }

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.backup(p.slug) });
  const offsiteReady = state.data?.offsiteReady ?? true;

  const saveMut = useMutation({
    mutationFn: () => api(`${base}/schedule`, { method: 'PUT', body: { enabled: enabled === '1' } }),
    onSuccess: () => {
      toast('Jadwal disimpan');
      void refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const runMut = useMutation({
    mutationFn: () => api<{ status: string }>(`${base}/run`, { method: 'POST' }),
    onSuccess: (r) =>
      toast(
        r.status === 'ok'
          ? 'Backup berhasil'
          : r.status === 'skipped'
            ? 'Database kosong, backup dilewati'
            : 'Backup gagal, lihat riwayat',
      ),
    onError: (err) => toast(messageOf(err)),
    onSettled: () => void refresh(),
  });

  const delMut = useMutation({
    mutationFn: (id: number) => api(`${base}/${id}`, { method: 'DELETE' }),
    onSuccess: () => void refresh(),
    onError: (err) => toast(messageOf(err)),
  });

  // Pemulihan menimpa database. Pengguna wajib mengetik nama database sebagai konfirmasi.
  const restoreMut = useMutation({
    mutationFn: (vars: { id: number; confirm: string }) =>
      api<{ safetyBackupId: number | null }>(`${base}/${vars.id}/restore`, {
        method: 'POST',
        body: { confirm: vars.confirm },
      }),
    onSuccess: () => {
      toast('Restore berhasil. Backup pengaman dibuat sebelum restore.');
      void queryClient.invalidateQueries({ queryKey: ['projects', p.slug] });
    },
    onError: (err) => toast(messageOf(err)),
    onSettled: () => void refresh(),
  });

  const restore = (b: BackupRow) => {
    const typed = window.prompt(
      `Pulihkan database "${p.slug}" dari backup #${b.id}?\n\n` +
        'Data yang ada sekarang akan DITIMPA oleh isi backup. ' +
        'Tabel yang tidak ada di backup tidak dihapus. Backup pengaman dibuat dulu.\n\n' +
        `Ketik nama database "${p.slug}" untuk melanjutkan:`,
    );
    if (typed === null) return;
    restoreMut.mutate({ id: b.id, confirm: typed.trim() });
  };

  const download = async (b: BackupRow) => {
    try {
      const url = await fetchBlobUrl(`${base}/${b.id}/download`);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${p.slug}-${b.id}.dump`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      toast(messageOf(err));
    }
  };

  const onSave = (e: FormEvent) => {
    e.preventDefault();
    saveMut.mutate();
  };

  return (
    <div className="grid gap-5">
      <Card>
        <H3>Jadwal backup</H3>
        <Hint>
          Backup berupa dump pg_dump (format custom) yang dienkripsi, lalu diunggah ke penyimpanan R2. Jadwal: 00:00 dan
          12:00 WIB. Backup disimpan 7 hari, lalu dihapus otomatis.
        </Hint>
        {!offsiteReady && (
          <ErrorText>Penyimpanan R2 belum dikonfigurasi di server. Backup dan jadwal belum bisa dipakai.</ErrorText>
        )}
        <form className="flex flex-wrap items-center gap-2" onSubmit={onSave}>
          <Select value={enabled} onChange={(e) => setEnabled(e.target.value as '0' | '1')}>
            <option value="0">Nonaktif</option>
            <option value="1">Dua kali sehari (00:00 & 12:00 WIB)</option>
          </Select>
          <Button type="submit" size="sm" disabled={saveMut.isPending || (!offsiteReady && enabled === '1')}>
            Simpan jadwal
          </Button>
        </form>
        {state.data && <Hint>{scheduleText(state.data.schedule)}</Hint>}
        <div>
          <Button size="sm" disabled={runMut.isPending || !offsiteReady} onClick={() => runMut.mutate()}>
            {runMut.isPending ? 'Membuat backup...' : 'Backup sekarang'}
          </Button>
        </div>
        {state.isError && <ErrorText>{messageOf(state.error)}</ErrorText>}
      </Card>

      <ScrollCard>
        <H3>Riwayat backup</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Waktu', 'Pemicu', 'Ukuran', 'Hasil', ''].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {state.data?.backups.map((b) => (
              <tr key={b.id}>
                <td className={`${tdCls} ${numCls}`}>{dt(b.createdAt)}</td>
                <td className={tdCls}>{b.trigger === 'schedule' ? 'Terjadwal' : 'Manual'}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{bytes(b.sizeBytes)}</td>
                <td className={`${tdCls} ${b.status === 'ok' ? 'text-ok' : 'text-crit'}`}>
                  {b.status === 'ok'
                    ? `Berhasil${b.remote ? ' · di R2' : ''}`
                    : `Gagal: ${b.error ?? ''}`}
                </td>
                <td className={tdCls}>
                  <div className="flex gap-2">
                    {b.status === 'ok' && (
                      <Button variant="ghost" size="sm" onClick={() => void download(b)}>
                        Unduh
                      </Button>
                    )}
                    {b.status === 'ok' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={restoreMut.isPending || !offsiteReady}
                        title={offsiteReady ? undefined : 'Restore butuh penyimpanan R2'}
                        onClick={() => restore(b)}
                      >
                        Pulihkan
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={delMut.isPending}
                      onClick={() => {
                        if (window.confirm('Hapus backup ini dari server dan R2?')) delMut.mutate(b.id);
                      }}
                    >
                      Hapus
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {state.data && state.data.backups.length === 0 && <Empty colSpan={5}>Belum ada backup.</Empty>}
          </tbody>
        </table>
      </ScrollCard>
    </div>
  );
}
