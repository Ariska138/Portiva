import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { UserDashboardProject } from '../../shared/dto';
import { Button, Card, Empty, ErrorText, H3, Hint } from '../components/ui';
import { messageOf } from '../lib/errors';
import { bytes, dt, rupiah } from '../lib/format';
import { useUserDashboard } from '../lib/queries';

const DATE_FMT = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

const STATUS_TEXT: Record<UserDashboardProject['status'], string> = {
  active: 'Aktif',
  over_quota: 'Kuota penuh',
  over_traffic: 'Traffic habis',
  no_balance: 'Saldo habis',
  paused: 'Dijeda',
};
const STATUS_CLS: Record<UserDashboardProject['status'], string> = {
  active: 'bg-ok/15 text-ok',
  over_quota: 'bg-crit/15 text-crit',
  over_traffic: 'bg-crit/15 text-crit',
  no_balance: 'bg-crit/15 text-crit',
  paused: 'bg-line text-muted',
};
const LEVEL_CLS: Record<'info' | 'warn' | 'error', string> = {
  info: 'text-muted',
  warn: 'text-warn',
  error: 'text-crit',
};

// Ambang peringatan kuota dan traffic (sama dengan peringatan traffic di server: 80%).
const WARN_PCT = 80;

function percent(used: number, limit: number): number {
  return limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
}

function Meter({ used, limit }: { used: number; limit: number }) {
  const pct = percent(used, limit);
  const cls = pct >= 90 ? 'bg-crit' : pct >= WARN_PCT ? 'bg-warn' : 'bg-accent';
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-line" role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-2 rounded-full ${cls}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function Stat({ label, value, sub, children }: { label: string; value: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <Card className="grid gap-2">
      <p className="text-xs uppercase tracking-wide text-muted">{label}</p>
      <p className="text-2xl font-semibold">{value}</p>
      {children}
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </Card>
  );
}

function ProjectCard({ p }: { p: UserDashboardProject }) {
  const enc = encodeURIComponent;
  return (
    <Card className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h4 className="truncate font-semibold">{p.slug}</h4>
          <p className="truncate font-mono text-xs text-muted">{p.dbName}</p>
        </div>
        <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${STATUS_CLS[p.status]}`}>{STATUS_TEXT[p.status]}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Ukuran</dt>
        <dd className="text-right">{bytes(p.sizeBytes)}</dd>
        <dt className="text-muted">Tabel</dt>
        <dd className="text-right">{p.tableCount ?? '–'}</dd>
        <dt className="text-muted">Perkiraan baris</dt>
        <dd className="text-right">
          {p.tableCount === null ? '–' : p.estimatedRows === null ? 'belum dihitung' : p.estimatedRows.toLocaleString('id-ID')}
        </dd>
        <dt className="text-muted">Backup terakhir</dt>
        <dd className="text-right">{p.lastBackupAt ? dt(p.lastBackupAt) : 'belum ada'}</dd>
      </dl>
      {p.tables.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {p.tables.map((t) => (
            <Link
              key={t.name}
              to={`/projects/${enc(p.slug)}/data/${enc(t.name)}`}
              className={`rounded-md border px-2 py-0.5 font-mono text-xs hover:underline ${
                t.editable ? 'border-line text-text' : 'border-line text-muted'
              }`}
              title={t.editable ? 'Bisa diedit' : 'Hanya baca (tanpa primary key)'}
            >
              {t.name}
            </Link>
          ))}
          {p.tableCount !== null && p.tableCount > p.tables.length && (
            <Link to={`/projects/${enc(p.slug)}/data`} className="px-1 text-xs text-accent hover:underline">
              +{p.tableCount - p.tables.length} lagi
            </Link>
          )}
        </div>
      )}
      <div className="flex justify-end">
        <Link to={`/projects/${enc(p.slug)}`} className="text-sm text-accent hover:underline">
          Buka project →
        </Link>
      </div>
    </Card>
  );
}

export default function UserDashboardView() {
  const dash = useUserDashboard();
  const d = dash.data;

  if (dash.isError) {
    return (
      <div className="grid gap-4">
        <ErrorText>{messageOf(dash.error)}</ErrorText>
        <div>
          <Button variant="ghost" size="sm" onClick={() => void dash.refetch()}>
            Coba lagi
          </Button>
        </div>
      </div>
    );
  }
  if (!d) return <p className="text-sm text-muted">Memuat…</p>;

  const storagePct = percent(d.quota.storageUsed, d.quota.storageLimit);
  const trafficPct = percent(d.quota.trafficUsed, d.quota.trafficLimit);
  // Project yang dijeda pemilik sendiri bukan pembekuan oleh sistem, jadi tidak masuk peringatan.
  const frozen = d.projects.items.filter((p) => p.status !== 'active' && p.status !== 'paused');
  const warnings: string[] = [];
  for (const p of frozen) {
    warnings.push(
      p.status === 'over_quota'
        ? `Project "${p.slug}" dibekukan karena kuota storage penuh. Hubungi developer.`
        : p.status === 'no_balance'
          ? `Project "${p.slug}" dibekukan karena saldo habis. Isi saldo di menu Saldo.`
          : `Project "${p.slug}" dibekukan karena traffic bulan ini habis. Hubungi developer.`,
    );
  }
  if (storagePct >= WARN_PCT && frozen.length === 0) warnings.push(`Penyimpanan terpakai ${Math.round(storagePct)}% dari kuota.`);
  if (trafficPct >= WARN_PCT && frozen.length === 0) warnings.push(`Traffic bulan ini terpakai ${Math.round(trafficPct)}% dari batas.`);

  return (
    <div className="grid gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <p className="text-xs uppercase tracking-wide text-muted">{DATE_FMT.format(new Date())}</p>
          <h2 className="text-2xl font-semibold">Halo, {d.account.username}</h2>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => void dash.refetch()} disabled={dash.isFetching}>
            {dash.isFetching ? 'Memuat…' : 'Muat ulang'}
          </Button>
          <Link to="/projects" className="inline-flex items-center rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:brightness-110">
            Projects
          </Link>
        </div>
      </header>

      {warnings.length > 0 && (
        <div className="grid gap-2">
          {warnings.map((w) => (
            <div key={w} className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm text-warn">
              {w}
            </div>
          ))}
        </div>
      )}

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Project" value={`${d.projects.active}/${d.projects.total}`} sub={`aktif · maks ${d.account.maxProjects} project`} />
        <Stat
          label="Penyimpanan"
          value={bytes(d.quota.storageUsed)}
          sub={`dari ${bytes(d.quota.storageLimit)} (${Math.round(storagePct)}%)`}
        >
          <Meter used={d.quota.storageUsed} limit={d.quota.storageLimit} />
        </Stat>
        <Stat
          label="Traffic bulan ini"
          value={bytes(d.quota.trafficUsed)}
          sub={`dari ${bytes(d.quota.trafficLimit)} · periode ${d.quota.trafficPeriod} (UTC)`}
        >
          <Meter used={d.quota.trafficUsed} limit={d.quota.trafficLimit} />
        </Stat>
        <Stat label="Saldo" value={rupiah(d.account.balance)} sub={<Link to="/saldo" className="text-accent hover:underline">Lihat saldo →</Link>} />
      </section>

      <section className="grid gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <H3>Project dan tabel</H3>
          <Hint>Angka baris adalah perkiraan dari statistik PostgreSQL.</Hint>
        </div>
        {d.projects.items.length === 0 ? (
          <Empty>
            Belum ada project. <Link to="/projects" className="text-accent hover:underline">Buat project baru</Link>.
          </Empty>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {d.projects.items.map((p) => (
              <ProjectCard key={p.slug} p={p} />
            ))}
          </div>
        )}
      </section>

      <section className="grid gap-3">
        <H3>Aktivitas terbaru</H3>
        <Card>
          {d.activity.length === 0 ? (
            <Empty>Belum ada aktivitas di project Anda.</Empty>
          ) : (
            <ul className="grid divide-y divide-line">
              {d.activity.map((a, i) => (
                <li key={`${a.createdAt}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm">
                  <span className={LEVEL_CLS[a.level]}>{a.message}</span>
                  <span className="whitespace-nowrap text-xs text-muted">
                    {a.slug} · {dt(a.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </div>
  );
}
