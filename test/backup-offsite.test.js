import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { decryptBackupFile, encryptStreamToFile } from '../src/crypto.js';
import { nextSlot } from '../src/backup.js';
import { signingKey, signS3Request } from '../src/offsite.js';

async function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'pgp-backup-test-'));
}

test('enkripsi backup: roundtrip dan file tidak berisi plaintext', async () => {
  const dir = await tmpDir();
  const plain = Buffer.from('PGDMP-fake-custom-dump '.repeat(5000));
  const enc = path.join(dir, 'a.dump.enc');
  const out = path.join(dir, 'a.dump');
  // Kirim dalam potongan kecil untuk meniru stream pg_dump.
  const chunks = [];
  for (let i = 0; i < plain.length; i += 1000) chunks.push(plain.subarray(i, i + 1000));
  await encryptStreamToFile(Readable.from(chunks), enc);

  const raw = await fs.readFile(enc);
  assert.equal(raw.subarray(0, 6).toString(), 'PGPBK1');
  assert.equal(raw.includes(Buffer.from('PGDMP-fake-custom-dump')), false);

  await decryptBackupFile(enc, out);
  assert.deepEqual(await fs.readFile(out), plain);
  await fs.rm(dir, { recursive: true, force: true });
});

test('enkripsi backup: file yang dirusak ditolak', async () => {
  const dir = await tmpDir();
  const enc = path.join(dir, 'b.dump.enc');
  await encryptStreamToFile(Readable.from([Buffer.from('hello world backup')]), enc);
  const raw = await fs.readFile(enc);
  raw[25] ^= 0xff; // ubah satu byte ciphertext
  await fs.writeFile(enc, raw);
  await assert.rejects(decryptBackupFile(enc, path.join(dir, 'b.dump')));
  await fs.rm(dir, { recursive: true, force: true });
});

test('enkripsi backup: file bukan format portal ditolak', async () => {
  const dir = await tmpDir();
  const f = path.join(dir, 'x.bin');
  await fs.writeFile(f, Buffer.alloc(64, 1));
  await assert.rejects(decryptBackupFile(f, path.join(dir, 'x.out')), /bukan file backup portal/);
  await fs.rm(dir, { recursive: true, force: true });
});

test('SigV4: kunci penandatangan cocok dengan vektor resmi AWS', () => {
  // Vektor dari dokumentasi AWS (signature version 4): secret contoh, tanggal 2015-08-30, us-east-1, iam.
  const key = signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20150830', 'us-east-1', 'iam');
  assert.equal(key.toString('hex'), 'c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9');
});

test('SigV4: header Authorization berformat benar dan berubah bila isi berubah', () => {
  const args = {
    method: 'PUT',
    path: '/pg-portal-backups/hadist/hadist-2026.dump.enc',
    host: 'acc123.r2.cloudflarestorage.com',
    accessKeyId: 'AKID',
    secretAccessKey: 'SECRET',
    amzDate: '20261202T050000Z',
  };
  const a = signS3Request({ ...args, payloadHash: 'a'.repeat(64) });
  const b = signS3Request({ ...args, payloadHash: 'b'.repeat(64) });
  assert.match(a, /^AWS4-HMAC-SHA256 Credential=AKID\/20261202\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  assert.notEqual(a, b);
});

test('jadwal: slot berikutnya adalah 00:00 dan 12:00 WIB (17:00 dan 05:00 UTC)', () => {
  const at = (iso) => nextSlot(new Date(iso)).toISOString();
  // 00:00 WIB = 17:00 UTC
  assert.equal(at('2026-12-01T10:00:00Z'), '2026-12-01T17:00:00.000Z'); // 17:00 WIB -> 00:00 WIB berikutnya
  assert.equal(at('2026-12-01T16:59:59Z'), '2026-12-01T17:00:00.000Z');
  assert.equal(at('2026-12-01T17:00:00Z'), '2026-12-02T05:00:00.000Z'); // tepat di slot: ambil yang berikutnya
  assert.equal(at('2026-12-01T17:30:00Z'), '2026-12-02T05:00:00.000Z'); // melewati tengah malam UTC
  assert.equal(at('2026-12-02T04:59:00Z'), '2026-12-02T05:00:00.000Z'); // 11:59 WIB -> 12:00 WIB
});
