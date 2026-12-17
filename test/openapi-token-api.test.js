// Spesifikasi OpenAPI jalur token API. Tes unit: tanpa database atau Clerk (hanya membaca metadata route).
import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

const EXPECTED_OPERATIONS = [
  ['get', '/v1/projects/{slug}/tables'],
  ['get', '/v1/projects/{slug}/tables/{table}/rows'],
  ['post', '/v1/projects/{slug}/query'],
  ['post', '/v1/projects/{slug}/migrate'],
  ['post', '/v1/projects/{slug}/migrate/stage'],
  ['post', '/query'],
  ['post', '/migrate'],
  ['post', '/migrate/stage'],
];

async function loadSpec() {
  const res = await createApp().request('/openapi/token-api.json');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  return res.json();
}

test('spesifikasi token API dilayani publik dan berisi OpenAPI 3.1', async () => {
  const spec = await loadSpec();
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.info.title, 'PG Portal: API token project');
});

test('hanya delapan operasi token yang didokumentasikan', async () => {
  const spec = await loadSpec();
  const actual = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of Object.keys(item)) actual.push([method, path]);
  }
  assert.deepEqual(actual.sort(), [...EXPECTED_OPERATIONS].sort());
});

test('endpoint internal (sesi Clerk, saldo, backup, Caddy) tidak ikut terekspos', async () => {
  const spec = await loadSpec();
  const paths = Object.keys(spec.paths);
  for (const p of paths) {
    assert.ok(!p.startsWith('/api'), `path /api tidak boleh ada: ${p}`);
    assert.ok(!p.includes('caddy'), `path internal tidak boleh ada: ${p}`);
  }
});

test('setiap operasi memakai Bearer dan punya ringkasan', async () => {
  const spec = await loadSpec();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(item)) {
      assert.deepEqual(op.security, [{ bearerAuth: [] }], `${method} ${path}`);
      assert.ok(op.summary, `summary kosong: ${method} ${path}`);
      assert.ok(op.responses && Object.keys(op.responses).length > 0, `responses kosong: ${method} ${path}`);
    }
  }
  assert.equal(spec.components.securitySchemes.bearerAuth.scheme, 'bearer');
});

test('operasi subdomain memakai server host project, operasi /v1 memakai server relatif', async () => {
  const spec = await loadSpec();
  assert.equal(spec.paths['/query'].post.servers[0].url, 'https://{project}.db.finlup.id');
  assert.equal(spec.paths['/migrate/stage'].post.servers[0].url, 'https://{project}.db.finlup.id');
  assert.equal(spec.paths['/v1/projects/{slug}/tables'].get.servers, undefined);
});

test('schema body dari zod ikut tercantum (sql dan params untuk /query)', async () => {
  const spec = await loadSpec();
  const schema = spec.paths['/query'].post.requestBody.content['application/json'].schema;
  assert.deepEqual(schema.required, ['sql']);
  assert.equal(schema.properties.sql.maxLength, 8000);
  assert.equal(schema.properties.params.maxItems, 50);
});

test('jalur portal memerlukan token dan memvalidasi host serta slug', async () => {
  const app = createApp();
  const host = new URL(process.env.PORTAL_PUBLIC_ORIGIN || 'https://cloud.finlup.id').host;
  const post = (suffix, origin = host, slug = 'sfa_sandbox') =>
    app.request('/v1/projects/' + slug + '/' + suffix, { method: 'POST', headers: { host: origin } });
  for (const suffix of ['query', 'migrate', 'migrate/stage']) {
    assert.equal((await post(suffix)).status, 401);
    assert.equal((await post(suffix, 'other.db.finlup.id')).status, 404);
    assert.equal((await post(suffix, host, 'bad-slug')).status, 404);
  }
});
