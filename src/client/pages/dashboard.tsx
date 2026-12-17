import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Level, MonitorPoint } from '../../shared/dto';
import { Button, Card, ManagedBadge } from '../components/ui';
import { bytes, duration } from '../lib/format';
import { useMe, useMonitor, useMonitorHistory, useProjects, useSummary } from '../lib/queries';
import UserDashboardView from './dashboard-user';

const LEVEL_TEXT: Record<Level, string> = { ok: 'Normal', warning: 'Waspada', critical: 'Kritis' };
const PILL_CLS: Record<Level, string> = {
  ok: 'bg-ok/15 text-ok',
  warning: 'bg-warn/15 text-warn',
  critical: 'bg-crit/15 text-crit',
};
const ALERT_CLS: Record<Level, string> = {
  ok: 'border-ok/40 bg-ok/10 text-ok',
  warning: 'border-warn/40 bg-warn/10 text-warn',
  critical: 'border-crit/40 bg-crit/10 text-crit',
};

// Warna seri grafik memakai variabel tema, supaya ikut berganti saat light/dark.
const SERIES = [
  { key: 'ram' as const, color: 'var(--c-ok)', label: 'RAM' },
  { key: 'disk' as const, color: 'var(--c-warn)', label: 'Disk' },
];

const CHART_W = 600;
const CHART_H = 180;

function linePoints(points: MonitorPoint[], key: keyof MonitorPoint): string {
  return points
    .map((p, i) => {
      const v = p[key];
      if (v === null) return null;
      const x = (i / (points.length - 1)) * CHART_W;
      const y = CHART_H - (v / 100) * CHART_H;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .filter(Boolean)
    .join(' ');
}

// Grafik batang untuk CPU (per sampel) dengan garis RAM dan Disk di atasnya.
function HistoryChart({ points }: { points: MonitorPoint[] | undefined }) {
  if (!points || points.length < 2) {
    return (
      <div className="grid h-44 place-items-center rounded-lg bg-bg text-sm text-muted">Data belum cukup</div>
    );
  }
  const slot = CHART_W / points.length;
  const barW = Math.max(1.5, slot * 0.7);
  return (
    <div className="grid gap-2">
      <svg viewBox={`0 0 ${CHART_W} ${CHART_H + 20}`} preserveAspectRatio="none" className="h-44 w-full">
        {[25, 50, 75, 100].map((g) => {
          const y = CHART_H - (g / 100) * CHART_H;
          return (
            <line
              key={g}
              x1="0"
              x2={CHART_W}
              y1={y}
              y2={y}
              style={{ stroke: 'var(--c-chart-grid)' }}
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
        {points.map((p, i) => {
          if (p.cpu === null) return null;
          const h = (p.cpu / 100) * CHART_H;
          return (
            <rect
              key={i}
              x={i * slot + (slot - barW) / 2}
              y={CHART_H - h}
              width={barW}
              height={h}
              rx="1"
              style={{ fill: 'var(--c-accent)', opacity: 0.85 }}
            />
          );
        })}
        {SERIES.map((s) => (
          <polyline
            key={s.key}
            points={linePoints(points, s.key)}
            fill="none"
            style={{ stroke: s.color }}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <div className="flex justify-between text-xs text-muted">
        <span>1 jam lalu</span>
        <span>30 menit lalu</span>
        <span>sekarang</span>
      </div>
    </div>
  );
}

function Pill({ level, children }: { level: Level; children: ReactNode }) {
  return <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${PILL_CLS[level]}`}>{children}</span>;
}

// Kartu metrik gaya KPI: label kecil, angka besar, sub-teks, dan bar progres opsional.
function Kpi({
  label,
  value,
  sub,
  percent,
  valueClassName = '',
  to,
  icon,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  percent?: number | null;
  valueClassName?: string;
  to?: string;
  icon?: ReactNode;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">{label}</span>
        {icon && <span className="grid size-8 place-items-center rounded-lg bg-line text-muted">{icon}</span>}
      </div>
      <div className={`mt-2 text-2xl font-semibold tabular-nums ${valueClassName}`}>{value}</div>
      {sub !== undefined && <div className="mt-1 text-xs text-muted">{sub}</div>}
      {percent !== undefined && percent !== null && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
          <div
            className="h-full rounded-full bg-accent"
            style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
          />
        </div>
      )}
    </>
  );
  const cls = 'block rounded-xl border border-line bg-panel p-4';
  return to ? (
    <Link to={to} className={`${cls} transition-colors hover:border-accent/60`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

// Kartu sorotan (gradasi biru) untuk metrik utama, mirip kartu "pendapatan" di referensi.
function HeroKpi({ label, value, sub, points }: { label: string; value: ReactNode; sub: ReactNode; points: MonitorPoint[] | undefined }) {
  const cpu = points ? linePoints(points, 'cpu') : '';
  return (
    <div
      className="relative overflow-hidden rounded-xl p-4 text-white"
      style={{ background: 'linear-gradient(135deg, var(--c-hero-from), var(--c-hero-to))' }}
    >
      <div className="text-xs font-medium uppercase tracking-wide text-white/80">{label}</div>
      <div className="mt-2 text-3xl font-semibold tabular-nums">{value}</div>
      <div className="mt-1 text-xs text-white/80">{sub}</div>
      {points && points.length > 1 && (
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" className="mt-3 h-12 w-full opacity-80">
          <polyline points={cpu} fill="none" stroke="#ffffff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </svg>
      )}
    </div>
  );
}

// Ikon kecil (SVG garis) untuk kartu KPI.
function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const ICON = {
  cpu: 'M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3',
  ram: 'M3 8h18v8H3zM7 16v3M11 16v3M15 16v3M7 8V5M11 8V5M15 8V5',
  disk: 'M4 5h16v14H4zM4 10h16M8 15h2',
  db: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6',
  folder: 'M3 6h6l2 2h10v11H3z',
  login: 'M15 4h4v16h-4M10 8l4 4-4 4M14 12H3',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
};

const DATE_FMT = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

// Dashboard developer: metrik VPS, ringkasan, dan kartu login. Dipilih dari role di DashboardPage.
function DeveloperDashboard() {
  const summary = useSummary();
  const monitor = useMonitor();
  const history = useMonitorHistory();
  const projects = useProjects();
  const m = monitor.data;

  const alertCount = m?.alerts.length ?? 0;
  const statusText = !m ? 'Memuat…' : alertCount ? `${alertCount} peringatan aktif` : 'Semua normal';
  const statusCls = !m ? 'bg-line text-muted' : alertCount ? 'bg-warn/15 text-warn' : 'bg-ok/15 text-ok';
  const updatedText = monitor.error
    ? `Gagal memuat: ${monitor.error.message}`
    : monitor.dataUpdatedAt
      ? `Diperbarui ${new Date(monitor.dataUpdatedAt).toLocaleTimeString('id-ID')}`
      : 'Memuat…';
  const refreshing = monitor.isFetching || summary.isFetching || history.isFetching;

  const refreshAll = () => {
    void monitor.refetch();
    void summary.refetch();
    void history.refetch();
  };

  return (
    <div className="grid gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <p className="text-xs uppercase tracking-wide text-muted">{DATE_FMT.format(new Date())}</p>
          <h2 className="text-2xl font-semibold">Dashboard</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`rounded-full px-2.5 py-1 font-medium ${statusCls}`}>{statusText}</span>
            <span className="text-muted">{updatedText}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={refreshAll} disabled={refreshing} aria-label="Muat ulang data">
            {refreshing ? 'Memuat…' : 'Muat ulang'}
          </Button>
          <Link to="/projects" className="inline-flex items-center rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:brightness-110">
            Projects
          </Link>
        </div>
      </header>

      {m?.alerts.length ? (
        <div className="grid gap-2">
          {m.alerts.map((a, i) => (
            <div key={`${a.level}-${i}`} className={`rounded-lg border p-3 text-sm ${ALERT_CLS[a.level]}`}>
              {`${LEVEL_TEXT[a.level]}: ${a.text}`}
            </div>
          ))}
        </div>
      ) : null}

      {/* Baris 1: metrik VPS utama */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <HeroKpi
          label="CPU saat ini"
          value={m ? `${m.cpu.percent}%` : '–'}
          sub={m ? `${m.host.cpus} core · load 1m ${m.host.loadavg[0].toFixed(2)}` : ' '}
          points={history.data}
        />
        <Kpi
          label="RAM"
          value={m ? `${m.memory.percent}%` : '–'}
          sub={m ? `${bytes(m.memory.used)} / ${bytes(m.memory.total)}` : undefined}
          percent={m?.memory.percent ?? null}
          icon={<Icon d={ICON.ram} />}
        />
        <Kpi
          label="Disk"
          value={m ? (m.disk.error ? 'error' : `${m.disk.percent}%`) : '–'}
          valueClassName={m?.disk.error ? 'text-crit' : ''}
          sub={
            m
              ? m.disk.error
                ? m.disk.error
                : `${bytes(m.disk.used)} / ${bytes(m.disk.total)} (${m.disk.mount})`
              : undefined
          }
          percent={m && !m.disk.error ? m.disk.percent : null}
          icon={<Icon d={ICON.disk} />}
        />
        <Kpi
          label="PostgreSQL"
          value={m ? (m.postgres.ok ? 'Online' : 'Down') : '–'}
          valueClassName={m ? (m.postgres.ok ? 'text-ok' : 'text-crit') : ''}
          sub={
            m
              ? m.postgres.ok
                ? `v${String(m.postgres.version).split(' ')[0]} · ${m.postgres.connections}/${m.postgres.max_connections} koneksi · ${m.postgres.latencyMs} ms`
                : m.postgres.error
              : undefined
          }
          icon={<Icon d={ICON.db} />}
        />
      </section>

      {/* Baris 2: angka aktivitas portal (24 jam) */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi
          label="Project"
          value={summary.data?.projects ?? '–'}
          sub="project yang dikelola"
          to="/projects"
          icon={<Icon d={ICON.folder} />}
        />
        <Kpi
          label="Login berhasil · 24 jam"
          value={summary.data?.success_24h ?? '–'}
          valueClassName="text-ok"
          sub="lihat aktivitas"
          to="/activities"
          icon={<Icon d={ICON.login} />}
        />
        <Kpi
          label="Login gagal · 24 jam"
          value={summary.data?.failed_24h ?? '–'}
          valueClassName={summary.data && summary.data.failed_24h > 0 ? 'text-warn' : ''}
          sub="lihat yang gagal"
          to="/activities?result=failed"
          icon={<Icon d={ICON.clock} />}
        />
        <Kpi
          label="Diblokir / bot · 24 jam"
          value={summary.data?.blocked_24h ?? '–'}
          valueClassName={summary.data && summary.data.blocked_24h > 0 ? 'text-crit' : ''}
          sub="lihat yang diblokir"
          to="/activities?result=blocked"
          icon={<Icon d={ICON.shield} />}
        />
      </section>

      {/* Baris 3: riwayat */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold">Riwayat 1 jam</h3>
          <div className="flex flex-wrap gap-4 text-xs text-muted">
            <span className="flex items-center gap-1.5">
              <span className="inline-block size-2.5 rounded-sm bg-accent" />
              CPU
            </span>
            {SERIES.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-3" style={{ background: s.color }} />
                {s.label}
              </span>
            ))}
          </div>
        </div>
        <HistoryChart points={history.data} />
      </Card>

      {/* Baris 4: daftar */}
      <section className="grid gap-3 lg:grid-cols-3">
        <Card>
          <h3 className="text-base font-semibold">Kondisi VPS</h3>
          {m ? (
            m.alerts.length ? (
              <ul className="grid gap-2">
                {m.alerts.map((a, i) => (
                  <li key={`${a.level}-${i}`} className="flex items-start justify-between gap-3 text-sm">
                    <span className="min-w-0 break-words">{a.text}</span>
                    <Pill level={a.level}>{LEVEL_TEXT[a.level]}</Pill>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Semua metrik dalam batas normal.</p>
            )
          ) : (
            <p className="text-sm text-muted">Memuat…</p>
          )}
          {m && (
            <div className="mt-2 grid gap-1 border-t border-line pt-3 text-xs text-muted">
              <span>Host: {m.host.hostname}</span>
              <span>Uptime: {duration(m.host.uptimeSeconds)}</span>
              <span>Load 5m / 15m: {m.host.loadavg[1].toFixed(2)} / {m.host.loadavg[2].toFixed(2)}</span>
            </div>
          )}
        </Card>

        <Card>
          <h3 className="text-base font-semibold">Endpoint HTTP</h3>
          {m?.http.length ? (
            <ul className="grid gap-2">
              {m.http.map((t) => (
                <li key={t.url} className="flex items-start justify-between gap-3 text-sm">
                  <span className="min-w-0 break-all font-mono text-xs">{t.url}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-xs tabular-nums text-muted">{t.latencyMs} ms</span>
                    <Pill level={t.ok ? 'ok' : 'critical'}>{t.ok ? `${t.status}` : t.error}</Pill>
                  </span>
                </li>
              ))}
            </ul>
          ) : m ? (
            <p className="text-sm text-muted">Belum ada endpoint (MONITOR_HTTP_TARGETS).</p>
          ) : (
            <p className="text-sm text-muted">Memuat…</p>
          )}
        </Card>

        <Card>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold">Project terbaru</h3>
            <Link to="/projects" className="text-xs text-accent hover:underline">
              Semua
            </Link>
          </div>
          {projects.data?.length ? (
            <ul className="grid gap-2">
              {projects.data.slice(0, 5).map((r) => (
                <li key={r.slug} className="flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <Link to={`/projects/${r.slug}`} className="font-medium text-accent hover:underline">
                      {r.slug}
                    </Link>
                    <div className="truncate text-xs text-muted">{r.database}</div>
                  </div>
                  <ManagedBadge managed={r.managed} />
                </li>
              ))}
            </ul>
          ) : projects.data ? (
            <p className="text-sm text-muted">Belum ada project.</p>
          ) : (
            <p className="text-sm text-muted">Memuat…</p>
          )}
        </Card>
      </section>
    </div>
  );
}

// Developer melihat dashboard VPS. User biasa melihat ringkasan kuota, project, dan tabel miliknya.
export default function DashboardPage() {
  const me = useMe();
  if (me.isPending) return <p className="text-sm text-muted">Memuat…</p>;
  if (me.data?.role !== 'developer') return <UserDashboardView />;
  return <DeveloperDashboard />;
}
