import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decryptSecret, encryptSecret } from '../src/crypto.js';

test('encryptSecret lalu decryptSecret mengembalikan nilai asli', () => {
  for (const plain of ['postgresql://u:p@h/db', 'x', 'karakter ünïcode 🔐']) {
    assert.equal(decryptSecret(encryptSecret(plain)), plain);
  }
});

test('encryptSecret memakai IV acak, jadi dua hasil berbeda untuk nilai sama', () => {
  assert.notEqual(encryptSecret('sama'), encryptSecret('sama'));
});

test('format hasil enkripsi diawali v1 dengan empat bagian', () => {
  const parts = encryptSecret('x').split('.');
  assert.equal(parts.length, 4);
  assert.equal(parts[0], 'v1');
});

test('decryptSecret menolak data yang diubah (GCM tag tidak cocok)', () => {
  const [v, iv, tag, enc] = encryptSecret('rahasia').split('.');
  const flipped = Buffer.from(enc, 'base64url');
  flipped[0] ^= 0xff;
  assert.throws(() => decryptSecret([v, iv, tag, flipped.toString('base64url')].join('.')));
});

test('decryptSecret menolak format yang tidak dikenal', () => {
  assert.throws(() => decryptSecret('v2.a.b.c'), /format secret tidak dikenal/);
  assert.throws(() => decryptSecret('bukan-secret'), /format secret tidak dikenal/);
});
