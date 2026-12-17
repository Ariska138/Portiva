// Penyimpanan file per project. Tiga jalur:
// 1. /api/databases/:slug/storage/*  : owner/developer lewat sesi Clerk (kelola bucket, token, file).
// 2. /v1/projects/:slug/storage/*    : aplikasi eksternal lewat token storage (Bearer pgp_st_...).
// 3. /f/:slug/<path>                 : unduh file. Bucket public tanpa login; bucket private wajib token.
// Lihat src/storage.ts untuk aturan kuota, nama file, dan token.
import { Hono, type Context } from 'hono';
import { authBlocked, bearerToken, recordAuthFailure, takeRateSlot } from '../api-v1.js';
import { PortalError, findProject, validateName } from '../db.js';
import {
  STORAGE_MAX_OBJECT_BYTES, createStorageToken, deleteObject, enableStorage, isActiveContent, keyFromPathname, listObjects,
  listStorageTokens, openObject, parseMaxDim, putObject, revokeStorageToken, sanitizeContentType, setVisibility, storageStatus, getBucket,
  verifyStorageToken, type StorageObjectInfo, type VerifiedStorageToken,
} from '../storage.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

const OBJECTS_MARKER = '/storage/objects/';

function clientIp(c: Context<AppEnv>): string | null {
  const fwd = c.req.header('x-forwarded-for');
  return fwd ? fwd.split(',')[0].trim() || null : null;
}

// Body mentah untuk unggahan. Batas ukuran diperiksa dari header dulu, lalu dari hasil baca.
async function readUpload(c: Context<AppEnv>): Promise<Buffer> {
  const declared = Number(c.req.header('content-length') ?? 0);
  if (declared > STORAGE_MAX_OBJECT_BYTES) throw new PortalError(413, 'Ukuran file melebihi batas 50 MB.');
  const buf = Buffer.from(await c.req.arrayBuffer());
  if (buf.byteLength > STORAGE_MAX_OBJECT_BYTES) throw new PortalError(413, 'Ukuran file melebihi batas 50 MB.');
  return buf;
}

function fileHeaders(info: StorageObjectInfo, visibility: 'public' | 'private'): Record<string, string> {
  return {
    'Content-Type': info.contentType,
    'Content-Length': String(info.size),
    'Content-Disposition': isActiveContent(info.contentType) ? 'attachment' : 'inline',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': visibility === 'public' ? 'public, max-age=300' : 'private, no-store',
  };
}

function serializeObject(info: StorageObjectInfo) {
  return { key: info.key, size: info.size, contentType: info.contentType, updatedAt: info.updatedAt };
}

// ---------- 1. Owner / developer (sesi Clerk). loadProject sudah memeriksa kepemilikan. ----------

router.get('/api/databases/:slug/storage', async (c) => {
  const slug = c.req.param('slug');
  const [status, tokens] = await Promise.all([storageStatus(slug), listStorageTokens(slug)]);
  return c.json({ ...status, tokens });
});

router.post('/api/databases/:slug/storage/enable', async (c) => {
  return c.json(await enableStorage(c.req.param('slug'), c.get('user')), 201);
});

router.put('/api/databases/:slug/storage/visibility', async (c) => {
  const body = c.get('body') ?? {};
  return c.json(await setVisibility(c.req.param('slug'), body.visibility, c.get('user')));
});

router.get('/api/databases/:slug/storage/objects', async (c) => {
  const slug = c.req.param('slug');
  const prefix = c.req.query('prefix') ?? undefined;
  const after = c.req.query('after') ?? undefined;
  const limit = c.req.query('limit') ? Number(c.req.query('limit')) : undefined;
  const page = await listObjects(slug, { prefix, after, limit });
  return c.json({ items: page.items.map(serializeObject), nextCursor: page.nextCursor });
});

router.put('/api/databases/:slug/storage/objects/*', async (c) => {
  const slug = c.req.param('slug');
  const key = keyFromPathname(new URL(c.req.url).pathname, OBJECTS_MARKER);
  const body = await readUpload(c);
  const info = await putObject({
    slug,
    key,
    body,
    contentType: sanitizeContentType(c.req.header('content-type')),
    actor: c.get('user'),
    maxDim: parseMaxDim(c.req.query('maxDim')),
  });
  return c.json(serializeObject(info), 201);
});

router.get('/api/databases/:slug/storage/objects/*', async (c) => {
  const slug = c.req.param('slug');
  const key = keyFromPathname(new URL(c.req.url).pathname, OBJECTS_MARKER);
  const found = await openObject(slug, key);
  if (!found) throw new PortalError(404, 'File tidak ditemukan.');
  const bucket = await getBucket(slug);
  return c.body(found.body, 200, fileHeaders(found.info, bucket?.visibility ?? 'private'));
});

router.delete('/api/databases/:slug/storage/objects/*', async (c) => {
  const slug = c.req.param('slug');
  const key = keyFromPathname(new URL(c.req.url).pathname, OBJECTS_MARKER);
  await deleteObject(slug, key, c.get('user'));
  return c.body(null, 204);
});

router.post('/api/databases/:slug/storage/tokens', async (c) => {
  const body = c.get('body') ?? {};
  const created = await createStorageToken({
    slug: c.req.param('slug'),
    name: body.name,
    scope: body.scope,
    expiresInDays: body.expiresInDays,
    actor: c.get('user'),
  });
  // Token asli hanya tampil sekali. Setelah itu hanya prefix yang bisa dilihat.
  c.header('Cache-Control', 'no-store');
  return c.json(created, 201);
});

router.get('/api/databases/:slug/storage/tokens', async (c) => {
  return c.json(await listStorageTokens(c.req.param('slug')));
});

router.delete('/api/databases/:slug/storage/tokens/:id', async (c) => {
  await revokeStorageToken(c.req.param('slug'), c.req.param('id'), c.get('user'));
  return c.body(null, 204);
});

// ---------- 2 & 3. Token storage dan akses publik (tanpa sesi Clerk) ----------

// Token valid, cocok dengan slug, scope cukup, dan project aktif. Pembatas laju per token.
async function tokenAuth(c: Context<AppEnv>, slug: string, needWrite: boolean): Promise<VerifiedStorageToken> {
  const ip = clientIp(c);
  if (authBlocked(ip)) throw new PortalError(429, 'Terlalu banyak percobaan token yang gagal. Coba lagi beberapa menit lagi.');
  const raw = bearerToken(c.req.header('authorization'));
  const verified = raw ? await verifyStorageToken(raw) : null;
  if (!verified) {
    recordAuthFailure(ip);
    throw new PortalError(401, 'Token tidak valid atau sudah tidak berlaku.');
  }
  if (verified.slug !== slug) throw new PortalError(404, 'Project tidak ditemukan.');
  if (needWrite && verified.scope !== 'read_write') throw new PortalError(403, 'Token ini hanya boleh membaca (scope read).');
  if (verified.projectStatus !== 'active') throw new PortalError(403, 'Project tidak aktif. Akses file ditangguhkan.');
  if (!takeRateSlot(`st:${verified.tokenId}`)) throw new PortalError(429, 'Terlalu banyak permintaan. Coba lagi sebentar.');
  return verified;
}

router.get('/v1/projects/:slug/storage/objects', async (c) => {
  const slug = c.req.param('slug');
  await tokenAuth(c, slug, false);
  const prefix = c.req.query('prefix') ?? undefined;
  const after = c.req.query('after') ?? undefined;
  const limit = c.req.query('limit') ? Number(c.req.query('limit')) : undefined;
  const page = await listObjects(slug, { prefix, after, limit });
  return c.json({ items: page.items.map(serializeObject), nextCursor: page.nextCursor });
});

router.get('/v1/projects/:slug/storage/objects/*', async (c) => {
  const slug = c.req.param('slug');
  await tokenAuth(c, slug, false);
  const key = keyFromPathname(new URL(c.req.url).pathname, OBJECTS_MARKER);
  const found = await openObject(slug, key);
  if (!found) throw new PortalError(404, 'File tidak ditemukan.');
  const bucket = await getBucket(slug);
  return c.body(found.body, 200, fileHeaders(found.info, bucket?.visibility ?? 'private'));
});

router.put('/v1/projects/:slug/storage/objects/*', async (c) => {
  const slug = c.req.param('slug');
  await tokenAuth(c, slug, true);
  const key = keyFromPathname(new URL(c.req.url).pathname, OBJECTS_MARKER);
  const body = await readUpload(c);
  const info = await putObject({
    slug,
    key,
    body,
    contentType: sanitizeContentType(c.req.header('content-type')),
    actor: 'token-storage',
    maxDim: parseMaxDim(c.req.query('maxDim')),
  });
  return c.json(serializeObject(info), 201);
});

router.delete('/v1/projects/:slug/storage/objects/*', async (c) => {
  const slug = c.req.param('slug');
  await tokenAuth(c, slug, true);
  const key = keyFromPathname(new URL(c.req.url).pathname, OBJECTS_MARKER);
  await deleteObject(slug, key, 'token-storage');
  return c.body(null, 204);
});

// Unduh publik. Respons selalu 404 untuk file yang tidak ada, bucket tidak ada, atau private tanpa token yang sah.
// Dengan begitu tidak ada informasi tentang keberadaan file atau project.
router.get('/f/:slug/*', async (c) => {
  let slug: string;
  let status: string;
  try {
    slug = validateName(c.req.param('slug'));
    status = (await findProject(slug)).status;
  } catch {
    throw new PortalError(404, 'File tidak ditemukan.');
  }
  const bucket = await getBucket(slug);
  if (!bucket) throw new PortalError(404, 'File tidak ditemukan.');
  // Sama seperti jalur token: project yang tidak aktif (mis. kuota habis atau dijeda) menangguhkan akses file.
  if (status !== 'active') throw new PortalError(403, 'Project tidak aktif. Akses file ditangguhkan.');
  if (bucket.visibility !== 'public') {
    try {
      await tokenAuth(c, slug, false);
    } catch {
      throw new PortalError(404, 'File tidak ditemukan.');
    }
  }
  let key: string;
  try {
    key = keyFromPathname(new URL(c.req.url).pathname, `/f/${slug}/`);
  } catch {
    throw new PortalError(404, 'File tidak ditemukan.');
  }
  const found = await openObject(slug, key);
  if (!found) throw new PortalError(404, 'File tidak ditemukan.');
  return c.body(found.body, 200, fileHeaders(found.info, bucket.visibility));
});

export default router;
