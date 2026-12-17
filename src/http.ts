// Helper HTTP bersama untuk aplikasi Hono: body JSON, autentikasi Clerk untuk /api,
// pembatas developer, loader project (:slug), dan penanganan error.
import type { Context, Next } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { PortalError, findProject, validateName } from './db.js';
import { clerkIdentities, verifyClerkToken } from './clerk.js';
import { addToWaitlist, findAccount, statusMessage } from './auth.js';
import type { AppEnv } from './shared/types.js';

export const SESSION_INVALID = 'Sesi tidak valid. Silakan masuk lagi.';
export const MAX_JSON_BYTES = 16 * 1024;

// Body JSON dibaca sekali dan disimpan di c.get('body').
// Hanya untuk content-type application/json. Lainnya: body tidak diset (undefined), seperti express.json.
export async function parseJsonBody(c: Context<AppEnv>, next: Next): Promise<void> {
  const type = c.req.header('content-type') ?? '';
  if (!type.includes('application/json')) return next();
  // Unggahan file (body mentah, apa pun tipenya) dibaca oleh route storage, bukan sebagai JSON.
  if (new URL(c.req.url).pathname.includes('/storage/objects/')) return next();
  const text = await c.req.text();
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) {
    throw new PortalError(413, 'Ukuran berkas terlalu besar.');
  }
  if (text.trim() === '') {
    c.set('body', {});
    return next();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new PortalError(400, 'Body JSON tidak valid.');
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new PortalError(400, 'Body JSON tidak valid.');
  }
  c.set('body', parsed);
  return next();
}

// Semua endpoint /api yang dipasang setelahnya butuh sesi Clerk: Authorization: Bearer <token dari Clerk>.
// Identitas Clerk dicocokkan dengan akun portal (username atau email). Yang belum terdaftar ditolak.
export async function requireAuth(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  const header = c.req.header('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return c.json({ error: SESSION_INVALID }, 401);
  let userId: string;
  try {
    userId = await verifyClerkToken(token);
  } catch {
    return c.json({ error: SESSION_INVALID }, 401);
  }
  const identities = await clerkIdentities(userId);
  let account = await findAccount(identities);
  // Login Google tanpa akun portal: otomatis masuk daftar tunggu (status "waiting", belum diterima).
  // Akun yang sudah ada tidak diubah oleh addToWaitlist.
  if (!account && identities.googleEmail) {
    try {
      await addToWaitlist(identities.googleEmail);
    } catch (err) {
      // Email tidak valid untuk daftar tunggu (400): diperlakukan sebagai belum terdaftar.
      // Error lain (mis. database) dilempar ke onError supaya tercatat di log server.
      if (!(err instanceof PortalError && err.status === 400)) throw err;
    }
    account = await findAccount(identities);
  }
  if (!account) {
    return c.json(
      { error: 'Akun ini belum terdaftar di portal. Minta developer untuk menambahkannya.', code: 'not_registered' },
      403,
    );
  }
  // Hanya status "accepted" yang boleh memakai API portal (waiting/suspended/blocked ditolak).
  // "code" dibaca klien untuk memilih halaman penolakan yang sesuai.
  const blocked = statusMessage(account.status);
  if (blocked) return c.json({ error: blocked, code: account.status }, 403);
  c.set('user', account.username);
  c.set('account', account);
  return next();
}

// Hanya developer yang boleh mengakses. Dipasang sebagai middleware per route.
export async function requireDeveloper(c: Context<AppEnv>, next: Next): Promise<Response | void> {
  if (c.get('account')?.role === 'developer') return next();
  return c.json({ error: 'Hanya developer yang boleh mengakses ini.' }, 403);
}

// Loader project untuk path /api/databases/:slug... (kecuali "import").
// Project milik user lain tidak terlihat: jawabannya sama dengan "tidak ditemukan".
export async function loadProject(c: Context<AppEnv>, next: Next): Promise<void> {
  const match = new URL(c.req.url).pathname.match(/^\/api\/databases\/([^/]+)/);
  if (!match || match[1] === 'import') return next();
  const slug = decodeURIComponent(match[1]);
  const project = await findProject(validateName(slug));
  const isDeveloper = c.get('account')?.role === 'developer';
  if (!isDeveloper && project.owner_username !== c.get('account')?.username) {
    throw new PortalError(404, `Database "${slug}" tidak ditemukan.`);
  }
  c.set('project', project);
  return next();
}

// Error handler global, sama dengan versi Express.
export function onError(err: Error, c: Context<AppEnv>): Response {
  if (err instanceof PortalError) return c.json({ error: err.message }, err.status as ContentfulStatusCode);
  console.error('[server]', err);
  return c.json({ error: 'Terjadi kesalahan di server.' }, 500);
}
