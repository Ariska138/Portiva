// MCP (Model Context Protocol) untuk agent AI. Satu token per akun, terikat ke
// project milik akun tersebut. Token asli hanya tampil sekali; yang disimpan hash.
//
// Semua query berjalan sebagai role project lewat withProjectRole (editor.js),
// bukan sebagai admin. Tool read selalu tersedia; tool write butuh scope "write".
import crypto from 'node:crypto';
import * as z from 'zod';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { PortalError, findProject, listDatabases, meta, validateName } from './db.js';
import { assertWritable, describeTable, listRows, withProjectRole } from './editor.js';
import { runSql } from './sql.js';
import { currentPeriod } from './traffic.js';

export const MCP_TOKEN_PREFIX = 'mcp_';
export const MCP_MAX_TOKENS = 10;
const MCP_SCOPES = ['read', 'write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];
const MCP_TOKEN_TTL_DAYS = 365;
const MAX_RESULT_BYTES = 256 * 1024;
const RATE_LIMIT_CALLS = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;

export type McpRole = 'developer' | 'user';

export interface McpPrincipal {
  username: string;
  tokenId: number;
  scopes: string[];
  role: McpRole;
  ip: string | null;
  authKind?: 'pat' | 'oauth';
}

export interface McpTokenRow {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
}

export interface McpTokenCreated extends McpTokenRow {
  token: string;
}

// ---------------------------------------------------------------- skema & token

export async function ensureMcpSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_mcp_tokens (
      id           bigserial PRIMARY KEY,
      username     text NOT NULL,
      name         text NOT NULL,
      token_hash   text NOT NULL UNIQUE,
      prefix       text NOT NULL,
      scopes       text[] NOT NULL DEFAULT ARRAY['read','write']::text[],
      created_at   timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      expires_at   timestamptz,
      revoked_at   timestamptz
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_mcp_tokens_username_idx ON portal_mcp_tokens (username, id DESC)');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_mcp_audit (
      id           bigserial PRIMARY KEY,
      username     text,
      token_id     bigint,
      project_slug text,
      tool         text NOT NULL,
      sql_preview  text,
      row_count    integer,
      duration_ms  integer,
      ok           boolean NOT NULL,
      error        text,
      ip           text,
      bytes        integer,
      created_at   timestamptz NOT NULL DEFAULT now()
    )
  `);
  await meta.query('CREATE INDEX IF NOT EXISTS portal_mcp_audit_created_idx ON portal_mcp_audit (created_at DESC)');
  // Traffic dari MCP dihitung terpisah dari PgBouncer (koneksi portal langsung ke PostgreSQL).
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_traffic_mcp (
      slug   text NOT NULL,
      period text NOT NULL,
      bytes  bigint NOT NULL DEFAULT 0,
      PRIMARY KEY (slug, period)
    )
  `);
}

export function hashMcpToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateMcpToken(): string {
  return MCP_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
}

// Default aman: baca saja. Akses tulis hanya jika diminta eksplisit.
export function normalizeMcpScopes(input: unknown): McpScope[] {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,]+/) : [];
  const wanted = new Set(
    raw
      .map((s) => String(s).trim().toLowerCase())
      .filter((s): s is McpScope => (MCP_SCOPES as readonly string[]).includes(s)),
  );
  wanted.add('read');
  return MCP_SCOPES.filter((s) => wanted.has(s));
}

function mapToken(r: any): McpTokenRow {
  return {
    id: Number(r.id),
    name: r.name,
    prefix: r.prefix,
    scopes: Array.isArray(r.scopes) ? r.scopes : ['read'],
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
    expiresAt: r.expires_at,
  };
}

export async function createMcpToken(username: string, name: unknown, scopes: unknown = []): Promise<McpTokenCreated> {
  const label = String(name ?? '').trim().slice(0, 80) || 'Agent AI';
  const granted = normalizeMcpScopes(scopes);
  const { rows: countRows } = await meta.query(
    'SELECT count(*)::int AS n FROM portal_mcp_tokens WHERE username = $1 AND revoked_at IS NULL',
    [username],
  );
  if (countRows[0].n >= MCP_MAX_TOKENS) {
    throw new PortalError(400, `Maksimal ${MCP_MAX_TOKENS} token MCP aktif per akun. Cabut token lama dulu.`);
  }
  const token = generateMcpToken();
  const { rows } = await meta.query(
    `INSERT INTO portal_mcp_tokens (username, name, token_hash, prefix, scopes, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + ($6::int * interval '1 day'))
     RETURNING id, name, prefix, scopes, created_at, last_used_at, expires_at`,
    [username, label, hashMcpToken(token), token.slice(0, 12), granted, MCP_TOKEN_TTL_DAYS],
  );
  return { ...mapToken(rows[0]), token };
}

export async function listMcpTokens(username: string): Promise<McpTokenRow[]> {
  const { rows } = await meta.query(
    `SELECT id, name, prefix, scopes, created_at, last_used_at, expires_at
     FROM portal_mcp_tokens
     WHERE username = $1 AND revoked_at IS NULL
     ORDER BY id DESC`,
    [username],
  );
  return rows.map(mapToken);
}

export async function revokeMcpToken(username: string, id: unknown): Promise<{ id: number }> {
  const tokenId = Number(id);
  if (!Number.isInteger(tokenId) || tokenId <= 0) throw new PortalError(400, 'Token tidak valid.');
  const { rows } = await meta.query(
    'UPDATE portal_mcp_tokens SET revoked_at = now() WHERE id = $1 AND username = $2 AND revoked_at IS NULL RETURNING id',
    [tokenId, username],
  );
  if (rows.length === 0) throw new PortalError(404, 'Token MCP tidak ditemukan.');
  return { id: Number(rows[0].id) };
}

// Cari token aktif dan akun yang masih boleh memakai portal.
export interface McpResolved extends McpPrincipal {
  id: number;
}

export async function resolveMcpToken(token: string): Promise<McpResolved | null> {
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const { rows } = await meta.query(
    `SELECT t.id, t.username, t.scopes, u.role, u.status
     FROM portal_mcp_tokens t
     LEFT JOIN portal_users u ON u.username = t.username
     WHERE t.token_hash = $1 AND t.revoked_at IS NULL
       AND (t.expires_at IS NULL OR t.expires_at > now())
     LIMIT 1`,
    [hashMcpToken(token)],
  );
  const row = rows[0];
  if (!row || row.status !== 'accepted' || !row.role) return null;
  await meta.query('UPDATE portal_mcp_tokens SET last_used_at = now() WHERE id = $1', [row.id]).catch(() => {});
  return {
    id: Number(row.id),
    username: row.username,
    tokenId: Number(row.id),
    scopes: Array.isArray(row.scopes) ? row.scopes : ['read'],
    role: row.role === 'developer' ? 'developer' : 'user',
    ip: null,
  };
}

// ---------------------------------------------------------------- guard SQL

const FORBIDDEN_READ = /\b(insert|update|delete|merge|create|alter|drop|truncate|grant|revoke|copy|call|do|listen|notify|unlisten|vacuum|analyze|reindex|cluster|comment|lock|begin|commit|rollback|savepoint)\b/i;
const FORBIDDEN_WRITE = /\b(create|alter|drop|truncate|grant|revoke|copy|call|do|listen|notify|unlisten|vacuum|analyze|reindex|cluster|comment|lock|begin|commit|rollback|savepoint|security\s+label|load)\b/i;
const FORBIDDEN_FUNCTIONS = /\b(pg_read_file|pg_write_file|pg_read_binary_file|pg_ls_dir|pg_execute_server_program|pg_terminate_backend|pg_cancel_backend|pg_signal_backend|lo_import|lo_export|dblink|dblink_exec)\b/i;

// Buang isi string, identifier ber-quote, dan komentar supaya pemeriksaan kata kunci
// tidak salah menangkap teks di dalam data. SQL asli tetap dipakai untuk eksekusi.
function stripSqlNoise(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < sql.length) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '$') {
      const tag = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        out += ' ';
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function assertSingleStatement(sql: string): string {
  const trimmed = String(sql ?? '').trim();
  if (!trimmed) throw new PortalError(400, 'SQL kosong.');
  if (trimmed.length > 20_000) throw new PortalError(400, 'SQL terlalu panjang (maks 20.000 karakter).');
  const withoutTrailing = trimmed.replace(/;\s*$/, '');
  if (stripSqlNoise(withoutTrailing).includes(';')) {
    throw new PortalError(400, 'MCP hanya menerima satu statement per panggilan.');
  }
  return withoutTrailing.trim();
}

export function assertMcpReadSql(sql: string): string {
  const text = assertSingleStatement(sql);
  const plain = stripSqlNoise(text);
  if (!/^\s*(select|with|show|explain)\b/i.test(plain)) {
    throw new PortalError(400, 'Tool ini hanya menerima SELECT, WITH, SHOW, atau EXPLAIN.');
  }
  if (/\binto\b/i.test(plain)) throw new PortalError(400, 'SELECT ... INTO tidak diizinkan.');
  if (FORBIDDEN_READ.test(plain)) throw new PortalError(400, 'Pernyataan yang mengubah data atau struktur tidak diizinkan di tool read.');
  if (FORBIDDEN_FUNCTIONS.test(plain)) throw new PortalError(400, 'Fungsi tersebut tidak diizinkan.');
  return text;
}

export function assertMcpWriteSql(sql: string): string {
  const text = assertSingleStatement(sql);
  const plain = stripSqlNoise(text);
  if (!/^\s*(insert|update|delete)\b/i.test(plain)) {
    throw new PortalError(400, 'Tool write hanya menerima INSERT, UPDATE, atau DELETE.');
  }
  if (FORBIDDEN_WRITE.test(plain)) throw new PortalError(400, 'DDL dan perintah administratif tidak diizinkan lewat MCP.');
  if (FORBIDDEN_FUNCTIONS.test(plain)) throw new PortalError(400, 'Fungsi tersebut tidak diizinkan.');
  if (/^\s*(update|delete)\b/i.test(plain) && !/\bwhere\b/i.test(plain)) {
    throw new PortalError(400, 'UPDATE/DELETE wajib memakai WHERE supaya tidak mengubah seluruh tabel.');
  }
  return text;
}

// ---------------------------------------------------------------- audit & traffic

export interface McpAuditInput {
  principal: McpPrincipal;
  tool: string;
  projectSlug?: string | null;
  sql?: string | null;
  rowCount?: number | null;
  durationMs: number;
  ok: boolean;
  error?: string | null;
  bytes?: number | null;
}

export async function recordMcpAudit(input: McpAuditInput): Promise<void> {
  try {
    await meta.query(
      `INSERT INTO portal_mcp_audit
         (username, token_id, project_slug, tool, sql_preview, row_count, duration_ms, ok, error, ip, bytes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        input.principal.username,
        input.principal.tokenId,
        input.projectSlug ?? null,
        input.tool,
        input.sql ? input.sql.slice(0, 200) : null,
        input.rowCount ?? null,
        Math.max(0, Math.round(input.durationMs)),
        input.ok,
        input.error ? String(input.error).slice(0, 300) : null,
        input.principal.ip,
        input.bytes ?? null,
      ],
    );
  } catch (err) {
    console.error('[mcp] gagal mencatat audit:', (err as Error).message);
  }
}

export async function recordMcpTraffic(slug: string, bytes: number): Promise<void> {
  if (!slug || !Number.isFinite(bytes) || bytes <= 0) return;
  await meta.query(
    `INSERT INTO portal_traffic_mcp (slug, period, bytes) VALUES ($1, $2, $3)
     ON CONFLICT (slug, period) DO UPDATE SET bytes = portal_traffic_mcp.bytes + EXCLUDED.bytes`,
    [slug, currentPeriod(), Math.round(bytes)],
  );
}

// ---------------------------------------------------------------- helper tool

const buckets = new Map<string, { count: number; reset: number }>();

function allowCall(key: string): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset <= now) {
    buckets.set(key, { count: 1, reset: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (bucket.count >= RATE_LIMIT_CALLS) return false;
  bucket.count += 1;
  return true;
}

function ok(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data ?? null) }] };
}

function fail(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function messageOf(err: unknown): string {
  if (err instanceof PortalError) return err.message;
  const code = (err as any)?.code;
  if (typeof code === 'string' && code.startsWith('42')) return `SQL ditolak: ${(err as Error).message}`;
  if (typeof code === 'string' && code.startsWith('23')) return `Ditolak database: ${(err as Error).message}`;
  return (err as Error)?.message || 'Terjadi kesalahan.';
}

interface ToolRun {
  principal: McpPrincipal;
  tool: string;
  projectSlug?: string | null;
  sql?: string | null;
  run: () => Promise<unknown>;
}

async function runTool({ principal, tool, projectSlug = null, sql = null, run }: ToolRun): Promise<CallToolResult> {
  const started = Date.now();
  if (!allowCall(`${principal.authKind ?? 'pat'}:${principal.tokenId}`)) {
    const message = `Terlalu banyak permintaan. Coba lagi dalam ${Math.ceil(RATE_LIMIT_WINDOW_MS / 1000)} detik.`;
    await recordMcpAudit({ principal, tool, projectSlug, sql, durationMs: Date.now() - started, ok: false, error: message });
    return fail(message);
  }
  try {
    const data = await run();
    const text = JSON.stringify(data ?? null);
    const bytes = Buffer.byteLength(text) + (sql ? Buffer.byteLength(sql) : 0);
    if (projectSlug) await recordMcpTraffic(projectSlug, bytes).catch(() => {});
    const rowCount = Array.isArray((data as any)?.rows) ? (data as any).rows.length : null;
    await recordMcpAudit({ principal, tool, projectSlug, sql, rowCount, durationMs: Date.now() - started, ok: true, bytes });
    return ok(data);
  } catch (err) {
    const message = messageOf(err);
    await recordMcpAudit({ principal, tool, projectSlug, sql, durationMs: Date.now() - started, ok: false, error: message });
    return fail(message);
  }
}

async function authorizedProject(principal: McpPrincipal, slug: unknown) {
  const project = await findProject(validateName(slug));
  if (principal.role !== 'developer' && project.owner_username !== principal.username) {
    throw new PortalError(404, `Database "${project.slug}" tidak ditemukan.`);
  }
  return project;
}

const likeEscape = (s: string): string => s.replace(/[\\%_]/g, (m) => '\\' + m);

function capResult<T extends { rows?: unknown[]; truncated?: boolean }>(result: T): T {
  const size = (data: T) => Buffer.byteLength(JSON.stringify(data ?? null));
  if (size(result) <= MAX_RESULT_BYTES) return result;
  let rows = Array.isArray(result.rows) ? result.rows : [];
  let out = { ...result, rows, truncated: true } as T;
  while (rows.length > 0 && size(out) > MAX_RESULT_BYTES) {
    rows = rows.slice(0, Math.floor(rows.length / 2));
    out = { ...result, rows, truncated: true } as T;
  }
  return out;
}

// ---------------------------------------------------------------- server

export function buildMcpServer(principal: McpPrincipal): McpServer {
  const server = new McpServer({ name: 'finlupdb', version: '1.0.0' });
  const canWrite = principal.scopes.includes('write');
  // SQL bebas (run_read_query, run_write_query) hanya untuk developer. Lihat security-review: pengguna bisa keluar dari role project.
  const sqlAllowed = principal.role === 'developer';

  server.registerTool(
    'list_projects',
    {
      title: 'List database projects',
      description:
        'Daftar project database PostgreSQL milik akun ini. Tampilkan slug, status kuota, dan ukuran. Panggil ini dulu sebelum memilih project.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () =>
      runTool({
        principal,
        tool: 'list_projects',
        run: async () => {
          const projects = await listDatabases({ owner: principal.role === 'developer' ? null : principal.username });
          return projects.map((p) => ({
            slug: p.slug,
            database: p.database,
            managed: p.managed,
            status: p.status,
            sizeBytes: p.sizeBytes,
            note: p.note,
          }));
        },
      }),
  );

  server.registerTool(
    'search_schema',
    {
      title: 'Search tables and columns',
      description:
        'Cari tabel atau kolom di schema public sebuah project. Gunakan sebelum menulis query agar nama tabel/kolom tidak salah.',
      inputSchema: z.object({
        project: z.string().min(1).describe('Slug project dari list_projects.'),
        query: z.string().min(1).max(100).describe('Kata kunci nama tabel atau kolom.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ project: slug, query }) =>
      runTool({
        principal,
        tool: 'search_schema',
        projectSlug: slug,
        run: async () => {
          const project = await authorizedProject(principal, slug);
          const term = `%${likeEscape(query)}%`;
          const matches = await withProjectRole(project, async (client) => {
            const { rows } = await client.query(
              `SELECT c.relname AS table_name, a.attname AS column_name,
                      format_type(a.atttypid, a.atttypmod) AS data_type
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
               JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
               WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm')
                 AND (c.relname ILIKE $1 OR a.attname ILIKE $1)
               ORDER BY c.relname, a.attnum
               LIMIT 100`,
              [term],
            );
            return rows;
          });
          return { project: project.slug, matches };
        },
      }),
  );

  server.registerTool(
    'describe_table',
    {
      title: 'Describe a table',
      description: 'Tampilkan kolom, tipe, primary key, dan index sebuah tabel di schema public.',
      inputSchema: z.object({
        project: z.string().min(1).describe('Slug project dari list_projects.'),
        table: z.string().min(1).max(63).describe('Nama tabel di schema public.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ project: slug, table }) =>
      runTool({
        principal,
        tool: 'describe_table',
        projectSlug: slug,
        run: async () => {
          const project = await authorizedProject(principal, slug);
          const info = await describeTable(project.slug, table);
          return { project: project.slug, ...info };
        },
      }),
  );

  server.registerTool(
    'sample_rows',
    {
      title: 'Sample table rows',
      description: 'Ambil beberapa baris contoh dari sebuah tabel (maks 20). Berguna untuk memahami isi data.',
      inputSchema: z.object({
        project: z.string().min(1).describe('Slug project dari list_projects.'),
        table: z.string().min(1).max(63).describe('Nama tabel di schema public.'),
        limit: z.number().int().min(1).max(20).optional().describe('Jumlah baris (default 10).'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ project: slug, table, limit }) =>
      runTool({
        principal,
        tool: 'sample_rows',
        projectSlug: slug,
        run: async () => {
          const project = await authorizedProject(principal, slug);
          const page = await listRows(project.slug, table, { limit: limit ?? 10 });
          return { project: project.slug, ...capResult(page) };
        },
      }),
  );

  if (sqlAllowed) server.registerTool(
    'run_read_query',
    {
      title: 'Run a read-only SQL query',
      description:
        'Jalankan satu query SELECT/WITH/SHOW/EXPLAIN pada project. Selalu gunakan LIMIT. Hasil dibatasi 500 baris dan ±256 KB. Jangan mengarang nama tabel: panggil search_schema/describe_table dulu.',
      inputSchema: z.object({
        project: z.string().min(1).describe('Slug project dari list_projects.'),
        sql: z.string().min(1).max(20_000).describe('Satu statement SQL read-only.'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ project: slug, sql }) =>
      runTool({
        principal,
        tool: 'run_read_query',
        projectSlug: slug,
        sql,
        run: async () => {
          const text = assertMcpReadSql(sql);
          const project = await authorizedProject(principal, slug);
          const result = await runSql(project.slug, text, `mcp:${principal.username}`, { readOnly: true });
          return { project: project.slug, ...capResult(result) };
        },
      }),
  );

  if (canWrite && sqlAllowed) {
    server.registerTool(
      'run_write_query',
      {
        title: 'Run a write SQL query',
        description:
          'Jalankan satu statement INSERT/UPDATE/DELETE pada project. DDL dan perintah administratif ditolak. Konfirmasikan dulu kepada pengguna sebelum mengubah data.',
        inputSchema: z.object({
          project: z.string().min(1).describe('Slug project dari list_projects.'),
          sql: z.string().min(1).max(20_000).describe('Satu statement INSERT, UPDATE, atau DELETE.'),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true },
      },
      async ({ project: slug, sql }) =>
        runTool({
          principal,
          tool: 'run_write_query',
          projectSlug: slug,
          sql,
          run: async () => {
            const text = assertMcpWriteSql(sql);
            const project = await authorizedProject(principal, slug);
            assertWritable(project);
            const result = await runSql(project.slug, text, `mcp:${principal.username}`);
            return { project: project.slug, ...capResult(result) };
          },
        }),
    );
  }

  return server;
}
