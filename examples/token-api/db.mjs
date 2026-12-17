// Klien Token API untuk database project di portal. Server-side saja (Node 20.6+, tanpa dependensi).
//
// Penamaan env: awalan = slug project dalam huruf besar, "_" untuk karakter lain.
//   slug "lms"          -> LMS_API_URL=https://cloud.finlup.id/v1/projects/lms        LMS_API_TOKEN=pgp_pj_...
//   slug "it_learning"  -> IT_LEARNING_API_URL=https://cloud.finlup.id/v1/projects/it_learning
//
// Pemakaian:
//   import { clientFromEnv } from './db.mjs';
//   const db = clientFromEnv('LMS');
//   const { rows } = await db.query('select now() as waktu');

// Klien untuk satu project. baseUrl wajib https, kecuali localhost (untuk uji lokal).
export function createClient({ baseUrl, token, timeoutMs = 10_000 }) {
  if (!token) throw new Error('token kosong');
  const root = String(baseUrl ?? '').replace(/\/+$/, '');
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/v1\/projects\/[a-z][a-z0-9_]{1,40})?$/.test(root);
  if (!root.startsWith('https://') && !isLocal) throw new Error('baseUrl harus https');

  // Satu statement SQL dengan parameter $1, $2, ... Melempar error bila server menolak.
  async function query(sql, params = [], rowMode) {
    const res = await fetch(`${root}/query`, {
      method: 'POST', cache: 'no-store', redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sql, params, rowMode }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.ok) {
      const err = new Error(`Token API ${res.status}: ${body?.error ?? 'respons tidak valid'}`);
      err.status = res.status;
      err.code = body?.code;
      throw err;
    }
    return { rows: body.rows ?? [], rowCount: body.rowCount ?? 0 };
  }

  return { query };
}

// Membaca <PREFIX>_API_URL dan <PREFIX>_API_TOKEN dari environment.
export function clientFromEnv(prefix, env = process.env) {
  const baseUrl = env[`${prefix}_API_URL`];
  const token = env[`${prefix}_API_TOKEN`];
  if (!baseUrl || !token) {
    throw new Error(`${prefix}_API_URL atau ${prefix}_API_TOKEN belum di-set`);
  }
  return createClient({ baseUrl, token });
}
