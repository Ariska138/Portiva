// Token API melalui portal dan subdomain lama memakai handler yang sama.
// Auth: Bearer pgp_pj_... (token project). Token dengan scope read memakai role visitor, read_write memakai role app.
import { Hono, type Context } from 'hono';
import { describeRoute, resolver } from 'hono-openapi';
import { BEARER_SECURITY, ErrorDb, MigrateBody, MigrateResponse, QueryBody, QueryResponse, StageBody, StageResponse } from '../api-docs-schemas.js';
import { bodyLimit } from 'hono/body-limit';
import { config } from '../config.js';
import { accessRoleName, findProject, logProject, PortalError } from '../db.js';
import { withProjectRole } from '../editor.js';
import { guardQuerySql } from '../sql-guard.js';
import { recordApiAudit, verifyApiToken, type VerifiedApiToken } from '../api-tokens.js';
import { authBlocked, bearerToken, recordAuthFailure, takeRateSlot } from '../api-v1.js';
import { findProjectMigration, runProjectMigration } from '../project-migrations.js';
import { STAGE_MAX_SQL_BYTES, stageMigration } from '../staged-migrations.js';
import {
  QUERY_MAX_BODY_BYTES,
  QUERY_MAX_ROWS,
  QUERY_STATEMENT_TIMEOUT_MS,
  accessKindForScope,
  httpStatusForPgCode,
  parseQueryBody,
  projectFromHost,
  startsReadOnly,
} from '../api-query.js';
import type { AppEnv } from '../shared/types.js';

const portalHost = new URL(config.publicOrigin || 'https://cloud.finlup.id').host.toLowerCase();

function projectSlug(c: Context<AppEnv>, central: boolean): string | null {
  const host = c.req.header('host')?.toLowerCase();
  if (!central) return projectFromHost(host, config.apiBaseDomain);
  if (host !== portalHost) return null;
  const slug = c.req.param('slug');
  return slug && /^[a-z][a-z0-9_]{1,40}$/.test(slug) ? slug : null;
}

// Operasi pada jalur subdomain: server-nya host project, bukan domain portal.
const PROJECT_SERVERS = [
  {
    url: `https://{project}.${config.apiBaseDomain}`,
    description: 'Host project. Nama project memakai "-" sebagai pengganti "_" (it_learning -> it-learning).',
    variables: { project: { default: 'nama-project' } },
  },
];
const DB_ERROR = (description: string) => ({ description, content: { 'application/json': { schema: resolver(ErrorDb) } } });
const DB_ERROR_RESPONSES = {
  401: DB_ERROR('Token tidak valid atau sudah tidak berlaku.'),
  403: DB_ERROR('Token bukan untuk project ini, scope tidak mengizinkan, tabel tidak diizinkan, atau project tidak aktif.'),
  404: DB_ERROR('Host tidak dikenali sebagai project.'),
  429: DB_ERROR('Batas 120 permintaan per menit per token terlampaui, atau terlalu banyak token salah dari satu IP.'),
} as const;

function clientIp(c: Context<AppEnv>): string | null {
  const fwd = c.req.header('x-forwarded-for');
  return fwd ? fwd.split(',')[0].trim() || null : null;
}

// Menjalankan SQL sebagai role akses project (`<slug>_app` atau `<slug>_visitor`) lewat jalur yang sama dengan editor:
// admin membuka database, SET ROLE, lalu privilege role database yang menegakkan batasan. Tidak lewat PgBouncer.
async function runProjectSql(slug: string, kind: 'app' | 'visitor', sql: string, params: unknown[], arrayMode: boolean) {
  const project = await findProject(slug);
  const hasRole = kind === 'app' ? project.app_password_enc : project.visitor_password_enc;
  if (!hasRole) throw new PortalError(404, 'Role akses project ini belum tersedia.');
  return withProjectRole({ role_name: accessRoleName(slug, kind), db_name: project.db_name }, async (client) => {
    await client.query(`SET statement_timeout = ${QUERY_STATEMENT_TIMEOUT_MS}`);
    // Schema project bernama sama dengan slug (mis. it_learning). Nama slug sudah divalidasi, jadi aman dikutip.
    // Kalau schema itu tidak ada, search_path jatuh ke public.
    await client.query(`SET search_path TO "${slug}", public`);
    const result = arrayMode
      ? await client.query({ text: sql, values: params, rowMode: 'array' })
      : await client.query(sql, params);
    return { rows: result.rows as unknown[], rowCount: result.rowCount };
  });
}

function projectRoutes(central: boolean) {
  const router = new Hono<AppEnv>();
  const location = central
    ? { parameters: [{ in: 'path', name: 'slug', required: true, schema: { type: 'string' } } as const] }
    : { servers: PROJECT_SERVERS };

  router.use(
    '/query',
    bodyLimit({
      maxSize: QUERY_MAX_BODY_BYTES,
      onError: (c) => c.json({ ok: false, error: 'Body terlalu besar.' }, 413),
    }),
  );

  router.post(
    '/query',
    describeRoute({
      summary: 'Jalankan satu query SQL',
      description:
        'Satu statement SQL dengan parameter posisional ($1, $2, ...). Token scope read hanya boleh SELECT/WITH dan memakai role baca; ' +
        'scope read_write memakai role aplikasi. Jika token punya daftar tabel, query yang menyentuh tabel lain ditolak (403). ' +
        'UPDATE dan DELETE wajib memakai WHERE yang merujuk kolom (termasuk di CTE). Batas 1000 baris per hasil dan timeout 5 detik.',
      tags: ['Query SQL'],
      security: BEARER_SECURITY,
      ...location,
      requestBody: { required: true, content: { 'application/json': { schema: resolver(QueryBody) } } },
      responses: {
        200: { description: 'Hasil query.', content: { 'application/json': { schema: resolver(QueryResponse) } } },
        400: DB_ERROR('SQL tidak valid atau ditolak database (kelas 22, 23, 42).'),
        408: DB_ERROR('Timeout query.'),
        409: DB_ERROR('Pelanggaran unique.'),
        413: DB_ERROR('Body melebihi 64 KB.'),
        422: DB_ERROR('Hasil melebihi 1000 baris.'),
        ...DB_ERROR_RESPONSES,
      },
    }),
    async (c) => {
      const slug = projectSlug(c, central);
      if (!slug) return c.json({ ok: false, error: 'Host tidak dikenali sebagai project.' }, 404);

      const ip = clientIp(c);
      if (authBlocked(ip)) return c.json({ ok: false, error: 'Terlalu banyak percobaan token yang gagal. Coba lagi beberapa menit lagi.' }, 429);
      const raw = bearerToken(c.req.header('authorization'));
      const verified: VerifiedApiToken | null = raw ? await verifyApiToken(raw) : null;
      if (!verified) {
        recordAuthFailure(ip);
        return c.json({ ok: false, error: 'Token tidak valid atau sudah tidak berlaku.' }, 401);
      }
      if (verified.slug !== slug) return c.json({ ok: false, error: 'Token ini bukan untuk project tersebut.' }, 403);

      // Token migrate hanya untuk POST /migrate. Di /query ia tidak boleh diperlakukan sebagai read-only.
      if (verified.scope === 'migrate') {
        return c.json({ ok: false, error: 'Token migrate hanya bisa dipakai di /migrate.' }, 403);
      }

      let status = 200;
      let rowCount: number | null = null;
      let kindForAudit: 'app' | 'visitor' = accessKindForScope(verified.scope);
      try {
        if (verified.projectStatus !== 'active') {
          throw new PortalError(403, 'Project tidak aktif. Akses lewat token ditangguhkan.');
        }
        if (!takeRateSlot(verified.tokenId)) {
          throw new PortalError(429, 'Terlalu banyak permintaan. Coba lagi sebentar.');
        }
        const body = await c.req.json().catch(() => null);
        const { sql, params } = parseQueryBody(body);
        if (kindForAudit === 'visitor' && !startsReadOnly(sql)) {
          throw new PortalError(403, 'Token dengan scope read hanya boleh membaca (SELECT).');
        }
        // Daftar tabel token dan aturan WHERE untuk UPDATE/DELETE (lihat src/sql-guard.ts).
        await guardQuerySql(sql, { allowedTables: verified.tables, schema: slug, readOnly: kindForAudit === 'visitor' });
        const result = await runProjectSql(slug, kindForAudit, sql, params, body?.rowMode === 'array');
        if (result.rows.length > QUERY_MAX_ROWS) {
          throw new PortalError(422, `Hasil melebihi ${QUERY_MAX_ROWS} baris. Persempit query.`);
        }
        rowCount = result.rowCount;
        return c.json({ ok: true, rows: result.rows, rowCount: result.rowCount });
      } catch (err) {
        if (err instanceof PortalError) {
          status = err.status;
          return c.json({ ok: false, error: err.message }, err.status as 400);
        }
        const e = err as { code?: string; message?: string };
        status = httpStatusForPgCode(e.code);
        if (status === 500) console.error(`[pg-api] ${slug}/${kindForAudit} query gagal:`, e.message ?? err);
        const message = status === 500 ? 'Kesalahan server.' : (e.message ?? 'Query ditolak database.');
        return c.json({ ok: false, error: message, code: e.code }, status as 400);
      } finally {
        await recordApiAudit({
          tokenId: verified.tokenId,
          slug,
          action: `query_${kindForAudit}`,
          tableName: null,
          rowCount,
          ip: clientIp(c),
          status,
        }).catch(() => {});
      }
    },
  );

  // Menjalankan migrasi yang terdaftar di server (src/project-migrations.ts). Body: { "version": "001_schema_v1" }.
  // Hanya token scope migrate. Klien tidak mengirim SQL.
  router.use(
    '/migrate',
    bodyLimit({
      maxSize: 1024,
      onError: (c) => c.json({ ok: false, error: 'Body terlalu besar.' }, 413),
    }),
  );

  router.post(
    '/migrate',
    describeRoute({
      summary: 'Jalankan migrasi terdaftar',
      description:
        'Menjalankan migrasi yang sudah terdaftar di server, berdasarkan versi. Klien tidak mengirim SQL. Hanya token scope migrate.',
      tags: ['Migrasi'],
      security: BEARER_SECURITY,
      ...location,
      requestBody: { required: true, content: { 'application/json': { schema: resolver(MigrateBody) } } },
      responses: {
        ...DB_ERROR_RESPONSES,
        200: { description: 'Migrasi diterapkan atau sudah pernah dijalankan (skipped).', content: { 'application/json': { schema: resolver(MigrateResponse) } } },
        404: DB_ERROR('Versi migrasi tidak terdaftar untuk project ini.'),
        413: DB_ERROR('Body melebihi 1 KB.'),
      },
    }),
    async (c) => {
      const slug = projectSlug(c, central);
      if (!slug) return c.json({ ok: false, error: 'Host tidak dikenali sebagai project.' }, 404);

      const ip = clientIp(c);
      if (authBlocked(ip)) return c.json({ ok: false, error: 'Terlalu banyak percobaan token yang gagal. Coba lagi beberapa menit lagi.' }, 429);
      const raw = bearerToken(c.req.header('authorization'));
      const verified: VerifiedApiToken | null = raw ? await verifyApiToken(raw) : null;
      if (!verified) {
        recordAuthFailure(ip);
        return c.json({ ok: false, error: 'Token tidak valid atau sudah tidak berlaku.' }, 401);
      }
      if (verified.slug !== slug) return c.json({ ok: false, error: 'Token ini bukan untuk project tersebut.' }, 403);

      let status = 200;
      let version: string | null = null;
      try {
        if (verified.scope !== 'migrate') throw new PortalError(403, 'Endpoint ini hanya untuk token dengan scope migrate.');
        if (verified.projectStatus !== 'active') throw new PortalError(403, 'Project tidak aktif.');
        if (!takeRateSlot(verified.tokenId)) throw new PortalError(429, 'Terlalu banyak permintaan. Coba lagi sebentar.');

        const body = (await c.req.json().catch(() => null)) as { version?: unknown } | null;
        const migration = findProjectMigration(slug, body?.version);
        if (!migration) throw new PortalError(404, 'Migrasi tidak terdaftar untuk project ini.');
        version = migration.version;

        const project = await findProject(slug);
        let outcome;
        try {
          outcome = await runProjectMigration(project, migration);
        } catch (err) {
          // Kegagalan migrasi dicatat di log project agar terlihat di portal, lalu error tetap diteruskan.
          const reason = err instanceof PortalError ? err.message : 'kesalahan database';
          await logProject(slug, 'migration.failed', `${version}: ${reason}`, { level: 'error', actor: `token:${verified.tokenId}` }).catch(() => {});
          throw err;
        }
        await logProject(slug, outcome.status === 'applied' ? 'migration.apply' : 'migration.skip', `${version} (manifest) ${outcome.status}`, {
          actor: `token:${verified.tokenId}`,
        }).catch(() => {});
        return c.json({ ok: true, ...outcome });
      } catch (err) {
        if (err instanceof PortalError) {
          status = err.status;
          return c.json({ ok: false, error: err.message }, err.status as 400);
        }
        const e = err as { code?: string; message?: string };
        status = httpStatusForPgCode(e.code);
        if (status === 500) console.error(`[pg-api] ${slug}/migrate gagal:`, e.message ?? err);
        const message = status === 500 ? 'Kesalahan server.' : (e.message ?? 'Migrasi ditolak database.');
        return c.json({ ok: false, error: message, code: e.code }, status as 400);
      } finally {
        await recordApiAudit({
          tokenId: verified.tokenId,
          slug,
          action: 'migrate',
          tableName: version,
          rowCount: null,
          ip: clientIp(c),
          status,
        }).catch(() => {});
      }
    },
  );

  // Men-stage dan langsung menerapkan SQL migrasi (sampai 5 MB), dengan backup pengaman dulu. Token scope migrate.
  // Opsional: `down` berisi SQL pembalik untuk rollback dari portal oleh developer.
  // Batas body 12 MB dicek sebelum autentikasi. Batas sebenarnya (5 MB SQL) dicek setelah JSON dibaca.
  router.use(
    '/migrate/stage',
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: (c) => c.json({ ok: false, error: 'Body terlalu besar.' }, 413),
    }),
  );

  router.post(
    '/migrate/stage',
    describeRoute({
      summary: 'Stage dan terapkan SQL migrasi',
      description:
        'Memvalidasi SQL (AST, allowlist statement), dry-run, backup pengaman, lalu menerapkan dalam satu transaksi. ' +
        'Ditolak (422) bila validasi atau dry-run gagal, tanpa perubahan. Hanya token scope migrate. ' +
        'Lihat docs/api-token.md untuk daftar statement yang diizinkan.',
      tags: ['Migrasi'],
      security: BEARER_SECURITY,
      ...location,
      requestBody: { required: true, content: { 'application/json': { schema: resolver(StageBody) } } },
      responses: {
        201: { description: 'Migrasi diterapkan.', content: { 'application/json': { schema: resolver(StageResponse) } } },
        413: DB_ERROR('SQL melebihi 5 MB.'),
        422: { description: 'Validasi atau dry-run gagal. Tidak ada perubahan.', content: { 'application/json': { schema: resolver(StageResponse) } } },
        ...DB_ERROR_RESPONSES,
      },
    }),
    async (c) => {
      const slug = projectSlug(c, central);
      if (!slug) return c.json({ ok: false, error: 'Host tidak dikenali sebagai project.' }, 404);

      const ip = clientIp(c);
      if (authBlocked(ip)) return c.json({ ok: false, error: 'Terlalu banyak percobaan token yang gagal. Coba lagi beberapa menit lagi.' }, 429);
      const raw = bearerToken(c.req.header('authorization'));
      const verified: VerifiedApiToken | null = raw ? await verifyApiToken(raw) : null;
      if (!verified) {
        recordAuthFailure(ip);
        return c.json({ ok: false, error: 'Token tidak valid atau sudah tidak berlaku.' }, 401);
      }
      if (verified.slug !== slug) return c.json({ ok: false, error: 'Token ini bukan untuk project tersebut.' }, 403);

      let status = 201;
      let name: string | null = null;
      try {
        if (verified.scope !== 'migrate') throw new PortalError(403, 'Endpoint ini hanya untuk token dengan scope migrate.');
        if (verified.projectStatus !== 'active') throw new PortalError(403, 'Project tidak aktif.');
        if (!takeRateSlot(verified.tokenId)) throw new PortalError(429, 'Terlalu banyak permintaan. Coba lagi sebentar.');

        const body = (await c.req.json().catch(() => null)) as { name?: unknown; sql?: unknown; down?: unknown } | null;
        if (typeof body?.sql === 'string' && Buffer.byteLength(body.sql, 'utf8') > STAGE_MAX_SQL_BYTES) {
          throw new PortalError(413, 'SQL melebihi 5 MB.');
        }
        if (typeof body?.down === 'string' && Buffer.byteLength(body.down, 'utf8') > STAGE_MAX_SQL_BYTES) {
          throw new PortalError(413, 'SQL rollback melebihi 5 MB.');
        }
        name = typeof body?.name === 'string' ? body.name : null;
        const result = await stageMigration(slug, {
          name: body?.name,
          sql: body?.sql,
          down: body?.down,
          actor: `token:${verified.tokenId}`,
        });
        if (result.status === 'rejected') {
          status = 422;
          return c.json({ ok: false, ...result }, 422);
        }
        return c.json({ ok: true, ...result }, 201);
      } catch (err) {
        if (err instanceof PortalError) {
          status = err.status;
          return c.json({ ok: false, error: err.message }, err.status as 400);
        }
        status = 500;
        console.error(`[pg-api] ${slug}/migrate/stage gagal:`, (err as Error).message ?? err);
        return c.json({ ok: false, error: 'Kesalahan server.' }, 500);
      } finally {
        await recordApiAudit({
          tokenId: verified.tokenId,
          slug,
          action: 'migrate_stage',
          tableName: name,
          rowCount: null,
          ip: clientIp(c),
          status,
        }).catch(() => {});
      }
    },
  );

  return router;
}

const router = new Hono<AppEnv>();
router.route('/v1/projects/:slug', projectRoutes(true));
router.route('/', projectRoutes(false));
export default router;
