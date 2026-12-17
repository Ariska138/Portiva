import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminUrlFor, buildConnection, qi } from '../src/db.js';
import { config } from '../src/config.js';

test('buildConnection menyusun connection string dengan host publik dan sslmode', () => {
  const c = buildConnection({ role: 'app_user', password: 'rahasia', database: 'app' });
  assert.equal(c.host, config.pg.publicHost);
  assert.equal(c.port, config.pg.publicPort);
  assert.equal(c.user, 'app_user');
  assert.equal(c.database, 'app');
  assert.equal(c.sslmode, config.pg.sslmode);
  assert.equal(
    c.connectionString,
    `postgresql://app_user:rahasia@${config.pg.publicHost}:${config.pg.publicPort}/app?sslmode=${config.pg.sslmode}`,
  );
});

test('buildConnection meng-encode karakter khusus di password', () => {
  const c = buildConnection({ role: 'r', password: 'a@b:c/d%e', database: 'db' });
  assert.ok(c.connectionString.includes('a%40b%3Ac%2Fd%25e'));
  // Password asli tetap disimpan apa adanya untuk tampilan dan salin.
  assert.equal(c.password, 'a@b:c/d%e');
});

test('adminUrlFor mengganti nama database di URL admin', () => {
  const url = new URL(adminUrlFor('pg_portal'));
  assert.equal(url.pathname, '/pg_portal');
  assert.equal(url.username, 'portal_admin');
});

test('qi meng-quote identifier dan menggandakan tanda kutip', () => {
  assert.equal(qi('tabel'), '"tabel"');
  assert.equal(qi('a"b'), '"a""b"');
});
