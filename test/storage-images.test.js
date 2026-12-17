import './helpers/env.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { skipIntegration, skipReason, setupDatabase, closePools } from './integration/helpers.js';
import { appAs, DEV_ACCOUNT } from './helpers/auth.js';
import { makePng } from './helpers/png.js';
import { webpSize } from './helpers/webp.js';

// Tes end-to-end penyimpanan gambar: database uji (PG_TEST_ADMIN_URL) dan Garage (GARAGE_*).
// Akun disuntikkan lewat appAs(); token storage dibuat lewat API lalu dipakai untuk unggah.
const garageSkip = process.env.GARAGE_ADMIN_URL && process.env.GARAGE_S3_ENDPOINT && process.env.GARAGE_ADMIN_TOKEN
  ? null
  : 'GARAGE_ADMIN_URL/GARAGE_S3_ENDPOINT/GARAGE_ADMIN_TOKEN belum diset';
const skip = skipIntegration ? skipReason : garageSkip;
const SLUG = 'uji_gambar';
const opts = skip ? { skip } : {};

let app;
let token;

before(async () => {
  if (skip) return;
  await setupDatabase();
  const { createDatabase } = await import('../src/db.js');
  await createDatabase({ name: SLUG, note: 'uji gambar' });
  app = appAs(DEV_ACCOUNT);
  const enable = await app.request(`/api/databases/${SLUG}/storage/enable`, { method: 'POST' });
  assert.equal(enable.status, 201);
  const created = await app.request(`/api/databases/${SLUG}/storage/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'uji gambar', scope: 'read_write' }),
  });
  assert.equal(created.status, 201);
  token = (await created.json()).token;
});

after(async () => {
  if (!skip) {
    await app.request(`/api/databases/${SLUG}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: SLUG }),
    });
    await closePools();
  }
});

test('unggah PNG dengan maxDim menyimpan versi WebP yang diperkecil', opts, async () => {
  const input = makePng(1500, 600);
  const res = await app.request(`/v1/projects/${SLUG}/storage/objects/foto/besar.png?maxDim=1024`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' },
    body: input,
  });
  assert.equal(res.status, 201);
  const info = await res.json();
  assert.ok(info.size < input.length);
  assert.equal(info.contentType, 'image/webp');

  const got = await app.request(`/v1/projects/${SLUG}/storage/objects/foto/besar.png`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(got.status, 200);
  const stored = Buffer.from(await got.arrayBuffer());
  assert.equal(webpSize(stored).width, 1024);
});

test('unggah tanpa maxDim menyimpan file apa adanya', opts, async () => {
  const input = makePng(1500, 600);
  const res = await app.request(`/v1/projects/${SLUG}/storage/objects/foto/asli.png`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' },
    body: input,
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).size, input.length);
});

test('maxDim di luar batas ditolak dengan 400', opts, async () => {
  const res = await app.request(`/v1/projects/${SLUG}/storage/objects/foto/x.png?maxDim=10`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'image/png' },
    body: makePng(100, 100),
  });
  assert.equal(res.status, 400);
});
