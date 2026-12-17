// Token API per project untuk aplikasi eksternal (mis. Next.js di Vercel). Lihat security-review/desain-token-api-project.md.
// Token = "pgp_pj_" + 32 byte acak. Database hanya menyimpan sha256-nya; token asli tampil sekali saat dibuat.
// Token terikat ke satu project. Tidak ada SQL bebas lewat jalur ini (lihat route /v1).
import crypto from 'node:crypto';
import { PortalError, meta } from './db.js';

export const API_TOKEN_PREFIX = 'pgp_pj_';
export const API_TOKEN_MAX_ACTIVE = 5;
export const API_TOKEN_DEFAULT_DAYS = 90;
export const API_TOKEN_MAX_DAYS = 365;
// migrate hanya bisa memicu migrasi yang terdaftar di server (POST /migrate). Tidak bisa SQL bebas, tidak bisa baca data.
export const API_TOKEN_SCOPES = ['read', 'read_write', 'migrate'] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];
export const API_TOKEN_MIGRATE_MAX_DAYS = 90;

// Pemeriksaan "terakhir dipakai" hanya menulis ke database kalau data lama lebih dari satu menit.
const LAST_USED_WRITE_EVERY_MS = 60_000;
const TABLE_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const MAX_TABLES = 50;

export interface ApiTokenRow {
  id: number;
  slug: string;
  name: string;
  prefix: string;
  scope: ApiTokenScope;
  tables: string[] | null;
  created_by: string;
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
  revoked_at: Date | null;
  revoked_by: string | null;
}

export interface ApiTokenPublic {
  id: number;
  name: string;
  prefix: string;
  scope: ApiTokenScope;
  tables: string[] | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

export interface ApiTokenCreated extends ApiTokenPublic {
  token: string;
}

export interface VerifiedApiToken {
  tokenId: number;
  slug: string;
  scope: ApiTokenScope;
  tables: string[] | null;
  projectStatus: string;
}

export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateApiToken(): string {
  return API_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

// Status token dari waktu. Yang dicabut selalu "revoked", meski masa berlakunya belum habis.
export function apiTokenStatus(row: { revoked_at: Date | string | null; expires_at: Date | string | null }, now = new Date()): 'active' | 'expired' | 'revoked' {
  if (row.revoked_at) return 'revoked';
  // expires_at NULL berarti lifetime (tanpa batas).
  if (row.expires_at && new Date(row.expires_at) <= now) return 'expired';
  return 'active';
}

export function parseScope(value: unknown): ApiTokenScope {
  if (value === undefined || value === null || value === '') return 'read';
  if (!(API_TOKEN_SCOPES as readonly string[]).includes(value as string)) {
    throw new PortalError(400, 'Scope tidak dikenal. Pilih read, read_write, atau migrate.');
  }
  return value as ApiTokenScope;
}

// Masa berlaku dalam hari, atau null untuk lifetime (tanpa batas).
// Token migrate maksimal API_TOKEN_MIGRATE_MAX_DAYS hari, atau lifetime (tanpa batas).
export function parseExpiryDays(value: unknown, scope: ApiTokenScope = 'read'): number | null {
  const migrate = scope === 'migrate';
  const max = migrate ? API_TOKEN_MIGRATE_MAX_DAYS : API_TOKEN_MAX_DAYS;
  if (value === undefined || value === null || value === '') return API_TOKEN_DEFAULT_DAYS;
  if (value === 'lifetime') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new PortalError(400, `Masa berlaku harus 1 sampai ${max} hari.`);
  }
  return n;
}

// Daftar tabel yang boleh dijangkau token. null = semua tabel project.
export function parseTables(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new PortalError(400, 'Daftar tabel harus berupa array.');
  if (value.length === 0) return null;
  if (value.length > MAX_TABLES) throw new PortalError(400, `Maksimal ${MAX_TABLES} tabel per token.`);
  const names = value.map((v) => {
    if (typeof v !== 'string' || !TABLE_NAME_RE.test(v)) {
      throw new PortalError(400, 'Nama tabel tidak valid.');
    }
    return v;
  });
  return [...new Set(names)];
}

export function parseTokenName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80) throw new PortalError(400, 'Nama token wajib diisi (maks 80 karakter).');
  return name;
}

export async function ensureApiTokenSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_project_tokens (
      id           bigserial PRIMARY KEY,
      slug         text NOT NULL REFERENCES portal_projects(slug) ON DELETE CASCADE,
      name         text NOT NULL,
      token_hash   text NOT NULL UNIQUE,
      prefix       text NOT NULL,
      scope        text NOT NULL DEFAULT 'read' CHECK (scope IN ('read', 'read_write')),
      tables       text[],
      created_by   text NOT NULL,
      created_at   timestamptz NOT NULL DEFAULT now(),
      expires_at   timestamptz,
      last_used_at timestamptz,
      revoked_at   timestamptz,
      revoked_by   text
    )
  `);
  // Tabel lama dibuat dengan expires_at NOT NULL. Lifetime butuh NULL.
  await meta.query('ALTER TABLE portal_project_tokens ALTER COLUMN expires_at DROP NOT NULL');
  // Scope migrate ditambahkan kemudian: CHECK lama hanya mengizinkan read dan read_write.
  await meta.query('ALTER TABLE portal_project_tokens DROP CONSTRAINT IF EXISTS portal_project_tokens_scope_check');
  await meta.query(
    "ALTER TABLE portal_project_tokens ADD CONSTRAINT portal_project_tokens_scope_check CHECK (scope IN ('read', 'read_write', 'migrate'))",
  );
  await meta.query('CREATE INDEX IF NOT EXISTS portal_project_tokens_slug_idx ON portal_project_tokens (slug, id DESC)');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_project_token_audit (
      id         bigserial PRIMARY KEY,
      token_id   bigint,
      slug       text NOT NULL,
      action     text NOT NULL,
      table_name text,
      row_count  integer,
      ip         text,
      status     integer NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_project_token_audit_token_idx ON portal_project_token_audit (token_id, id DESC)');
}

function toPublic(row: ApiTokenRow): ApiTokenPublic {
  return {
    id: Number(row.id),
    name: row.name,
    prefix: row.prefix,
    scope: row.scope,
    tables: row.tables,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    status: apiTokenStatus(row),
  };
}

export async function createApiToken(input: {
  slug: string;
  name: unknown;
  scope?: unknown;
  tables?: unknown;
  expiresInDays?: unknown;
  actor: string;
}): Promise<ApiTokenCreated> {
  const name = parseTokenName(input.name);
  const scope = parseScope(input.scope);
  const tables = parseTables(input.tables);
  const days = parseExpiryDays(input.expiresInDays, scope);

  const { rows: count } = await meta.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM portal_project_tokens
     WHERE slug = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
    [input.slug],
  );
  if (count[0].n >= API_TOKEN_MAX_ACTIVE) {
    throw new PortalError(400, `Maksimal ${API_TOKEN_MAX_ACTIVE} token aktif per project. Cabut token lama dulu.`);
  }

  const token = generateApiToken();
  const { rows } = await meta.query<ApiTokenRow>(
    `INSERT INTO portal_project_tokens (slug, name, token_hash, prefix, scope, tables, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8::int IS NULL THEN NULL ELSE now() + ($8::int * interval '1 day') END)
     RETURNING *`,
    [input.slug, name, hashApiToken(token), token.slice(0, API_TOKEN_PREFIX.length + 8), scope, tables, input.actor, days],
  );
  return { ...toPublic(rows[0]), token };
}

// Daftar token project. Token asli tidak pernah ikut.
export async function listApiTokens(slug: string): Promise<ApiTokenPublic[]> {
  const { rows } = await meta.query<ApiTokenRow>(
    'SELECT * FROM portal_project_tokens WHERE slug = $1 ORDER BY id DESC',
    [slug],
  );
  return rows.map(toPublic);
}

export async function revokeApiToken(input: { slug: string; id: unknown; actor: string }): Promise<{ id: number }> {
  const id = Number(input.id);
  if (!Number.isInteger(id) || id < 1) throw new PortalError(400, 'ID token tidak valid.');
  const { rows } = await meta.query<{ id: number }>(
    `UPDATE portal_project_tokens SET revoked_at = now(), revoked_by = $3
     WHERE id = $1 AND slug = $2 AND revoked_at IS NULL
     RETURNING id`,
    [id, input.slug, input.actor],
  );
  if (rows.length === 0) throw new PortalError(404, 'Token tidak ditemukan atau sudah dicabut.');
  return { id: Number(rows[0].id) };
}

// Verifikasi token dari header Authorization. Mengembalikan null untuk semua kegagalan (pesan generik di pemanggil).
export async function verifyApiToken(token: string): Promise<VerifiedApiToken | null> {
  if (!token.startsWith(API_TOKEN_PREFIX)) return null;
  const { rows } = await meta.query<ApiTokenRow & { project_status: string; last_used_at: Date | null }>(
    `SELECT t.id, t.slug, t.scope, t.tables, t.expires_at, t.revoked_at, t.last_used_at, p.status AS project_status
     FROM portal_project_tokens t JOIN portal_projects p ON p.slug = t.slug
     WHERE t.token_hash = $1`,
    [hashApiToken(token)],
  );
  const row = rows[0];
  if (!row || apiTokenStatus(row) !== 'active') return null;

  const last = row.last_used_at ? new Date(row.last_used_at).getTime() : 0;
  if (Date.now() - last > LAST_USED_WRITE_EVERY_MS) {
    await meta.query('UPDATE portal_project_tokens SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => {});
  }
  return {
    tokenId: Number(row.id),
    slug: row.slug,
    scope: row.scope,
    tables: row.tables,
    projectStatus: row.project_status,
  };
}

export async function recordApiAudit(input: {
  tokenId: number | null;
  slug: string;
  action: string;
  tableName?: string | null;
  rowCount?: number | null;
  ip?: string | null;
  status: number;
}): Promise<void> {
  await meta.query(
    `INSERT INTO portal_project_token_audit (token_id, slug, action, table_name, row_count, ip, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [input.tokenId, input.slug, input.action, input.tableName ?? null, input.rowCount ?? null, input.ip ?? null, input.status],
  );
}
