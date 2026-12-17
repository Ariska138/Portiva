import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { onError, requireDeveloper } from '../src/http.js';
import { PortalError } from '../src/db.js';

// Aplikasi kecil untuk menguji middleware dengan request sungguhan (tanpa server).
function appWithAccount(account) {
  const app = new Hono();
  app.onError(onError);
  app.use('*', async (c, next) => {
    if (account) c.set('account', account);
    return next();
  });
  app.get('/dev', requireDeveloper, (c) => c.json({ ok: true }));
  return app;
}

test('requireDeveloper meneruskan request untuk akun developer', async () => {
  const res = await appWithAccount({ role: 'developer' }).request('/dev');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test('requireDeveloper menolak akun user biasa dengan 403', async () => {
  const res = await appWithAccount({ role: 'user' }).request('/dev');
  assert.equal(res.status, 403);
  assert.ok((await res.json()).error);
});

test('requireDeveloper menolak request tanpa akun', async () => {
  const res = await appWithAccount(null).request('/dev');
  assert.equal(res.status, 403);
});

test('onError mengubah PortalError menjadi status dan pesan yang sama', async () => {
  const app = new Hono();
  app.onError(onError);
  app.get('/gagal', () => { throw new PortalError(409, 'Sudah ada.'); });
  const res = await app.request('/gagal');
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'Sudah ada.' });
});

test('onError menyembunyikan error tak terduga sebagai 500 generik', async () => {
  const app = new Hono();
  app.onError(onError);
  app.get('/rusak', () => { throw new Error('detail internal rahasia'); });
  const origError = console.error;
  console.error = () => {};
  try {
    const res = await app.request('/rusak');
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.error, 'Terjadi kesalahan di server.');
    assert.ok(!JSON.stringify(body).includes('rahasia'));
  } finally {
    console.error = origError;
  }
});
