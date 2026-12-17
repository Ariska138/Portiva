import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import type { ProjectDetail } from '../../shared/dto';
import { AccessCard, AttemptsCard } from '../components/network-cards';
import { AccessRolesCard } from '../components/access-roles-card';
import { useToast } from '../components/toast';
import { Button, Card, H3, Hint, ManagedBadge, Select } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { bytes, dt } from '../lib/format';
import { queryClient, queryKeys } from '../lib/query';
import { PLAN_OPTIONS, PROJECT_STATUS_LABEL } from '../lib/plans';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="break-all">{children}</dd>
    </>
  );
}

// Paket storage dan jeda. Hanya untuk project yang punya pemilik (paket per project).
function PlanCard({ p }: { p: ProjectDetail }) {
  const toast = useToast();
  const [plan, setPlan] = useState(String(p.planBytes));
  useEffect(() => setPlan(String(p.planBytes)), [p.planBytes]);
  const paused = p.status === 'paused';

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.project(p.slug) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboardMe });
  };

  const planMut = useMutation({
    mutationFn: () =>
      api(`/api/databases/${encodeURIComponent(p.slug)}/plan`, { method: 'PUT', body: { plan: Number(plan) } }),
    onSuccess: () => {
      toast('Paket diperbarui. Tarif baru berlaku mulai jam berikutnya.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const pauseMut = useMutation({
    mutationFn: () =>
      api(`/api/databases/${encodeURIComponent(p.slug)}/${paused ? 'resume' : 'pause'}`, { method: 'POST' }),
    onSuccess: () => {
      toast(paused ? 'Project dilanjutkan. Akses dibuka lagi.' : 'Project dijeda. Akses dihentikan dan tagihan berhenti.');
      refresh();
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onPause = () => {
    if (!paused && !window.confirm(`Jeda "${p.slug}"?\nAkses dihentikan dan tagihan berhenti sampai dilanjutkan.`)) return;
    pauseMut.mutate();
  };

  return (
    <Card>
      <H3>Paket & jeda</H3>
      <p className="mb-3 text-sm text-muted">
        Status: <span className="text-fg">{PROJECT_STATUS_LABEL[p.status] ?? p.status}</span>
      </p>
      <div className="grid gap-3">
        <label className="grid gap-1 text-sm">
          Paket storage
          <Select value={plan} onChange={(e) => setPlan(e.target.value)} aria-label="Paket storage project">
            {PLAN_OPTIONS.map((o) => (
              <option key={o.bytes} value={o.bytes}>
                {o.label} (Rp {o.rate}/jam)
              </option>
            ))}
          </Select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={planMut.isPending || Number(plan) === p.planBytes} onClick={() => planMut.mutate()}>
            Simpan paket
          </Button>
          <Button variant={paused ? 'primary' : 'ghost'} size="sm" disabled={pauseMut.isPending} onClick={onPause}>
            {paused ? 'Lanjutkan' : 'Jeda'}
          </Button>
        </div>
        <Hint>Jeda menghentikan akses dan tagihan project ini. Naik paket langsung memakai tarif baru pada jam berikutnya. Turun paket hanya jika data muat.</Hint>
      </div>
    </Card>
  );
}

export default function ProjectOverview() {
  const p = useOutletContext<ProjectDetail>();
  const toast = useToast();
  const navigate = useNavigate();

  const resetMut = useMutation({
    mutationFn: () => api(`/api/databases/${encodeURIComponent(p.slug)}/reset-password`, { method: 'POST' }),
    onSuccess: () => {
      toast('Password direset. Gunakan Tampilkan atau Salin untuk mendapatkan yang baru.');
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(p.slug) });
    },
    onError: (err) => toast(messageOf(err)),
  });

  const deleteMut = useMutation({
    mutationFn: (typed: string) =>
      api<{ databaseDropped?: boolean }>(`/api/databases/${encodeURIComponent(p.slug)}`, {
        method: 'DELETE',
        body: { confirm: typed },
      }),
    onSuccess: (res) => {
      toast(res.databaseDropped === false ? `Akses "${p.slug}" dicabut, database tetap ada` : `Database "${p.slug}" dihapus`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      navigate('/projects');
    },
    onError: (err) => toast(messageOf(err)),
  });

  const onReset = () => {
    if (!window.confirm(`Reset password untuk "${p.slug}"?\nConnection string lama tidak berlaku lagi. Password role aplikasi tidak berubah.`)) return;
    resetMut.mutate();
  };

  const onDelete = () => {
    const msg =
      p.managed === 'imported'
        ? `Cabut akses portal untuk "${p.slug}"?\nDatabase TIDAK dihapus dan aplikasi yang memakainya tetap berjalan.\nKetik nama project untuk konfirmasi:`
        : `Hapus project "${p.slug}" beserta database dan semua file storage-nya?\nKetik nama project untuk konfirmasi:`;
    const typed = window.prompt(msg);
    if (typed === null) return;
    deleteMut.mutate(typed);
  };

  return (
    <div className="grid gap-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <H3>Informasi</H3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <Row label="Database">{p.database}</Row>
            <Row label="Role login">{p.role}</Row>
            <Row label="Tipe">
              <span className="flex items-center gap-2">
                <ManagedBadge managed={p.managed} />
                {p.managed === 'imported' ? 'Database yang sudah ada (diimpor)' : 'Dibuat oleh portal'}
              </span>
            </Row>
            {p.ownerRole && <Row label="Owner database">{p.ownerRole}</Row>}
            <Row label="Ukuran">{bytes(p.sizeBytes)}</Row>
            <Row label="Dibuat">{dt(p.createdAt)}</Row>
            <Row label="Password terakhir diganti">{dt(p.passwordRotatedAt)}</Row>
            <Row label="Catatan">{p.note || '–'}</Row>
          </dl>
        </Card>
        <Card>
          <H3>Cara mengakses database</H3>
          <ul className="grid gap-3 text-sm">
            <li>
              <Link to={`/projects/${p.slug}/tunnel`} className="text-accent hover:underline">
                Tunnel SSH
              </Link>
              <div className="text-xs text-muted">Dari laptop: psql, migrasi, ORM. Lewat SSH, dengan connection string localhost.</div>
            </li>
            <li>
              <Link to={`/projects/${p.slug}/api`} className="text-accent hover:underline">
                Token API
              </Link>
              <div className="text-xs text-muted">Dari VPS atau serverless: CRUD lewat HTTPS dengan token dan subdomain project.</div>
            </li>
          </ul>
        </Card>
      </div>

      {p.owner ? (
        <PlanCard p={p} />
      ) : (
        <Card>
          <H3>Paket & jeda</H3>
          <Hint>Project ini tidak memakai paket per project.</Hint>
        </Card>
      )}

      <AccessRolesCard p={p} />
      <AccessCard slug={p.slug} />
      <AttemptsCard slug={p.slug} />

      <Card>
        <H3>Tindakan</H3>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" disabled={resetMut.isPending} onClick={onReset}>
            Reset password
          </Button>
          <Button variant="danger" size="sm" disabled={deleteMut.isPending} onClick={onDelete}>
            {p.managed === 'imported' ? 'Cabut akses' : 'Hapus project'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
