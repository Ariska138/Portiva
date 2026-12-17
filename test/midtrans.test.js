import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import {
  apiBaseUrl, classifyTransaction, notificationSignature, snapScriptUrl, verifyNotificationSignature,
} from '../src/midtrans.js';

const KEY = 'SB-Mid-server-test-key';

test('classifyTransaction memetakan status Midtrans ke hasil top-up', () => {
  assert.equal(classifyTransaction('settlement'), 'paid');
  assert.equal(classifyTransaction('capture', 'accept'), 'paid');
  assert.equal(classifyTransaction('capture', 'challenge'), 'pending');
  assert.equal(classifyTransaction('pending'), 'pending');
  assert.equal(classifyTransaction('expire'), 'expired');
  assert.equal(classifyTransaction('cancel'), 'cancelled');
  assert.equal(classifyTransaction('deny'), 'cancelled');
  assert.equal(classifyTransaction('failure'), 'cancelled');
  assert.equal(classifyTransaction('sesuatu-yang-tidak-dikenal'), 'pending');
});

test('verifyNotificationSignature menerima signature sha512 yang benar dan menolak yang salah', () => {
  const previous = config.midtrans.serverKey;
  config.midtrans.serverKey = KEY;
  try {
    const p = { order_id: 'TOP-abc', status_code: '200', gross_amount: '10000.00' };
    const good = notificationSignature(p);
    assert.equal(good.length, 128);
    assert.equal(verifyNotificationSignature({ ...p, signature_key: good }), true);
    assert.equal(verifyNotificationSignature({ ...p, signature_key: good.toUpperCase() }), true);
    assert.equal(verifyNotificationSignature({ ...p, gross_amount: '99999.00', signature_key: good }), false);
    assert.equal(verifyNotificationSignature({ ...p, signature_key: 'abc' }), false);
    assert.equal(verifyNotificationSignature({ ...p, signature_key: '' }), false);
  } finally {
    config.midtrans.serverKey = previous;
  }
});

test('verifyNotificationSignature selalu menolak jika server key kosong', () => {
  const previous = config.midtrans.serverKey;
  config.midtrans.serverKey = '';
  try {
    assert.equal(
      verifyNotificationSignature({ order_id: 'x', status_code: '200', gross_amount: '1', signature_key: '' }),
      false,
    );
  } finally {
    config.midtrans.serverKey = previous;
  }
});

test('host API dan skrip snap mengikuti lingkungan sandbox atau production', () => {
  assert.equal(apiBaseUrl('sandbox'), 'https://api.sandbox.midtrans.com');
  assert.equal(apiBaseUrl('production'), 'https://api.midtrans.com');
  assert.equal(snapScriptUrl('sandbox'), 'https://app.sandbox.midtrans.com/snap/snap.js');
  assert.equal(snapScriptUrl('production'), 'https://app.midtrans.com/snap/snap.js');
});
