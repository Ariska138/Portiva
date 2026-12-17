// Backup sistem penuh: registry (pg_portal), role global, dan daftar backup project terbaru.
// Hanya developer. Pemulihan tidak ada di sini; lihat docs/backup-restore.md.
import { useMutation } from '@tanstack/react-query';
import type { SystemBackupRow } from '../../shared/dto';
import { useToast } from '../components/toast';
import { Button, Card, Empty, ErrorText, H3, Hint, PageTitle, ScrollCard, thCls, tdCls, numCls } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes, dt } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { useSystemBackups } from '../lib/queries';

const STATUS: Record<SystemBackupRow['status'], { label: string; cls: string }> = {
  running: { label: 'Berjalan', cls: 'text-muted' },
  ok: { label: 'Berhasil', cls: 'text-ok' },
  failed: { label: 'Gagal', cls: 'text-crit' },
};

export default function SystemBackupPage() {
  const toast = useToast();
  const list = useSystemBackups();

  const runMut = useMutation({
    mutationFn: () => api<{ status: string }>('/api/system/backups', { method: 'POST' }),
    onSuccess: (r) => toast(r.status === 'ok' ? 'Backup sistem berhasil' : 'Backup sistem gagal, lihat riwayat'),
    onError: (err) => toast(messageOf(err)),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queryKeys.systemBackups }),
  });

  return (
    <div className="grid gap-6">
      <PageTitle title="Backup sistem" />
      <Card>
        <H3>Jalankan backup sistem</H3>
        <Hint>
          Berisi database registry (akun, saldo, project, kode terenkripsi), role global PostgreSQL, dan daftar backup project
          terbaru. Semua dienkripsi lalu diunggah ke R2. Backup sistem otomatis dijalankan sekali sehari bila belum ada dalam 24 jam
          terakhir. Simpan 14 run terakhir.
        </Hint>
        <div>
          <Button
            size="sm"
            disabled={runMut.isPending}
            onClick={() => {
              if (window.confirm('Jalankan backup sistem sekarang?')) runMut.mutate();
            }}
          >
            {runMut.isPending ? 'Membuat backup…' : 'Backup sistem sekarang'}
          </Button>
        </div>
        {list.isError && <ErrorText>{messageOf(list.error)}</ErrorText>}
      </Card>

      <ScrollCard>
        <H3>Riwayat backup sistem</H3>
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              {['Waktu', 'Pemicu', 'Oleh', 'Ukuran', 'File', 'Hasil'].map((t) => (
                <th key={t} className={thCls}>
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.data?.items.map((r) => (
              <tr key={r.id}>
                <td className={`${tdCls} ${numCls}`}>{dt(r.createdAt)}</td>
                <td className={tdCls}>{r.trigger === 'schedule' ? 'Terjadwal' : 'Manual'}</td>
                <td className={tdCls}>{r.actor ?? 'sistem'}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{r.sizeBytes === null ? '–' : bytes(r.sizeBytes)}</td>
                <td className={`${tdCls} ${numCls} text-right`}>{r.fileCount}</td>
                <td className={`${tdCls} ${STATUS[r.status].cls}`}>
                  {STATUS[r.status].label}
                  {r.error ? `: ${r.error}` : ''}
                </td>
              </tr>
            ))}
            {list.data && list.data.items.length === 0 && <Empty colSpan={6}>Belum ada backup sistem.</Empty>}
          </tbody>
        </table>
      </ScrollCard>
    </div>
  );
}
