// Helper untuk jalur token API /v1 (lihat security-review/desain-token-api-project.md).
// Scope read: daftar tabel dan baca baris dengan filter kesetaraan. Tidak ada SQL bebas.
import { PortalError } from './db.js';

export const V1_RATE_PER_MINUTE = 120;
export const V1_DEFAULT_LIMIT = 25;
export const V1_MAX_LIMIT = 100;
export const V1_MAX_OFFSET = 10_000_000;
export const V1_MAX_FILTERS = 10;
const V1_MAX_FILTER_VALUE = 200;
const V1_MAX_FILTER_NAME = 63;
const RATE_WINDOW_MS = 60_000;

// Pembatas laju per token, in-memory. Reset saat restart (sama dengan MCP).
const windows = new Map<number | string, { start: number; count: number }>();

// Kunci berupa id token (number) atau nama lain (string), supaya token storage tidak berbagi jendela dengan token tabel.
export function takeRateSlot(tokenId: number | string, now = Date.now()): boolean {
  const w = windows.get(tokenId);
  if (!w || now - w.start >= RATE_WINDOW_MS) {
    windows.set(tokenId, { start: now, count: 1 });
    return true;
  }
  if (w.count >= V1_RATE_PER_MINUTE) return false;
  w.count += 1;
  return true;
}

export function bearerToken(header: string | undefined | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return m ? m[1] : null;
}

function parseIntParam(raw: string | undefined, fallback: number, lo: number, hi: number, name: string): number {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new PortalError(400, `${name} harus bilangan bulat.`);
  const n = Number(raw);
  if (n < lo || n > hi) throw new PortalError(400, `${name} harus ${lo} sampai ${hi}.`);
  return n;
}

// Query: limit, offset, dan filter `kolom=nilai`. Nama kolom dicek ke katalog di editor.ts.
export function parseReadQuery(query: Record<string, string>) {
  const limit = parseIntParam(query.limit, V1_DEFAULT_LIMIT, 1, V1_MAX_LIMIT, 'limit');
  const offset = parseIntParam(query.offset, 0, 0, V1_MAX_OFFSET, 'offset');
  const filters: Record<string, string> = {};
  for (const [name, value] of Object.entries(query)) {
    if (name === 'limit' || name === 'offset') continue;
    if (name.length === 0 || name.length > V1_MAX_FILTER_NAME || typeof value !== 'string' || value.length > V1_MAX_FILTER_VALUE) {
      throw new PortalError(400, 'Filter tidak valid.');
    }
    filters[name] = value;
  }
  if (Object.keys(filters).length > V1_MAX_FILTERS) {
    throw new PortalError(400, `Maksimal ${V1_MAX_FILTERS} filter per permintaan.`);
  }
  return { limit, offset, filters };
}

// Tabel yang boleh dijangkau token. null = semua tabel project.
export function tableAllowed(allowed: string[] | null, table: string): boolean {
  return allowed === null || allowed.includes(table);
}

// Kegagalan autentikasi token per IP (token salah, dicabut, atau kedaluwarsa). Dicek SEBELUM pencarian token di database,
// jadi IP yang terus menebak tidak membebani database. In-memory, sama seperti pembatas laju di atas.
export const AUTH_FAIL_MAX = 30;
const AUTH_FAIL_WINDOW_MS = 15 * 60_000;
const authFails = new Map<string, { start: number; count: number }>();

export function authBlocked(ip: string | null, now = Date.now()): boolean {
  const w = authFails.get(ip ?? 'unknown');
  if (!w || now - w.start >= AUTH_FAIL_WINDOW_MS) return false;
  return w.count >= AUTH_FAIL_MAX;
}

export function recordAuthFailure(ip: string | null, now = Date.now()): void {
  const key = ip ?? 'unknown';
  const w = authFails.get(key);
  if (!w || now - w.start >= AUTH_FAIL_WINDOW_MS) {
    // Buang entri yang sudah kedaluwarsa sesekali, supaya peta tidak tumbuh tanpa batas.
    if (authFails.size > 10_000) {
      for (const [k, v] of authFails) if (now - v.start >= AUTH_FAIL_WINDOW_MS) authFails.delete(k);
    }
    authFails.set(key, { start: now, count: 1 });
    return;
  }
  w.count += 1;
}

// Untuk tes: menghapus status pembatas kegagalan autentikasi.
export function resetAuthFailures(): void {
  authFails.clear();
}
