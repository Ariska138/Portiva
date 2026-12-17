import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { encryptStreamToFile, openBackupStream } from '../src/crypto.js';

async function collect(iterable) {
  const parts = [];
  for await (const chunk of iterable) parts.push(chunk);
  return Buffer.concat(parts);
}

test('openBackupStream mengembalikan plaintext utuh (jalur unduhan dan restore)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pgp-stream-test-'));
  const plain = Buffer.from('PGDMP-custom '.repeat(4000));
  const enc = path.join(dir, 'a.dump.enc');
  const chunks = [];
  for (let i = 0; i < plain.length; i += 777) chunks.push(plain.subarray(i, i + 777));
  await encryptStreamToFile(Readable.from(chunks), enc);
  const out = await collect(await openBackupStream(enc));
  assert.equal(out.equals(plain), true);
});

test('openBackupStream gagal bila file dimodifikasi (tag GCM tidak cocok)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pgp-stream-test-'));
  const enc = path.join(dir, 'b.dump.enc');
  await encryptStreamToFile(Readable.from([Buffer.from('data penting '.repeat(200))]), enc);
  const buf = await fs.readFile(enc);
  buf[30] ^= 0xff; // ubah satu byte di ciphertext
  await fs.writeFile(enc, buf);
  await assert.rejects(async () => collect(await openBackupStream(enc)));
});
