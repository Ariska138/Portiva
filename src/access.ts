// Pembatasan akses jaringan per project (IP, CIDR, atau domain).
//
// Cara kerja:
//  1. Portal menyimpan daftar izin di tabel portal_access (meta DB).
//  2. syncAccess() menulis file PG_ACCESS_FILE berisi baris hostssl per izin.
//     Portal TIDAK menulis ke /etc/postgresql (tidak punya hak root).
//  3. Layanan root (deploy/hba-sync.sh, dipicu systemd path unit) menyalin file itu
//     ke konfigurasi PostgreSQL, memvalidasi, lalu reload (bukan restart).
//
// Aturan default: project tanpa izin tidak bisa diakses dari luar. Localhost tidak dibatasi
// (aturan 127.0.0.1 di pg_hba.conf tidak berubah).
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { config } from './config.js';
import { PortalError, findProject, logProject, meta, validateName } from './db.js';

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_PER_PROJECT = 50;
const RESOLVE_EVERY_MS = 10 * 60 * 1000;
// Localhost aktif secara default untuk setiap project. Bisa dihapus dari halaman project.
const LOOPBACK = ['127.0.0.1/32', '::1/128'];
const isLoopback = (cidr) => cidr.startsWith('127.') || cidr.startsWith('::1/');

export async function ensureAccessSchema() {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_access (
      id          bigserial PRIMARY KEY,
      slug        text NOT NULL,
      cidr        text NOT NULL,        -- IP atau CIDR yang diizinkan (sudah dinormalisasi)
      label       text,                 -- asal izin: nama domain bila dari domain
      created_at  timestamptz NOT NULL DEFAULT now(),
      UNIQUE (slug, cidr)
    )
  `);
}

// Normalisasi input: IP, IP/prefix, atau domain. Mengembalikan daftar {cidr, label}.
async function expandInput(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) throw new PortalError(400, 'Isi IP, CIDR, atau domain.');

  if (value === 'localhost') {
    return LOOPBACK.map((cidr) => ({ cidr, label: 'localhost' }));
  }

  const [ip, prefixRaw] = value.split('/');
  const family = net.isIP(ip);
  if (family) {
    const max = family === 4 ? 32 : 128;
    const prefix = prefixRaw === undefined ? max : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) {
      throw new PortalError(400, 'Prefix CIDR tidak valid.');
    }
    // Rentang terlalu lebar (mis. 0.0.0.0/0) membuka database ke seluruh internet. Batas minimal:
    // IPv4 /24 dan IPv6 /48. Di bawah itu, masukkan IP tunggal satu per satu.
    const widest = family === 4 ? 24 : 48;
    if (prefix < widest) {
      throw new PortalError(400, `Rentang terlalu lebar. Minimal /${widest} untuk IPv${family}; masukkan IP tunggal untuk selebihnya.`);
    }
    return [{ cidr: `${ip}/${prefix}`, label: null }];
  }

  if (DOMAIN_RE.test(value)) {
    const ips: string[] = [];
    for (const resolver of [dns.resolve4, dns.resolve6]) {
      try { ips.push(...(await resolver(value))); } catch { /* tidak ada record untuk family ini */ }
    }
    if (ips.length === 0) throw new PortalError(400, `Domain "${value}" tidak punya alamat IP.`);
    return ips.map((addr) => ({ cidr: `${addr}/${net.isIP(addr) === 4 ? 32 : 128}`, label: value }));
  }

  throw new PortalError(400, 'Format tidak dikenal. Pakai IP (203.0.113.5), CIDR (203.0.113.0/24), atau domain.');
}

export async function listAccess(slug) {
  const project = await findProject(validateName(slug));
  const { rows } = await meta.query(
    'SELECT id, cidr, label, created_at FROM portal_access WHERE slug = $1 ORDER BY id',
    [project.slug],
  );
  return rows.map((r) => ({ id: Number(r.id), cidr: r.cidr, label: r.label, createdAt: r.created_at }));
}

export async function addAccess(slug, value, actor) {
  const project = await findProject(validateName(slug));
  const entries = await expandInput(value);
  const { rows: countRows } = await meta.query('SELECT count(*)::int AS n FROM portal_access WHERE slug = $1', [project.slug]);
  if (countRows[0].n + entries.length > MAX_PER_PROJECT) {
    throw new PortalError(400, `Maksimal ${MAX_PER_PROJECT} izin per project.`);
  }
  for (const e of entries) {
    await meta.query(
      'INSERT INTO portal_access (slug, cidr, label) VALUES ($1, $2, $3) ON CONFLICT (slug, cidr) DO NOTHING',
      [project.slug, e.cidr, e.label],
    );
  }
  await syncAccess();
  await logProject(project.slug, 'access.add', `Izin akses ditambah: ${entries.map((e) => e.cidr).join(', ')}${entries[0].label ? ` (dari ${entries[0].label})` : ''}`, { actor });
  return { added: entries.map((e) => e.cidr) };
}

export async function removeAccess(slug, id, actor) {
  const project = await findProject(validateName(slug));
  const { rows } = await meta.query('DELETE FROM portal_access WHERE slug = $1 AND id = $2 RETURNING cidr', [project.slug, Number(id)]);
  if (rows.length === 0) throw new PortalError(404, 'Izin tidak ditemukan.');
  await syncAccess();
  await logProject(project.slug, 'access.remove', `Izin akses dihapus: ${rows[0].cidr}`, { level: 'warn', actor });
  return { removed: rows[0].cidr };
}

// Tulis ulang file izin dari tabel.
// Tulis ulang file izin untuk semua project. Aturan hanya untuk role project (bukan role aplikasi).
//  - izin loopback  -> host (berlaku untuk sslmode=disable maupun SSL)
//  - izin eksternal -> hostssl saja (password tidak pernah lewat tanpa enkripsi dari luar)
//  - tanpa izin loopback -> reject untuk loopback, supaya localhost benar-benar bisa dicabut
export async function syncAccess() {
  const { rows: projects } = await meta.query('SELECT slug, db_name, role_name FROM portal_projects ORDER BY slug');
  const { rows: entries } = await meta.query('SELECT slug, cidr, label FROM portal_access ORDER BY slug, id');
  const bySlug = new Map();
  for (const e of entries) {
    if (!bySlug.has(e.slug)) bySlug.set(e.slug, []);
    bySlug.get(e.slug).push(e);
  }
  const lines = [
    '# GENERATED oleh finlupDB. Jangan diedit manual; perubahan di portal akan menimpanya.',
    '# Format: <tipe> "<database>" "<role>" <alamat> scram-sha-256',
  ];
  for (const p of projects) {
    const list = bySlug.get(p.slug) ?? [];
    const who = `"${p.db_name}" "${p.role_name}"`;
    const loopback = list.filter((e) => isLoopback(e.cidr));
    for (const e of list) {
      const type = isLoopback(e.cidr) ? 'host' : 'hostssl';
      const note = e.label ? ` # ${p.slug} (${e.label})` : ` # ${p.slug}`;
      lines.push(`${type} ${who} ${e.cidr} scram-sha-256${note}`);
    }
    if (!loopback.some((e) => e.cidr === '127.0.0.1/32')) lines.push(`host ${who} 127.0.0.1/32 reject # ${p.slug} (localhost dicabut)`);
    if (!loopback.some((e) => e.cidr === '::1/128')) lines.push(`host ${who} ::1/128 reject # ${p.slug} (localhost dicabut)`);
  }
  const target = config.hbaAccessFile;
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Tulis langsung (bukan rename): systemd path unit mendeteksi penulisan selesai (IN_CLOSE_WRITE).
  await fs.writeFile(target, lines.join('\n') + '\n', { mode: 0o644 });
  return { projects: projects.length, entries: entries.length };
}

// Berikan localhost default untuk project baru (dipanggil setelah create/import).
export async function grantDefaultLocal(slug, actor = null) {
  for (const cidr of LOOPBACK) {
    await meta.query(
      "INSERT INTO portal_access (slug, cidr, label) VALUES ($1, $2, 'localhost') ON CONFLICT (slug, cidr) DO NOTHING",
      [slug, cidr],
    );
  }
  await syncAccess();
  await logProject(slug, 'access.add', 'Localhost (127.0.0.1, ::1) diizinkan secara default', { actor });
}

// Backfill sekali untuk project yang sudah ada sebelum fitur localhost default.
// Dicatat di portal_meta_flags supaya localhost yang sudah dihapus tidak dikembalikan saat restart.
export async function backfillDefaultLocal() {
  await meta.query('CREATE TABLE IF NOT EXISTS portal_meta_flags (key text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const { rowCount } = await meta.query(
    "INSERT INTO portal_meta_flags (key) VALUES ('access_localhost_v1') ON CONFLICT DO NOTHING",
  );
  if (rowCount === 0) return { applied: false };
  const { rows } = await meta.query('SELECT slug FROM portal_projects');
  for (const r of rows) {
    for (const cidr of LOOPBACK) {
      await meta.query(
        "INSERT INTO portal_access (slug, cidr, label) VALUES ($1, $2, 'localhost') ON CONFLICT (slug, cidr) DO NOTHING",
        [r.slug, cidr],
      );
    }
  }
  await syncAccess();
  return { applied: true, projects: rows.length };
}

// Domain bisa berubah IP-nya. Resolve ulang berkala untuk izin yang berasal dari domain.
export async function refreshDomainAccess() {
  const { rows } = await meta.query('SELECT DISTINCT slug, label FROM portal_access WHERE label IS NOT NULL');
  for (const { slug, label } of rows) {
    let fresh;
    try {
      fresh = await expandInput(label);
    } catch {
      continue; // domain sementara tidak resolve: biarkan izin lama
    }
    const { rows: current } = await meta.query('SELECT cidr FROM portal_access WHERE slug = $1 AND label = $2', [slug, label]);
    const oldSet = new Set(current.map((c) => c.cidr));
    const newSet = new Set(fresh.map((f) => f.cidr));
    if (oldSet.size === newSet.size && [...oldSet].every((c) => newSet.has(c))) continue;
    // Hanya memberi peringatan. IP baru tidak otomatis diizinkan: domain yang kedaluwarsa atau
    // DNS yang berpindah tangan tidak boleh langsung membuka akses ke database. Admin harus meninjau.
    await logProject(slug, 'access.resolve', `PERINGATAN: IP untuk ${label} berubah menjadi ${fresh.map((f) => f.cidr).join(', ')}. Izin tidak diubah; tinjau dan tambahkan ulang jika sesuai.`, { level: 'warn' });
  }
  return {};
}

export function startAccessRefresh() {
  setInterval(() => refreshDomainAccess().catch((err) => console.error('[access] resolve gagal:', err.message)), RESOLVE_EVERY_MS).unref();
}
