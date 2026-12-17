import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appAs, DEV_ACCOUNT, USER_ACCOUNT } from './helpers/auth.js';

// Tes tanpa database dan tanpa Clerk: akun disuntikkan lewat appAs().

test('appAs meneruskan identitas akun ke /api/me', async () => {
  const res = await appAs(USER_ACCOUNT).request('/api/me');
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.username, USER_ACCOUNT.username);
  assert.equal(body.role, 'user');
});

test('akun user ditolak dari route khusus developer', async () => {
  const res = await appAs(USER_ACCOUNT).request('/api/users');
  assert.equal(res.status, 403);
});

// Tanpa database, handler route bisa gagal (500). Yang diuji di sini hanya gerbang role.
test('akun developer lolos gerbang role route khusus developer', async () => {
  const res = await appAs(DEV_ACCOUNT).request('/api/users?limit=1');
  assert.notEqual(res.status, 403);
});

// Dengan database uji: akun disuntikkan, lalu route yang membaca registry dijalankan sungguhan.
const { skipIntegration, skipReason, setupDatabase, closePools } = await import('./integration/helpers.js');
const dbTest = skipIntegration ? { skip: skipReason } : {};

test('akun user yang disuntikkan bisa membaca daftar project', dbTest, async () => {
  await setupDatabase();
  const res = await appAs(USER_ACCOUNT).request('/api/databases');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(await res.json()));
  await closePools();
});
