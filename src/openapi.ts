// Spesifikasi OpenAPI untuk jalur token API (/v1 dan endpoint subdomain). Sengaja hanya memuat router token,
// bukan seluruh app, supaya endpoint internal (saldo, backup, akun, Caddy) tidak ikut terekspos.
// Spesifikasi dibuat dari describeRoute di route masing-masing, jadi tidak ada salinan kedua yang bisa tidak sinkron.
import { Hono } from 'hono';
import { openAPIRouteHandler } from 'hono-openapi';
import v1Routes from './routes/v1.js';
import dbHostRoutes from './routes/db-host.js';
import type { AppEnv } from './shared/types.js';

const tokenApi = new Hono<AppEnv>().route('/', v1Routes).route('/', dbHostRoutes);

// Dibuat sekali saat pertama diminta, lalu di-cache oleh hono-openapi.
export const tokenApiSpecHandler = openAPIRouteHandler(tokenApi, {
  documentation: {
    openapi: '3.1.0',
    info: {
      title: 'PG Portal: API token project',
      version: '1.0.0',
      description:
        'Akses data project dengan token API (`pgp_pj_...`). Lihat docs/api-token.md untuk cara membuat token, ' +
        'scope, dan contoh pemakaian. Token dibuat dari halaman project di portal.',
    },
    // Path /v1 relatif terhadap host tempat spesifikasi ini dilayani. Endpoint subdomain memakai server per operasi.
    servers: [{ url: '/', description: 'Portal (jalur /v1)' }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Token API project, format pgp_pj_...' },
      },
    },
  },
});
