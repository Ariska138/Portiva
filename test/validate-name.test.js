import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PortalError, validateName } from '../src/db.js';

test('validateName menerima nama yang valid', () => {
  assert.equal(validateName('quran_insight'), 'quran_insight');
  assert.equal(validateName('abc'), 'abc');
});

test('validateName menolak nama terlalu pendek, terlalu panjang, atau format salah', () => {
  for (const bad of ['ab', 'a'.repeat(32), '1abc', 'Abc', 'nama-db', 'nama spasi', '']) {
    assert.throws(() => validateName(bad), (e) => e instanceof PortalError && e.status === 400, bad);
  }
});

test('validateName menolak nama cadangan dan prefix pg_', () => {
  for (const bad of ['postgres', 'template0', 'template1', 'public', 'admin', 'root', 'pg_tes']) {
    assert.throws(() => validateName(bad), (e) => e instanceof PortalError, bad);
  }
});

test('validateName menolak nilai non-string', () => {
  assert.throws(() => validateName(null), PortalError);
  assert.throws(() => validateName(123), PortalError);
});
