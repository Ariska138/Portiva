import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { USER_STATUSES, isUserStatus, statusMessage } from '../src/auth.js';

test('isUserStatus hanya menerima status akun yang dikenal', () => {
  for (const status of USER_STATUSES) assert.equal(isUserStatus(status), true);
  assert.equal(isUserStatus('deleted'), false);
  assert.equal(isUserStatus(''), false);
  assert.equal(isUserStatus(null), false);
  assert.equal(isUserStatus(42), false);
});

test('statusMessage null hanya untuk accepted', () => {
  assert.equal(statusMessage('accepted'), null);
  assert.match(statusMessage('waiting'), /menunggu persetujuan/i);
  assert.match(statusMessage('suspended'), /ditangguhkan/i);
  assert.match(statusMessage('blocked'), /diblokir/i);
});
