import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectImageType, QRIS_MAX_BYTES, QRIS_TYPES } from '../src/qris.js';

test('detectImageType mengenali PNG, JPEG, dan WEBP dari isi file', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);
  assert.equal(detectImageType(png), 'image/png');
  assert.equal(detectImageType(jpeg), 'image/jpeg');
  assert.equal(detectImageType(webp), 'image/webp');
});

test('detectImageType menolak file yang bukan gambar didukung, termasuk header palsu', () => {
  assert.equal(detectImageType(Buffer.from('<html>bukan gambar</html>')), null);
  assert.equal(detectImageType(Buffer.from([0x89, 0x50, 0x4e])), null); // terpotong
  assert.equal(detectImageType(Buffer.alloc(0)), null);
});

test('batas ukuran dan tipe QRIS sesuai aturan (maks 2 MB)', () => {
  assert.equal(QRIS_MAX_BYTES, 2 * 1024 * 1024);
  assert.deepEqual(QRIS_TYPES, ['image/png', 'image/jpeg', 'image/webp']);
});
