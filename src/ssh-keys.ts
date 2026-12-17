// Public key SSH per akun portal, untuk membuka tunnel ke PostgreSQL di VPS (lihat CLAUDE.md §4.32).
// Kunci disimpan di database. Portal menulis file authorized_keys untuk user "pgtunnel"; layanan root (belum dipasang)
// yang menyalinnya ke /home/pgtunnel/.ssh/authorized_keys. Setiap baris dibatasi hanya ke 127.0.0.1:5432.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { PortalError, meta } from './db.js';

export const SSH_KEY_MAX_PER_ACCOUNT = 10;
export const SSH_KEY_MIN_RSA_BITS = 3072;
const MAX_KEY_LENGTH = 2048;
const ALLOWED_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'] as const;
export const TUNNEL_OPTIONS = 'restrict,port-forwarding,permitopen="127.0.0.1:5432"';

export interface ParsedSshKey {
  keyType: string;
  blob: string; // base64 blob, tanpa komentar
  fingerprint: string; // SHA256:... (format ssh-keygen -l)
}

// Membaca string bertipe SSH (uint32 panjang + isi) dari blob.
function readString(buf: Buffer, offset: number): { value: Buffer; next: number } {
  if (offset + 4 > buf.length) throw new Error('blob terpotong');
  const len = buf.readUInt32BE(offset);
  const start = offset + 4;
  if (start + len > buf.length) throw new Error('blob terpotong');
  return { value: buf.subarray(start, start + len), next: start + len };
}

// Parsing dan validasi satu baris public key. Opsi (mis. command=...) dan baris ganda ditolak.
export function parseSshPublicKey(input: unknown): ParsedSshKey {
  if (typeof input !== 'string') throw new PortalError(400, 'Public key tidak valid.');
  const text = input.trim();
  if (!text || text.length > MAX_KEY_LENGTH || /[\r\n]/.test(text)) {
    throw new PortalError(400, 'Public key tidak valid. Tempelkan satu baris, mis. ssh-ed25519 AAAA... komentar.');
  }
  const parts = text.split(/\s+/);
  const keyType = parts[0];
  if (!(ALLOWED_TYPES as readonly string[]).includes(keyType) || parts.length < 2) {
    throw new PortalError(400, 'Jenis kunci tidak didukung. Pakai ed25519, ecdsa, atau RSA minimal 3072 bit.');
  }
  const blob = parts[1];
  let raw: Buffer;
  try {
    raw = Buffer.from(blob, 'base64');
    if (raw.toString('base64') !== blob) throw new Error('base64');
  } catch {
    throw new PortalError(400, 'Public key tidak valid (base64).');
  }
  try {
    const { value: typeBytes, next } = readString(raw, 0);
    if (typeBytes.toString('utf8') !== keyType) throw new Error('jenis tidak cocok');
    if (keyType === 'ssh-rsa') {
      const e = readString(raw, next);
      const n = readString(raw, e.next);
      const bits = (n.value[0] === 0 ? n.value.length - 1 : n.value.length) * 8;
      if (bits < SSH_KEY_MIN_RSA_BITS) {
        throw new PortalError(400, `RSA minimal ${SSH_KEY_MIN_RSA_BITS} bit. Gunakan ed25519 bila memungkinkan.`);
      }
    }
  } catch (err) {
    if (err instanceof PortalError) throw err;
    throw new PortalError(400, 'Public key tidak valid.');
  }
  const digest = crypto.createHash('sha256').update(raw).digest('base64').replace(/=+$/, '');
  return { keyType, blob, fingerprint: `SHA256:${digest}` };
}

// Label untuk tampilan dan komentar di file: huruf, angka, spasi, titik, strip, underscore.
export function cleanLabel(value: unknown): string {
  const label = typeof value === 'string' ? value.trim() : '';
  if (!label || label.length > 80) throw new PortalError(400, 'Label wajib diisi (maks 80 karakter).');
  return label;
}

export interface SshKeyRow {
  id: number;
  username: string;
  label: string;
  key_type: string;
  fingerprint: string;
  added_by: string | null;
  project_slug: string | null;
  created_at: Date;
  revoked_at: Date | null;
}

export interface SshKeyItem {
  id: number;
  username: string;
  label: string;
  keyType: string;
  fingerprint: string;
  addedBy: string | null;
  // Project yang dikelola bersama kunci ini (hanya pengelolaan di portal). null = semua project.
  projectSlug: string | null;
  createdAt: string;
  revokedAt: string | null;
}

const KEY_COLUMNS = 'id, username, label, key_type, fingerprint, added_by, project_slug, created_at, revoked_at';
const PROJECT_SLUG_RE = /^[a-z0-9_]{1,64}$/;

function toItem(r: SshKeyRow): SshKeyItem {
  return {
    id: Number(r.id),
    username: r.username,
    label: r.label,
    keyType: r.key_type,
    fingerprint: r.fingerprint,
    addedBy: r.added_by,
    projectSlug: r.project_slug,
    createdAt: new Date(r.created_at).toISOString(),
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
  };
}

export async function ensureSshKeySchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_ssh_keys (
      id          bigserial PRIMARY KEY,
      username    text NOT NULL,
      label       text NOT NULL,
      key_type    text NOT NULL,
      public_key  text NOT NULL,
      fingerprint text NOT NULL UNIQUE,
      created_at  timestamptz NOT NULL DEFAULT now(),
      revoked_at  timestamptz
    )
  `);
  await meta.query('ALTER TABLE portal_ssh_keys ADD COLUMN IF NOT EXISTS added_by text');
  // Scope project: pengelompokan di portal. Tidak mengubah baris authorized_keys (lihat renderTunnelKeys).
  await meta.query('ALTER TABLE portal_ssh_keys ADD COLUMN IF NOT EXISTS project_slug text');
  await meta.query('CREATE INDEX IF NOT EXISTS portal_ssh_keys_project_idx ON portal_ssh_keys (project_slug)');
  await meta.query('CREATE INDEX IF NOT EXISTS portal_ssh_keys_username_idx ON portal_ssh_keys (username, id DESC)');
}

// username = null: semua kunci. Selain itu: kunci milik akun itu ATAU yang didaftarkannya untuk rekan.
// projectSlug: hanya kunci yang di-scope ke project itu.
export async function listSshKeys({ username = null, projectSlug = null }: { username?: string | null; projectSlug?: string | null } = {}): Promise<SshKeyItem[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (username !== null) {
    params.push(username);
    where.push(`(username = $${params.length} OR added_by = $${params.length})`);
  }
  if (projectSlug !== null) {
    params.push(projectSlug);
    where.push(`project_slug = $${params.length}`);
  }
  const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
  const { rows } = await meta.query<SshKeyRow>(`SELECT ${KEY_COLUMNS} FROM portal_ssh_keys${clause} ORDER BY id DESC`, params);
  return rows.map(toItem);
}

// Hanya developer dan pemilik project yang boleh mengelola kunci untuk project itu. Project lain: 404 (tidak terlihat).
export async function assertProjectVisible(slug: string, account: { username: string; role: string }): Promise<void> {
  if (!PROJECT_SLUG_RE.test(slug)) throw new PortalError(404, 'Project tidak ditemukan.');
  const { rows } = await meta.query<{ owner_username: string | null }>(
    'SELECT owner_username FROM portal_projects WHERE slug = $1',
    [slug],
  );
  if (rows.length === 0) throw new PortalError(404, 'Project tidak ditemukan.');
  if (account.role !== 'developer' && rows[0].owner_username !== account.username) {
    throw new PortalError(404, 'Project tidak ditemukan.');
  }
}

// Scope project saat mendaftar: project harus ada, dan akun tujuan harus developer atau pemilik project.
async function resolveProjectScope(projectSlug: unknown, targetUsername: string, targetRole: string): Promise<string | null> {
  if (projectSlug === undefined || projectSlug === null || projectSlug === '') return null;
  if (typeof projectSlug !== 'string' || !PROJECT_SLUG_RE.test(projectSlug)) throw new PortalError(400, 'Project tidak valid.');
  const { rows } = await meta.query<{ owner_username: string | null }>(
    'SELECT owner_username FROM portal_projects WHERE slug = $1',
    [projectSlug],
  );
  if (rows.length === 0) throw new PortalError(404, 'Project tidak ditemukan.');
  if (targetRole !== 'developer' && rows[0].owner_username !== targetUsername) {
    throw new PortalError(400, 'Kunci hanya bisa di-scope ke project milik akun tujuan (atau akun developer).');
  }
  return projectSlug;
}

// Kunci didaftarkan atas nama akun `username` (akun sendiri, atau rekan yang sudah terdaftar di portal).
// `addedBy` = akun yang mendaftarkan, hanya dicatat untuk audit.
export async function addSshKey(input: { username: string; addedBy?: string; label: unknown; publicKey: unknown; projectSlug?: unknown }): Promise<SshKeyItem> {
  const label = cleanLabel(input.label);
  const key = parseSshPublicKey(input.publicKey);
  const { rows: target } = await meta.query<{ username: string; role: string }>(
    'SELECT username, role FROM portal_users WHERE username = $1',
    [input.username],
  );
  if (target.length === 0) throw new PortalError(404, 'Akun tujuan tidak ditemukan di portal.');
  const projectSlug = await resolveProjectScope(input.projectSlug, input.username, target[0].role);
  const { rows: count } = await meta.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM portal_ssh_keys WHERE username = $1 AND revoked_at IS NULL',
    [input.username],
  );
  if (count[0].n >= SSH_KEY_MAX_PER_ACCOUNT) {
    throw new PortalError(400, `Maksimal ${SSH_KEY_MAX_PER_ACCOUNT} kunci aktif per akun. Cabut kunci lama dulu.`);
  }
  let row: SshKeyRow;
  try {
    const { rows } = await meta.query<SshKeyRow>(
      `INSERT INTO portal_ssh_keys (username, label, key_type, public_key, fingerprint, added_by, project_slug)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${KEY_COLUMNS}`,
      [input.username, label, key.keyType, `${key.keyType} ${key.blob}`, key.fingerprint, input.addedBy ?? input.username, projectSlug],
    );
    row = rows[0];
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw new PortalError(400, 'Kunci ini sudah terdaftar.');
    throw err;
  }
  await writeTunnelKeys();
  return toItem(row);
}

// Pemilik kunci (akunnya), yang mendaftarkan, atau developer boleh mencabut.
export async function revokeSshKey(input: { id: unknown; username: string; isDeveloper: boolean }): Promise<{ id: number }> {
  const id = Number(input.id);
  if (!Number.isInteger(id) || id < 1) throw new PortalError(400, 'ID kunci tidak valid.');
  const { rows } = await meta.query<{ id: number }>(
    `UPDATE portal_ssh_keys SET revoked_at = now()
     WHERE id = $1 AND revoked_at IS NULL AND ($2::boolean OR username = $3 OR added_by = $3)
     RETURNING id`,
    [id, input.isDeveloper, input.username],
  );
  if (rows.length === 0) throw new PortalError(404, 'Kunci tidak ditemukan atau sudah dicabut.');
  await writeTunnelKeys();
  return { id: Number(rows[0].id) };
}

// Isi file authorized_keys untuk user pgtunnel. Hanya kunci aktif dari akun yang berstatus accepted.
export async function renderTunnelKeys(): Promise<string> {
  const { rows } = await meta.query<{ username: string; label: string; key_type: string; public_key: string }>(
    `SELECT k.username, k.label, k.key_type, k.public_key
     FROM portal_ssh_keys k JOIN portal_users u ON u.username = k.username
     WHERE k.revoked_at IS NULL AND u.status = 'accepted'
     ORDER BY k.id`,
  );
  const lines = rows.map((r) => {
    const blob = r.public_key.split(/\s+/)[1];
    // Komentar hanya dari karakter aman, supaya tidak ada baris baru atau opsi yang bisa disisipkan.
    const comment = `${r.username}:${r.label}`.replace(/[^A-Za-z0-9 ._:-]/g, '');
    return `${TUNNEL_OPTIONS} ${r.key_type} ${blob} ${comment}`;
  });
  return lines.length ? `${lines.join('\n')}\n` : '';
}

// Tulis file untuk disalin layanan root. Penulisan atomik: tulis ke berkas sementara lalu ganti.
export async function writeTunnelKeys(): Promise<void> {
  const file = config.tunnelKeysFile;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o750 });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, await renderTunnelKeys(), { mode: 0o640 });
  await fs.rename(tmp, file);
}
