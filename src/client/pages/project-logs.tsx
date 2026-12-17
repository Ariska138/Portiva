import { useOutletContext } from 'react-router-dom';
import type { ProjectDetail } from '../../shared/dto';
import { ErrorBox, Empty, Hint, ScrollCard, thCls, tdCls, numCls } from '../components/ui';
import { messageOf } from '../lib/errors';
import { dt } from '../lib/format';
import { useProjectLogs } from '../lib/queries';

export default function ProjectLogs() {
  const p = useOutletContext<ProjectDetail>();
  const logs = useProjectLogs(p.slug);

  return (
    <ScrollCard>
      <Hint>
        Log proses project: pembuatan, akses koneksi, reset password, izin jaringan, perubahan data, SQL, backup, dan migrasi (manifest dan stage).
        Menampilkan 200 terbaru.
      </Hint>
      {logs.isError && <ErrorBox>{messageOf(logs.error)}</ErrorBox>}
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {['Waktu', 'Level', 'Aksi', 'Pesan', 'Oleh'].map((t) => (
              <th key={t} className={thCls}>
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {logs.data?.map((l, i) => (
            <tr key={`${l.createdAt}-${i}`}>
              <td className={`${tdCls} ${numCls}`}>{dt(l.createdAt)}</td>
              <td
                className={`${tdCls} ${l.level === 'error' ? 'text-crit' : l.level === 'warn' ? 'text-warn' : 'text-muted'}`}
              >
                {l.level}
              </td>
              <td className={`${tdCls} font-mono text-xs`} title={l.action}>
                {l.action}
              </td>
              <td className={tdCls}>{l.message}</td>
              <td className={`${tdCls} text-muted`}>{l.actor ?? '–'}</td>
            </tr>
          ))}
          {logs.data && logs.data.length === 0 && <Empty colSpan={5}>Belum ada log.</Empty>}
        </tbody>
      </table>
    </ScrollCard>
  );
}
