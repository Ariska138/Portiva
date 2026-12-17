// Drizzle ORM (drizzle-orm/pg-proxy) di atas Token API. Server-side saja (Node 20.6+).
// Dependensi: drizzle-orm. Klien HTTP dari ../token-api/db.mjs (tanpa dependensi).
//
// Env (awalan = slug project dalam huruf besar, mis. LMS): LMS_API_URL dan LMS_API_TOKEN.
// Scope token: read untuk select, read_write untuk insert/update/delete.
//
// Batasan pg-proxy (lihat docs/drizzle.md):
//   - tidak ada transaksi (db.transaction tidak didukung),
//   - satu statement per panggilan (migrasi multi-statement tidak lewat sini),
//   - hasil maksimal 1.000 baris per query.
import { drizzle } from 'drizzle-orm/pg-proxy';
import { clientFromEnv } from '../token-api/db.mjs';

// pg-proxy membutuhkan urutan kolom asli untuk method all.
export function drizzleFromToken(prefix, { schema, env = process.env } = {}) {
  const client = clientFromEnv(prefix, env);
  return drizzle(
    async (sql, params, method) => {
      const { rows } = await client.query(sql, params, method === 'all' ? 'array' : undefined);
      return { rows };
    },
    { schema },
  );
}
