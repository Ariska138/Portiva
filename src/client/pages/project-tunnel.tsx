import { useNavigate, useOutletContext } from 'react-router-dom';
import type { ProjectDetail } from '../../shared/dto';
import { CodeBlock, Step } from '../components/guide';
import { ConnCard, TUNNEL_LOCAL_PORT } from '../components/conn-card';
import { Button, Card, ErrorBox, H3, Hint } from '../components/ui';
import { messageOf } from '../lib/errors';
import { useSshKeys } from '../lib/queries';
import { ProjectSshKeysCard } from '../components/project-ssh-keys';

const KEY_PATH = '~/.ssh/id_ed25519_pgportal';
const SSH_USER = 'pgtunnel';

// Isi .env di laptop untuk project ini. Password sengaja tidak disertakan: isi sendiri dari tombol Salin DATABASE_URL.
function envTemplate(p: ProjectDetail): string {
  return [
    '# .env di laptop (jangan di-commit)',
    `PGP_SSH_HOST=${p.host}`,
    `PGP_SSH_USER=${SSH_USER}`,
    `PGP_SSH_KEY=${KEY_PATH}`,
    `PGP_LOCAL_PORT=${TUNNEL_LOCAL_PORT}`,
    `DATABASE_URL=postgresql://${p.role}:<password>@localhost:${TUNNEL_LOCAL_PORT}/${p.database}?sslmode=disable`,
  ].join('\n');
}

function sshConfigTemplate(p: ProjectDetail): string {
  return [
    `Host finlup-${p.slug.replace(/_/g, '-')}`,
    `  HostName ${p.host}`,
    `  User ${SSH_USER}`,
    `  IdentityFile ${KEY_PATH}`,
    '  IdentitiesOnly yes',
    `  LocalForward ${TUNNEL_LOCAL_PORT} 127.0.0.1:5432`,
    '  ExitOnForwardFailure yes',
    '  ServerAliveInterval 60',
  ].join('\n');
}

// Panduan koneksi lewat SSH tunnel: kunci SSH, pendaftaran di portal, env, tunnel, psql, dan migrasi.
export default function ProjectTunnel() {
  const p = useOutletContext<ProjectDetail>();
  const navigate = useNavigate();
  const keys = useSshKeys();
  const activeKeys = (keys.data?.items ?? []).filter((k) => !k.revokedAt).length;
  const sshHostAlias = `finlup-${p.slug.replace(/_/g, '-')}`;

  return (
    <div className="grid gap-5">
      <Card>
        <H3>Tunnel SSH</H3>
        <Hint>
          Dipakai dari laptop: psql, migrasi (psql, Drizzle, Prisma), dan aplikasi lokal. Koneksi melewati SSH ke user{' '}
          <code>{SSH_USER}</code> di VPS, lalu ke PostgreSQL di <code>127.0.0.1:5432</code>. PostgreSQL tidak dibuka ke internet.
          Untuk VPS atau serverless, pakai tab <strong>Token API</strong> (bukan tunnel).
        </Hint>
      </Card>

      <Step n={1} title="Buat kunci SSH (sekali per laptop)">
        <p className="text-sm text-muted">
          Jalankan di terminal laptop. Tekan Enter untuk passphrase kosong, atau isi passphrase (disarankan).
        </p>
        <CodeBlock code={`ssh-keygen -t ed25519 -C "laptop-saya" -f ${KEY_PATH}`} />
        <Hint>
          Dua file dibuat: <code>{KEY_PATH}</code> (private key, jangan dibagikan) dan <code>{KEY_PATH}.pub</code> (public key,
          ini yang didaftarkan ke portal).
        </Hint>
      </Step>

      <Step n={2} title="Salin public key dan daftarkan di portal">
        <p className="text-sm text-muted">Tampilkan public key, lalu salin seluruh baris yang dimulai dengan <code>ssh-ed25519</code>.</p>
        <CodeBlock code={`cat ${KEY_PATH}.pub`} />
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => navigate('/account?tab=ssh')}>
            Buka pengaturan SSH di Akun
          </Button>
          <span className="text-xs text-muted">
            {keys.isError ? '' : `Kunci SSH aktif kamu: ${activeKeys}`}
          </span>
        </div>
        {keys.isError && <ErrorBox>{messageOf(keys.error)}</ErrorBox>}
        <Hint>
          Di halaman Akun, tab SSH: isi label (mis. <code>laptop-kantor</code>), tempel isi file <code>.pub</code>, lalu klik
          Tambah. Jangan tempelkan private key (file tanpa <code>.pub</code>). Akses baru aktif beberapa detik setelah
          disimpan.
        </Hint>
      </Step>

      <ProjectSshKeysCard slug={p.slug} />

      <Step n={3} title="Siapkan env di laptop">
        <p className="text-sm text-muted">
          Salin template ini ke <code>.env</code> di folder proyekmu. Ganti <code>&lt;password&gt;</code> dengan password dari
          kartu Connection string di bawah (tombol Salin DATABASE_URL).
        </p>
        <CodeBlock code={envTemplate(p)} />
        <Hint>
          <code>PGP_SSH_HOST</code> adalah host SSH (sama dengan host database di portal, <code>{p.host}</code>). Jika kamu
          lebih suka konfigurasi SSH, pakai blok di bawah lalu jalankan <code>ssh -N {sshHostAlias}</code>.
        </Hint>
        <details className="text-sm">
          <summary className="cursor-pointer text-muted hover:text-text">Alternatif: ~/.ssh/config</summary>
          <div className="mt-2">
            <CodeBlock code={sshConfigTemplate(p)} />
          </div>
        </details>
      </Step>

      <Step n={4} title="Buka tunnel">
        <p className="text-sm text-muted">
          Skrip <code>scripts/pgportal-tunnel.sh</code> ada di repo ini. Salin ke laptop atau jalankan dari folder repo.
        </p>
        <CodeBlock
          code={[
            'chmod +x scripts/pgportal-tunnel.sh',
            'scripts/pgportal-tunnel.sh up        # foreground, biarkan terbuka, Ctrl+C untuk berhenti',
            'scripts/pgportal-tunnel.sh up -d     # atau di background',
            'scripts/pgportal-tunnel.sh status    # cek port localhost:' + TUNNEL_LOCAL_PORT,
            'scripts/pgportal-tunnel.sh down      # hentikan tunnel background',
          ].join('\n')}
        />
        <Hint>
          Tanpa skrip: <code>ssh -N {sshHostAlias}</code> (dengan blok ~/.ssh/config di atas). Pesan{' '}
          <code>Permission denied (publickey)</code> berarti kunci belum terdaftar atau belum tersinkron.
        </Hint>
      </Step>

      <Step n={5} title="Connection string (DATABASE_URL)">
        <ConnCard slug={p.slug} info={{ user: p.role, database: p.database, host: p.host, port: p.port, sslmode: 'disable', hasPassword: p.hasPassword }} />
      </Step>

      <Step n={6} title="Tes koneksi dengan psql">
        <p className="text-sm text-muted">
          Pastikan tunnel masih berjalan. Muat .env lalu jalankan query. psql tidak membaca <code>DATABASE_URL</code> otomatis,
          jadi variabelnya diberikan secara eksplisit.
        </p>
        <CodeBlock
          code={[
            'set -a; source .env; set +a',
            'psql "$DATABASE_URL" -c "select current_user, current_database();"',
            'psql "$DATABASE_URL" -c "\\dt"',
          ].join('\n')}
        />
        <Hint>
          Hasilnya harus menampilkan role <code>{p.role}</code> dan database <code>{p.database}</code>. Tabel kosong wajar untuk
          project baru.
        </Hint>
      </Step>

      <Step n={7} title="Migrasi lewat tunnel">
        <p className="text-sm text-muted">
          Simpan SQL di folder <code>migrations/</code>, lalu terapkan satu file dalam satu transaksi. Jika ada error, tidak
          ada perubahan yang tertinggal.
        </p>
        <CodeBlock
          code={[
            'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f migrations/001_init.sql',
          ].join('\n')}
        />
        <Hint>
          Flag <code>-1</code> membungkus file dalam satu transaksi. <code>ON_ERROR_STOP=1</code> menghentikan psql pada error
          pertama. Untuk ORM (Drizzle, Prisma) dan contoh file migrasi lengkap, lihat docs/tunnel-ssh.md bagian 1.8.
        </Hint>
      </Step>

      <Card>
        <H3>Pemecahan masalah</H3>
        <ul className="grid gap-2 text-sm">
          <li>
            <code>Permission denied (publickey)</code>: kunci belum terdaftar, akun belum berstatus accepted, atau sinkron
            belum selesai. Cek tab SSH di Akun.
          </li>
          <li>
            <code>bind: Address already in use</code> di port {TUNNEL_LOCAL_PORT}: tunnel lama masih jalan. Jalankan{' '}
            <code>scripts/pgportal-tunnel.sh status</code> atau <code>lsof -i :{TUNNEL_LOCAL_PORT}</code>.
          </li>
          <li>
            <code>no pg_hba.conf entry for host &quot;127.0.0.1&quot;</code>: izin localhost project dicabut. Tambahkan lagi{' '}
            <code>localhost</code> di bagian Akses jaringan.
          </li>
          <li>
            <code>password authentication failed</code>: password salah atau sudah direset. Salin ulang DATABASE_URL.
          </li>
          <li>
            <code>SSL off</code> atau <code>no encryption</code>: pakai string localhost dengan <code>sslmode=disable</code>, bukan
            string server.
          </li>
        </ul>
        <Hint>Log akses database ada di tab Ringkasan, bagian Percobaan koneksi.</Hint>
      </Card>
    </div>
  );
}
