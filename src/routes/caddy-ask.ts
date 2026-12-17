// Endpoint internal untuk Caddy: GET /internal/caddy-ask?domain=<host>. Bukan untuk klien publik.
// Aturan akses ada di src/caddy-ask.ts. Jawaban: 200 bila project terdaftar, selain itu 403 atau 404.
import { Hono } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { config } from '../config.js';
import { projectFromHost } from '../api-query.js';
import { meta } from '../db.js';
import { isLocalAskRequest } from '../caddy-ask.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

// Alamat sumber koneksi. Di luar server Node (mis. pengujian) tidak ada, jadi dianggap tidak dikenal.
function remoteAddressOf(c: Parameters<typeof getConnInfo>[0]): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}

router.get('/internal/caddy-ask', async (c) => {
  const isLocal = isLocalAskRequest(remoteAddressOf(c), {
    forwardedFor: c.req.header('x-forwarded-for'),
    realIp: c.req.header('x-real-ip'),
    forwarded: c.req.header('forwarded'),
  });
  if (!isLocal) return c.text('Forbidden', 403);

  const domain = c.req.query('domain');
  const slug = domain ? projectFromHost(domain, config.apiBaseDomain) : null;
  if (!slug) return c.text('Not found', 404);

  // Status project (aktif/dijeda) tidak dicek di sini: sertifikat tetap ada agar tidak berganti saat project dijeda.
  // Aturan status tetap ditegakkan di route /query dan /migrate.
  const { rowCount } = await meta.query('SELECT 1 FROM portal_projects WHERE slug = $1', [slug]);
  return rowCount ? c.text('OK', 200) : c.text('Not found', 404);
});

export default router;
