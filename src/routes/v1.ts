// Jalur token API per project untuk aplikasi eksternal (mis. Next.js di Vercel). Scope read saja untuk sekarang.
// Auth: Authorization: Bearer pgp_pj_... (bukan sesi Clerk). Lihat src/api-tokens.ts dan src/api-v1.ts.
import { Hono, type Context } from 'hono';
import { describeRoute, resolver } from 'hono-openapi';
import { BEARER_SECURITY, ErrorV1, RowsResponse, TableListResponse } from '../api-docs-schemas.js';
import { V1_DEFAULT_LIMIT, V1_MAX_LIMIT, V1_MAX_OFFSET, V1_MAX_FILTERS } from '../api-v1.js';
import { PortalError } from '../db.js';
import { recordApiAudit, verifyApiToken, type VerifiedApiToken } from '../api-tokens.js';
import { authBlocked, bearerToken, parseReadQuery, recordAuthFailure, tableAllowed, takeRateSlot } from '../api-v1.js';
import { listTables, readRowsForApi } from '../editor.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

// Tahap awal: token harus valid dan cocok dengan slug di URL. Gagal di sini tidak dicatat (token belum tentu milik project).
async function verifyRequest(c: Context<AppEnv>, slug: string): Promise<VerifiedApiToken> {
  const ip = clientIp(c);
  if (authBlocked(ip)) throw new PortalError(429, 'Terlalu banyak percobaan token yang gagal. Coba lagi beberapa menit lagi.');
  const raw = bearerToken(c.req.header('authorization'));
  const verified = raw ? await verifyApiToken(raw) : null;
  if (!verified) {
    recordAuthFailure(ip);
    throw new PortalError(401, 'Token tidak valid atau sudah tidak berlaku.');
  }
  if (verified.slug !== slug) throw new PortalError(404, 'Project tidak ditemukan.');
  // Token migrate tidak boleh membaca data. Ia hanya untuk POST /migrate.
  if (verified.scope === 'migrate') throw new PortalError(403, 'Token migrate tidak bisa membaca data.');
  return verified;
}

function clientIp(c: Context<AppEnv>): string | null {
  const fwd = c.req.header('x-forwarded-for');
  return fwd ? fwd.split(',')[0].trim() || null : null;
}

// Pemeriksaan setelah token valid: status project, laju, lalu aksi. Semua hasilnya dicatat di audit.
async function run<T>(
  c: Context<AppEnv>,
  token: VerifiedApiToken,
  action: string,
  table: string | null,
  fn: () => Promise<{ result: T; rowCount: number | null }>,
): Promise<T> {
  let status = 200;
  let rowCount: number | null = null;
  try {
    if (token.projectStatus !== 'active') {
      throw new PortalError(403, 'Project tidak aktif. Akses lewat token ditangguhkan sampai project aktif kembali.');
    }
    if (!takeRateSlot(token.tokenId)) {
      throw new PortalError(429, 'Terlalu banyak permintaan. Coba lagi sebentar.');
    }
    const out = await fn();
    rowCount = out.rowCount;
    return out.result;
  } catch (err) {
    status = err instanceof PortalError ? err.status : 500;
    throw err;
  } finally {
    await recordApiAudit({
      tokenId: token.tokenId,
      slug: token.slug,
      action,
      tableName: table,
      rowCount,
      ip: clientIp(c),
      status,
    }).catch(() => {});
  }
}

const SLUG_PARAM = { in: 'path', name: 'slug', required: true, schema: { type: 'string' }, description: 'Nama project, mis. it_learning.' } as const;
const TABLE_PARAM = { in: 'path', name: 'table', required: true, schema: { type: 'string' }, description: 'Nama tabel di schema public.' } as const;

const ERROR_RESPONSES = {
  401: { description: 'Token tidak valid atau sudah tidak berlaku.', content: { 'application/json': { schema: resolver(ErrorV1) } } },
  403: { description: 'Project tidak aktif, atau tabel tidak diizinkan untuk token ini.', content: { 'application/json': { schema: resolver(ErrorV1) } } },
  404: { description: 'Project tidak ditemukan, atau token bukan untuk project ini.', content: { 'application/json': { schema: resolver(ErrorV1) } } },
  429: { description: 'Batas 120 permintaan per menit per token terlampaui.', content: { 'application/json': { schema: resolver(ErrorV1) } } },
} as const;

router.get(
  '/v1/projects/:slug/tables',
  describeRoute({
    summary: 'Daftar tabel',
    description: 'Tabel di schema public yang boleh dilihat token ini. Tabel tanpa primary key hanya bisa dibaca.',
    tags: ['Data (scope read)'],
    security: BEARER_SECURITY,
    parameters: [SLUG_PARAM],
    responses: {
      200: { description: 'Daftar tabel.', content: { 'application/json': { schema: resolver(TableListResponse) } } },
      ...ERROR_RESPONSES,
    },
  }),
  async (c) => {
    const slug = c.req.param('slug');
    const token = await verifyRequest(c, slug);
    const items = await run(c, token, 'list_tables', null, async () => {
      const all = await listTables(slug);
      const visible = all.filter((t) => tableAllowed(token.tables, t.name));
      const items = visible.map((t) => ({ name: t.name, editable: t.editable, estimatedRows: t.estimatedRows }));
      return { result: { items }, rowCount: items.length };
    });
    return c.json(items);
  },
);

router.get(
  '/v1/projects/:slug/tables/:table/rows',
  describeRoute({
    summary: 'Baca baris',
    description:
      `Baris dengan paginasi. Filter kesetaraan lewat query \`kolom=nilai\` (maks ${V1_MAX_FILTERS} filter, nama kolom dicek ke katalog). ` +
      'Respons punya `hasMore` untuk halaman berikutnya.',
    tags: ['Data (scope read)'],
    security: BEARER_SECURITY,
    parameters: [
      SLUG_PARAM,
      TABLE_PARAM,
      { in: 'query', name: 'limit', required: false, schema: { type: 'integer', minimum: 1, maximum: V1_MAX_LIMIT, default: V1_DEFAULT_LIMIT } },
      { in: 'query', name: 'offset', required: false, schema: { type: 'integer', minimum: 0, maximum: V1_MAX_OFFSET, default: 0 } },
    ],
    responses: {
      200: { description: 'Halaman baris.', content: { 'application/json': { schema: resolver(RowsResponse) } } },
      400: { description: 'Parameter tidak valid (limit, offset, atau filter).', content: { 'application/json': { schema: resolver(ErrorV1) } } },
      ...ERROR_RESPONSES,
    },
  }),
  async (c) => {
    const slug = c.req.param('slug');
    const table = c.req.param('table');
    const token = await verifyRequest(c, slug);
    const body = await run(c, token, 'read_rows', table, async () => {
      if (!tableAllowed(token.tables, table)) {
        throw new PortalError(403, 'Tabel ini tidak diizinkan untuk token ini.');
      }
      const out = await readRowsForApi(slug, table, parseReadQuery(c.req.query()));
      return { result: out, rowCount: out.rows.length };
    });
    return c.json(body);
  },
);

export default router;
