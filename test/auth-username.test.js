import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUsername } from '../src/auth.js';

test('validateUsername menerima username sederhana dan email', () => {
  assert.equal(validateUsername('ariska138'), true);
  assert.equal(validateUsername('dev.team_1'), true);
  assert.equal(validateUsername('dev@finlup.id'), true);
});

test('validateUsername menolak username terlalu pendek atau berisi karakter lain', () => {
  assert.equal(validateUsername('ab'), false);
  assert.equal(validateUsername('nama spasi'), false);
  assert.equal(validateUsername('nama-tanda'), false);
  assert.equal(validateUsername('bukan@email'), false);
});

test('validateUsername menolak non-string dan nilai terlalu panjang', () => {
  assert.equal(validateUsername(null), false);
  assert.equal(validateUsername(42), false);
  assert.equal(validateUsername('a'.repeat(255)), false);
});
