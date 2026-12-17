// Aturan untuk endpoint query per project di subdomain `<project>.<PG_API_BASE_DOMAIN>` (lihat docs/integrasi-finlupdb.md).
// Fungsi di sini murni (tanpa I/O) supaya bisa diuji tanpa database.
import { PortalError } from './db.js';
import type { ApiTokenScope } from './api-tokens.js';

export const QUERY_MAX_SQL_LENGTH = 8000;
export const QUERY_MAX_PARAMS = 50;
export const QUERY_MAX_PARAM_STRING = 10_000;
export const QUERY_MAX_ROWS = 1000;
export const QUERY_MAX_BODY_BYTES = 64 * 1024;
export const QUERY_STATEMENT_TIMEOUT_MS = 5000;

const PROJECT_LABEL = /^[a-z][a-z0-9-]{1,40}$/;
const READ_ONLY_START = /^\s*(select|with)\b/i;

// Slug project dari Host `<label>.<baseDomain>`. Label memakai `-` karena hostname tidak boleh `_`:
// `it-learning.db.finlup.id` berarti project `it_learning`. Nama project tidak pernah berisi `-`, jadi pemetaannya tidak ambigu.
// Null bila Host tidak cocok.
export function projectFromHost(host: string | undefined, baseDomain: string): string | null {
  if (!host) return null;
  const hostname = host.toLowerCase().split(':')[0];
  const suffix = `.${baseDomain.toLowerCase()}`;
  if (!hostname.endsWith(suffix)) return null;
  const label = hostname.slice(0, -suffix.length);
  return PROJECT_LABEL.test(label) ? label.replace(/-/g, '_') : null;
}

// Nama host untuk sebuah slug, mis. `it_learning` -> `it-learning`.
export function hostLabelForSlug(slug: string): string {
  return slug.replace(/_/g, '-');
}

// Scope token menentukan role database: `read` memakai role visitor (hanya baca), `read_write` memakai role app.
export function accessKindForScope(scope: ApiTokenScope): 'app' | 'visitor' {
  return scope === 'read_write' ? 'app' : 'visitor';
}

// Satu statement saja: boleh satu `;` di akhir, tidak ada `;` lain.
export function isSingleStatement(sql: string): boolean {
  const body = sql.trim().replace(/;\s*$/, '');
  return body.length > 0 && !body.includes(';');
}

export function startsReadOnly(sql: string): boolean {
  return READ_ONLY_START.test(sql);
}

export function parseQueryBody(body: unknown): { sql: string; params: unknown[] } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  const sql = b?.sql;
  if (typeof sql !== 'string' || sql.trim() === '' || sql.length > QUERY_MAX_SQL_LENGTH) {
    throw new PortalError(400, `sql wajib berupa string (maks ${QUERY_MAX_SQL_LENGTH} karakter).`);
  }
  if (!isSingleStatement(sql)) throw new PortalError(400, 'Hanya satu statement SQL per request.');
  const params = b?.params ?? [];
  if (!Array.isArray(params) || params.length > QUERY_MAX_PARAMS) {
    throw new PortalError(400, `params harus berupa array (maks ${QUERY_MAX_PARAMS} nilai).`);
  }
  for (const p of params) {
    const ok =
      p === null ||
      typeof p === 'boolean' ||
      (typeof p === 'number' && Number.isFinite(p)) ||
      (typeof p === 'string' && p.length <= QUERY_MAX_PARAM_STRING);
    if (!ok) throw new PortalError(400, 'params hanya boleh string, angka, boolean, atau null.');
  }
  return { sql, params };
}

// Kode error PostgreSQL dipetakan ke status HTTP. Kelas 22, 23, dan 42 adalah kesalahan dari query pemanggil.
export function httpStatusForPgCode(code: string | undefined): number {
  if (code === '23505') return 409;
  if (code === '57014') return 408;
  if (code && /^(22|23|42)/.test(code)) return 400;
  return 500;
}
