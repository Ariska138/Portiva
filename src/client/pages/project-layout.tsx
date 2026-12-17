import { NavLink, Outlet, useParams } from 'react-router-dom';
import { Crumbs, ErrorBox, ManagedBadge, PageTitle } from '../components/ui';
import { messageOf } from '../lib/errors';
import { useMe, useProject } from '../lib/queries';

const TABS: { to: string; label: string; end?: boolean }[] = [
  { to: '', label: 'Ringkasan', end: true },
  { to: 'tunnel', label: 'Tunnel SSH' },
  { to: 'api', label: 'Token API' },
  { to: 'drizzle', label: 'Drizzle' },
  { to: 'logs', label: 'Log' },
  { to: 'data', label: 'Data' },
  { to: 'sql', label: 'SQL' },
  { to: 'backup', label: 'Backup' },
  { to: 'storage', label: 'Storage' },
];

// Layout satu project: judul, tab, dan Outlet. Data project dibagikan ke tab lewat Outlet context.
export default function ProjectLayout() {
  const { slug = '' } = useParams();
  const project = useProject(slug);
  const me = useMe();
  const isDeveloper = me.data?.role === 'developer';

  if (project.isError) return <ErrorBox>{messageOf(project.error)}</ErrorBox>;
  if (!project.data) return <p className="text-sm text-muted">Memuat project…</p>;
  const p = project.data;

  return (
    <div className="grid gap-5">
      <Crumbs items={[{ to: '/projects', text: 'Projects' }, { text: p.slug }]} />
      <PageTitle title={p.slug}>
        <div className="flex items-center gap-2">
          <ManagedBadge managed={p.managed} />
          {!p.exists && <span className="text-xs text-crit">database tidak ada di server</span>}
        </div>
      </PageTitle>
      <nav className="flex flex-wrap gap-1 border-b border-line">
        {TABS.filter((t) => t.to !== 'sql' || isDeveloper).map((t) => (
          <NavLink
            key={t.label}
            to={t.to ? `/projects/${p.slug}/${t.to}` : `/projects/${p.slug}`}
            end={t.end}
            className={({ isActive }) =>
              `-mb-px border-b-2 px-3 py-2 text-sm ${
                isActive ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text'
              }`
            }
          >
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Outlet context={p} />
    </div>
  );
}
