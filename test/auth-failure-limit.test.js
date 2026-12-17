// Pembatas kegagalan autentikasi token per IP. Murni (tanpa database).
import './helpers/env.js';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_FAIL_MAX, authBlocked, recordAuthFailure, resetAuthFailures } from '../src/api-v1.js';

beforeEach(() => resetAuthFailures());

test('IP diblokir setelah AUTH_FAIL_MAX kegagalan dalam jendela waktu', () => {
  const t = 1_000_000;
  for (let i = 0; i < AUTH_FAIL_MAX - 1; i++) recordAuthFailure('1.2.3.4', t);
  assert.equal(authBlocked('1.2.3.4', t), false);
  recordAuthFailure('1.2.3.4', t);
  assert.equal(authBlocked('1.2.3.4', t), true);
});

test('IP lain tidak ikut terblokir', () => {
  const t = 1_000_000;
  for (let i = 0; i < AUTH_FAIL_MAX; i++) recordAuthFailure('1.2.3.4', t);
  assert.equal(authBlocked('5.6.7.8', t), false);
});

test('blokir berakhir setelah 15 menit', () => {
  const t = 1_000_000;
  for (let i = 0; i < AUTH_FAIL_MAX; i++) recordAuthFailure('1.2.3.4', t);
  assert.equal(authBlocked('1.2.3.4', t + 14 * 60_000), true);
  assert.equal(authBlocked('1.2.3.4', t + 15 * 60_000), false);
});

test('IP tidak diketahui memakai satu ember bersama', () => {
  const t = 1_000_000;
  for (let i = 0; i < AUTH_FAIL_MAX; i++) recordAuthFailure(null, t);
  assert.equal(authBlocked(null, t), true);
});
