// Penyimpanan file per project. Setiap project punya satu bucket dan satu access key di Garage,
// dengan izin hanya untuk bucket itu (mirip role PostgreSQL per project). Metadata objek ada di pg_portal.
// - Akses: owner/developer lewat sesi Clerk (/api/databases/:slug/storage), atau token storage (pgp_st_...) lewat /v1.
// - Bucket public: file bisa dibuka tanpa login lewat /f/:slug/<path>. Bucket private: wajib token.
// Semua file dilayani lewat portal (proxy). Kunci Garage tidak pernah keluar dari server.
import crypto from 'node:crypto';
import { decryptSecret, encryptSecret } from './crypto.js';
import { findProject, logProject, meta, PortalError } from './db.js';
import { garageAdmin, garageConfig, s3Delete, s3EmptyBucket, s3Get, s3Put, type S3Credentials } from './garage.js';
import { COMPRESSIBLE_TYPES, IMAGE_MAX_DIM_MAX, IMAGE_MAX_DIM_MIN, compressImage, sniffImageType } from './imgopt.js';

export const STORAGE_MAX_OBJECT_BYTES = 50 * 1024 * 1024;
export const STORAGE_MAX_KEY_LENGTH = 512;
export const STORAGE_TOKEN_PREFIX = 'pgp_st_';
export const STORAGE_TOKEN_SCOPES = ['read', 'read_write'] as const;
export type StorageTokenScope = (typeof STORAGE_TOKEN_SCOPES)[number];
export const STORAGE_TOKEN_DEFAULT_DAYS = 90;
export const STORAGE_TOKEN_MAX_DAYS = 365;
export const STORAGE_TOKEN_MAX_ACTIVE = 10;
const DEFAULT_CONTENT_TYPE = 'application/octet-stream';

export type StorageVisibility = 'public' | 'private';

export interface StorageBucketRow {
  slug: string;
  bucket_name: string;
  garage_bucket_id: string;
  garage_key_id: string;
  secret_enc: string;
  visibility: StorageVisibility;
  created_at: Date;
}

export interface StorageObjectInfo {
  key: string;
  size: number;
  contentType: string;
  updatedAt: Date;
}

export async function ensureStorageSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_storage_buckets (
      slug             TEXT PRIMARY KEY,
      bucket_name      TEXT NOT NULL UNIQUE,
      garage_bucket_id TEXT NOT NULL,
      garage_key_id    TEXT NOT NULL,
      secret_enc       TEXT NOT NULL,
      visibility       TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private')),
      created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_storage_objects (
      slug         TEXT NOT NULL,
      object_key   TEXT NOT NULL,
      size_bytes   BIGINT NOT NULL,
      content_type TEXT NOT NULL,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (slug, object_key)
    )
  `);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_storage_tokens (
      id           SERIAL PRIMARY KEY,
      slug         TEXT NOT NULL,
      name         TEXT NOT NULL,
      token_hash   TEXT NOT NULL UNIQUE,
      prefix       TEXT NOT NULL,
      scope        TEXT NOT NULL CHECK (scope IN ('read', 'read_write')),
      created_by   TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at   TIMESTAMPTZ,
      revoked_at   TIMESTAMPTZ,
      last_used_at TIMESTAMPTZ
    )
  `);
}

// Garage: nama bucket huruf kecil, angka, dan tanda hubung. Slug project memakai underscore, jadi diganti.
export function bucketNameFor(slug: string): string {
  return `pgp-${slug.replace(/_/g, '-')}`;
}

// Serialisasi per project: unggah dan hapus tidak boleh berjalan bersamaan, supaya cek kuota tetap benar.
const slugQueues = new Map<string, Promise<unknown>>();
export function withSlugLock<T>(slug: string, fn: () => Promise<T>): Promise<T> {
  const prev = slugQueues.get(slug) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  slugQueues.set(slug, tail);
  void tail.then(() => {
    if (slugQueues.get(slug) === tail) slugQueues.delete(slug);
  });
  return run;
}

// Kunci objek: segmen dipisah "/", tidak boleh kosong, ".", "..", atau berisi karakter kontrol / backslash.
export function validateObjectKey(raw: string): string {
  if (!raw || raw.length > STORAGE_MAX_KEY_LENGTH) {
    throw new PortalError(400, `Nama file wajib diisi, maksimal ${STORAGE_MAX_KEY_LENGTH} karakter.`);
  }
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.' || segment === '..' || /[\x00-\x1f\x7f\\]/.test(segment)) {
      throw new PortalError(400, 'Nama file tidak valid.');
    }
  }
  return raw;
}

// Path dari URL (setelah prefix) didekode per segmen, lalu divalidasi.
export function keyFromPathname(pathname: string, prefix: string): string {
  const rest = pathname.slice(pathname.indexOf(prefix) + prefix.length);
  const decoded = rest.split('/').map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      throw new PortalError(400, 'Nama file tidak valid.');
    }
  });
  return validateObjectKey(decoded.join('/'));
}

// Tipe konten dari header. Hanya bentuk type/subtype yang diterima, selain itu octet-stream.
export function sanitizeContentType(value: string | undefined | null): string {
  const type = (value ?? '').split(';')[0].trim().toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) && type.length <= 127 ? type : DEFAULT_CONTENT_TYPE;
}

// Tipe yang bisa menjalankan skrip di browser dipaksa diunduh, agar tidak jadi XSS di domain publik.
export function isActiveContent(contentType: string): boolean {
  return /html|svg|xml|javascript|ecmascript/.test(contentType);
}

// Cek kuota: total storage setelah perubahan tidak boleh melebihi paket project.
export function assertWithinQuota(args: { usedBytes: number; replacedBytes: number; newBytes: number; planBytes: number }): void {
  const after = args.usedBytes - args.replacedBytes + args.newBytes;
  if (after > args.planBytes) {
    throw new PortalError(413, 'Kuota storage project tidak cukup. Hapus file atau naikkan paket project.');
  }
}

export async function getBucket(slug: string): Promise<StorageBucketRow | null> {
  const { rows } = await meta.query<StorageBucketRow>('SELECT * FROM portal_storage_buckets WHERE slug = $1', [slug]);
  return rows[0] ?? null;
}

async function requireBucket(slug: string): Promise<StorageBucketRow> {
  const bucket = await getBucket(slug);
  if (!bucket) throw new PortalError(409, 'Penyimpanan file belum diaktifkan untuk project ini.');
  return bucket;
}

function credsOf(bucket: StorageBucketRow): S3Credentials {
  return { accessKeyId: bucket.garage_key_id, secretAccessKey: decryptSecret(bucket.secret_enc) };
}

export async function usedBytes(slug: string): Promise<number> {
  const { rows } = await meta.query<{ used: string }>(
    'SELECT COALESCE(SUM(size_bytes), 0)::text AS used FROM portal_storage_objects WHERE slug = $1',
    [slug],
  );
  return Number(rows[0]?.used ?? 0);
}

export interface StorageStatus {
  enabled: boolean;
  visibility: StorageVisibility | null;
  bucket: string | null;
  usedBytes: number;
  planBytes: number;
  maxObjectBytes: number;
}

export async function storageStatus(slug: string): Promise<StorageStatus> {
  const project = await findProject(slug);
  const bucket = await getBucket(slug);
  return {
    enabled: bucket !== null,
    visibility: bucket?.visibility ?? null,
    bucket: bucket?.bucket_name ?? null,
    usedBytes: await usedBytes(slug),
    planBytes: Number(project.plan_bytes),
    maxObjectBytes: STORAGE_MAX_OBJECT_BYTES,
  };
}

export async function enableStorage(slug: string, actor: string | null): Promise<StorageStatus> {
  garageConfig();
  const project = await findProject(slug);
  if (project.status !== 'active') throw new PortalError(403, 'Project tidak aktif. Aktifkan project sebelum mengaktifkan storage.');
  if (await getBucket(slug)) throw new PortalError(409, 'Penyimpanan file sudah aktif untuk project ini.');

  const bucketName = bucketNameFor(slug);
  let bucketId: string | null = null;
  let keyId: string | null = null;
  try {
    const bucket = await garageAdmin<{ id: string }>('CreateBucket', { globalAlias: bucketName });
    if (!bucket?.id) throw new Error('CreateBucket tanpa id');
    bucketId = bucket.id;
    const key = await garageAdmin<{ accessKeyId: string; secretAccessKey: string }>('CreateKey', {
      name: `${slug}-storage`,
      neverExpires: true,
    });
    if (!key?.accessKeyId || !key.secretAccessKey) throw new Error('CreateKey tanpa kredensial');
    keyId = key.accessKeyId;
    // Hanya read dan write. Owner tidak diberikan, jadi key project tidak bisa mengubah izin bucket sendiri.
    await garageAdmin('AllowBucketKey', {
      bucketId,
      accessKeyId: keyId,
      permissions: { read: true, write: true, owner: false },
    });
    await meta.query(
      `INSERT INTO portal_storage_buckets (slug, bucket_name, garage_bucket_id, garage_key_id, secret_enc)
       VALUES ($1, $2, $3, $4, $5)`,
      [slug, bucketName, bucketId, keyId, encryptSecret(key.secretAccessKey)],
    );
  } catch (err) {
    // Bersihkan sisa yang sudah terbentuk agar tidak ada bucket atau key yatim.
    console.error('[storage] aktivasi gagal:', (err as Error).message);
    if (keyId) await garageAdmin('DeleteKey', undefined, { id: keyId }).catch(() => {});
    if (bucketId) await garageAdmin('DeleteBucket', undefined, { id: bucketId }).catch(() => {});
    throw new PortalError(502, 'Penyimpanan file gagal dibuat. Coba lagi beberapa saat.');
  }
  await logProject(slug, 'storage.enabled', `Penyimpanan file aktif (bucket ${bucketName})`, { actor });
  return storageStatus(slug);
}

export async function setVisibility(slug: string, visibility: unknown, actor: string | null): Promise<StorageStatus> {
  if (visibility !== 'public' && visibility !== 'private') {
    throw new PortalError(400, 'Visibilitas harus public atau private.');
  }
  await requireBucket(slug);
  await meta.query('UPDATE portal_storage_buckets SET visibility = $2 WHERE slug = $1', [slug, visibility]);
  await logProject(slug, 'storage.visibility', `Visibilitas penyimpanan diubah ke ${visibility}`, { level: 'warn', actor });
  return storageStatus(slug);
}

// Unggah (atau timpa) satu file. Hanya project aktif, di bawah batas ukuran per file dan kuota project.
// Parameter ?maxDim= untuk unggah gambar. Kosong = tidak diperkecil.
export function parseMaxDim(raw: string | undefined | null): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (!/^\d+$/.test(raw)) throw new PortalError(400, 'maxDim harus berupa angka.');
  const n = Number(raw);
  if (n < IMAGE_MAX_DIM_MIN || n > IMAGE_MAX_DIM_MAX) {
    throw new PortalError(400, `maxDim harus antara ${IMAGE_MAX_DIM_MIN} dan ${IMAGE_MAX_DIM_MAX} px.`);
  }
  return n;
}

export async function putObject(args: {
  slug: string;
  key: string;
  body: Buffer;
  contentType: string;
  actor: string | null;
  // Bila diisi dan file berupa JPEG/PNG/WebP: sisi terpanjang dibatasi nilai ini (kompresi di imgopt).
  maxDim?: number | null;
}): Promise<StorageObjectInfo> {
  const { slug, key, actor } = args;
  let body = args.body;
  let contentType = sanitizeContentType(args.contentType);
  if (body.byteLength > STORAGE_MAX_OBJECT_BYTES) throw new PortalError(413, 'Ukuran file melebihi batas 50 MB.');
  const project = await findProject(slug);
  if (project.status !== 'active') throw new PortalError(403, 'Project tidak aktif. Penulisan file ditangguhkan.');
  if (args.maxDim && COMPRESSIBLE_TYPES.has(contentType)) {
    // Gagal kompres (data rusak, format tak didukung) bukan alasan menolak: file asli disimpan.
    const smaller = await compressImage(body, args.maxDim).catch(() => null);
    if (smaller) {
      body = smaller;
      contentType = sniffImageType(smaller) ?? contentType;
    }
  }

  return withSlugLock(slug, async () => {
    const bucket = await requireBucket(slug);
    const old = await meta.query<{ size_bytes: string }>(
      'SELECT size_bytes FROM portal_storage_objects WHERE slug = $1 AND object_key = $2',
      [slug, key],
    );
    assertWithinQuota({
      usedBytes: await usedBytes(slug),
      replacedBytes: Number(old.rows[0]?.size_bytes ?? 0),
      newBytes: body.byteLength,
      planBytes: Number(project.plan_bytes),
    });
    await s3Put(credsOf(bucket), bucket.bucket_name, key, body, contentType);
    const { rows } = await meta.query<{ updated_at: Date }>(
      `INSERT INTO portal_storage_objects (slug, object_key, size_bytes, content_type, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (slug, object_key) DO UPDATE
         SET size_bytes = EXCLUDED.size_bytes, content_type = EXCLUDED.content_type, updated_at = now()
       RETURNING updated_at`,
      [slug, key, body.byteLength, contentType],
    );
    await logProject(slug, 'storage.put', `${key} (${body.byteLength} byte)`, { actor });
    return { key, size: body.byteLength, contentType, updatedAt: rows[0].updated_at };
  });
}

export async function listObjects(
  slug: string,
  opts: { prefix?: string; after?: string; limit?: number },
): Promise<{ items: StorageObjectInfo[]; nextCursor: string | null }> {
  await requireBucket(slug);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
  const { rows } = await meta.query<{ object_key: string; size_bytes: string; content_type: string; updated_at: Date }>(
    `SELECT object_key, size_bytes, content_type, updated_at FROM portal_storage_objects
     WHERE slug = $1 AND starts_with(object_key, $2) AND object_key > $3
     ORDER BY object_key LIMIT $4`,
    [slug, opts.prefix ?? '', opts.after ?? '', limit + 1],
  );
  const page = rows.slice(0, limit).map((r) => ({
    key: r.object_key,
    size: Number(r.size_bytes),
    contentType: r.content_type,
    updatedAt: r.updated_at,
  }));
  const nextCursor = rows.length > limit ? page[page.length - 1].key : null;
  return { items: page, nextCursor };
}

export async function getObjectInfo(slug: string, key: string): Promise<StorageObjectInfo | null> {
  const { rows } = await meta.query<{ size_bytes: string; content_type: string; updated_at: Date }>(
    'SELECT size_bytes, content_type, updated_at FROM portal_storage_objects WHERE slug = $1 AND object_key = $2',
    [slug, key],
  );
  const r = rows[0];
  return r ? { key, size: Number(r.size_bytes), contentType: r.content_type, updatedAt: r.updated_at } : null;
}

// Mengembalikan respons Garage (body stream) untuk file yang ada di metadata. Null bila tidak ada.
export async function openObject(slug: string, key: string): Promise<{ info: StorageObjectInfo; body: ReadableStream } | null> {
  const info = await getObjectInfo(slug, key);
  if (!info) return null;
  const bucket = await requireBucket(slug);
  const res = await s3Get(credsOf(bucket), bucket.bucket_name, key);
  if (res.status === 404 || !res.body) return null;
  return { info, body: res.body };
}

export async function deleteObject(slug: string, key: string, actor: string | null): Promise<void> {
  const project = await findProject(slug);
  if (project.status !== 'active') throw new PortalError(403, 'Project tidak aktif. Penghapusan file ditangguhkan.');
  await withSlugLock(slug, async () => {
    const bucket = await requireBucket(slug);
    const info = await getObjectInfo(slug, key);
    if (!info) throw new PortalError(404, 'File tidak ditemukan.');
    await s3Delete(credsOf(bucket), bucket.bucket_name, key);
    await meta.query('DELETE FROM portal_storage_objects WHERE slug = $1 AND object_key = $2', [slug, key]);
    await logProject(slug, 'storage.delete', key, { actor });
  });
}

// Dipanggil saat project dihapus. Mengosongkan bucket lalu menghapus bucket, key, dan metadata.
// Bila Garage gagal, error diteruskan: project jangan dihapus sebelum bucket-nya benar-benar bersih.
export async function deleteStorageForProject(slug: string): Promise<void> {
  const bucket = await getBucket(slug);
  if (!bucket) return;
  await withSlugLock(slug, async () => {
    await s3EmptyBucket(credsOf(bucket), bucket.bucket_name);
    await garageAdmin('DeleteBucket', undefined, { id: bucket.garage_bucket_id });
    await garageAdmin('DeleteKey', undefined, { id: bucket.garage_key_id });
    await meta.query('DELETE FROM portal_storage_objects WHERE slug = $1', [slug]);
    await meta.query('DELETE FROM portal_storage_tokens WHERE slug = $1', [slug]);
    await meta.query('DELETE FROM portal_storage_buckets WHERE slug = $1', [slug]);
  });
}

// ---------- Token storage ----------

export interface StorageTokenPublic {
  id: number;
  name: string;
  prefix: string;
  scope: StorageTokenScope;
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
}

export function hashStorageToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function parseStorageScope(value: unknown): StorageTokenScope {
  if (value === undefined || value === null || value === '') return 'read';
  if (!(STORAGE_TOKEN_SCOPES as readonly string[]).includes(value as string)) {
    throw new PortalError(400, 'Scope tidak dikenal. Pilih read atau read_write.');
  }
  return value as StorageTokenScope;
}

export function parseStorageExpiryDays(value: unknown): number {
  if (value === undefined || value === null || value === '') return STORAGE_TOKEN_DEFAULT_DAYS;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > STORAGE_TOKEN_MAX_DAYS) {
    throw new PortalError(400, `Masa berlaku token harus 1 sampai ${STORAGE_TOKEN_MAX_DAYS} hari.`);
  }
  return n;
}

export async function createStorageToken(input: {
  slug: string;
  name: unknown;
  scope: unknown;
  expiresInDays: unknown;
  actor: string | null;
}): Promise<StorageTokenPublic & { token: string }> {
  await requireBucket(input.slug);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) throw new PortalError(400, 'Nama token wajib diisi, maksimal 80 karakter.');
  const scope = parseStorageScope(input.scope);
  const days = parseStorageExpiryDays(input.expiresInDays);
  const active = await meta.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM portal_storage_tokens
     WHERE slug = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
    [input.slug],
  );
  if (Number(active.rows[0].n) >= STORAGE_TOKEN_MAX_ACTIVE) {
    throw new PortalError(409, `Maksimal ${STORAGE_TOKEN_MAX_ACTIVE} token aktif per project. Cabut token yang tidak dipakai.`);
  }
  const token = STORAGE_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  const { rows } = await meta.query<{ id: number; created_at: Date; expires_at: Date }>(
    `INSERT INTO portal_storage_tokens (slug, name, token_hash, prefix, scope, created_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7))
     RETURNING id, created_at, expires_at`,
    [input.slug, name, hashStorageToken(token), token.slice(0, STORAGE_TOKEN_PREFIX.length + 8), scope, input.actor, days],
  );
  await logProject(input.slug, 'storage.token.created', `Token storage "${name}" (${scope}, ${days} hari)`, { actor: input.actor });
  return {
    id: rows[0].id,
    name,
    prefix: token.slice(0, STORAGE_TOKEN_PREFIX.length + 8),
    scope,
    createdAt: rows[0].created_at,
    expiresAt: rows[0].expires_at,
    revokedAt: null,
    lastUsedAt: null,
    token,
  };
}

export async function listStorageTokens(slug: string): Promise<StorageTokenPublic[]> {
  const { rows } = await meta.query(
    `SELECT id, name, prefix, scope, created_at, expires_at, revoked_at, last_used_at
     FROM portal_storage_tokens WHERE slug = $1 ORDER BY id DESC`,
    [slug],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scope: r.scope,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    lastUsedAt: r.last_used_at,
  }));
}

export async function revokeStorageToken(slug: string, id: unknown, actor: string | null): Promise<void> {
  const tokenId = Number(id);
  if (!Number.isInteger(tokenId) || tokenId < 1) throw new PortalError(400, 'ID token tidak valid.');
  const { rows } = await meta.query<{ name: string }>(
    `UPDATE portal_storage_tokens SET revoked_at = now()
     WHERE id = $1 AND slug = $2 AND revoked_at IS NULL RETURNING name`,
    [tokenId, slug],
  );
  if (!rows[0]) throw new PortalError(404, 'Token tidak ditemukan atau sudah dicabut.');
  await logProject(slug, 'storage.token.revoked', `Token storage "${rows[0].name}" dicabut`, { level: 'warn', actor });
}

export interface VerifiedStorageToken {
  tokenId: number;
  slug: string;
  scope: StorageTokenScope;
  projectStatus: string;
}

// Token valid bila tidak dicabut, belum kedaluwarsa, dan project-nya ada. Null bila tidak valid.
export async function verifyStorageToken(raw: string): Promise<VerifiedStorageToken | null> {
  if (!raw.startsWith(STORAGE_TOKEN_PREFIX)) return null;
  const { rows } = await meta.query(
    `SELECT t.id, t.slug, t.scope, p.status AS project_status
     FROM portal_storage_tokens t JOIN portal_projects p ON p.slug = t.slug
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())`,
    [hashStorageToken(raw)],
  );
  const row = rows[0];
  if (!row) return null;
  await meta.query('UPDATE portal_storage_tokens SET last_used_at = now() WHERE id = $1', [row.id]);
  return { tokenId: row.id, slug: row.slug, scope: row.scope, projectStatus: row.project_status };
}
