import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compressImage, sniffImageType } from '../src/imgopt.js';
import { parseMaxDim } from '../src/storage.js';
import { makePng } from './helpers/png.js';
import { webpSize } from './helpers/webp.js';


test('PNG besar diperkecil sisi terpanjangnya dan diubah ke WebP', async () => {
  const input = makePng(1500, 600);
  const out = await compressImage(input, 1024);
  assert.ok(out, 'harus menghasilkan output');
  assert.equal(sniffImageType(out), 'image/webp');
  const { width, height } = webpSize(out);
  assert.equal(width, 1024);
  assert.ok(height <= 1024 && height > 0);
  assert.ok(out.length < input.length);
});

test('gambar yang sudah kecil tidak diubah bila hasilnya tidak lebih kecil', async () => {
  const input = makePng(16, 16);
  const out = await compressImage(input, 1024);
  assert.ok(out === null || out.length < input.length);
});

test('data yang bukan gambar menghasilkan null, bukan error', async () => {
  assert.equal(await compressImage(Buffer.from('ini bukan gambar'), 1024), null);
  assert.equal(await compressImage(Buffer.alloc(0), 1024), null);
});

test('sniffImageType mengenali JPEG, PNG, dan WebP dari tanda awal', () => {
  assert.equal(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffImageType(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 ', 'latin1')), 'image/webp');
  assert.equal(sniffImageType(Buffer.from('GIF89a')), null);
});

test('parseMaxDim menerima kosong atau angka dalam batas, dan menolak selain itu', () => {
  assert.equal(parseMaxDim(undefined), null);
  assert.equal(parseMaxDim(''), null);
  assert.equal(parseMaxDim('1024'), 1024);
  assert.throws(() => parseMaxDim('10'), /64 dan 4096/);
  assert.throws(() => parseMaxDim('5000'), /64 dan 4096/);
  assert.throws(() => parseMaxDim('abc'), /angka/);
  assert.throws(() => parseMaxDim('1e3'), /angka/);
});
