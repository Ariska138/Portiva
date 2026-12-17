// Tes unit penyimpanan file (tanpa database dan tanpa Garage). Alur end-to-end dengan Garage sungguhan
// dan Postgres dev dijalankan manual (lihat CLAUDE.md §9).
import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  amzDateNow, encodeRfc3986, parseListObjectsXml, signRequest, signingKey,
} from '../src/garage.js';
import {
  assertWithinQuota, bucketNameFor, hashStorageToken, isActiveContent, keyFromPathname, parseStorageExpiryDays,
  parseStorageScope, sanitizeContentType, validateObjectKey,
} from '../src/storage.js';

test('nama bucket Garage valid untuk slug dengan underscore', () => {
  assert.equal(bucketNameFor('sfa_sandbox'), 'pgp-sfa-sandbox');
  assert.match(bucketNameFor('dvlup'), /^[a-z0-9][a-z0-9-]{2,61}[a-z0-9]$/);
});

test('kunci objek: segmen valid diterima, segmen berbahaya ditolak', () => {
  assert.equal(validateObjectKey('foto/2026/a.png'), 'foto/2026/a.png');
  for (const bad of ['', '/a', 'a/', 'a//b', 'a/../b', './a', 'a\\b', 'a\nb', 'x'.repeat(513)]) {
    assert.throws(() => validateObjectKey(bad), /Nama file|maksimal/, `harus ditolak: ${JSON.stringify(bad)}`);
  }
});

test('keyFromPathname mendekode per segmen dan menolak path traversal yang di-encode', () => {
  assert.equal(keyFromPathname('/api/databases/p/storage/objects/a%20b/c.txt', '/storage/objects/'), 'a b/c.txt');
  assert.throws(() => keyFromPathname('/x/storage/objects/..%2Fsecret', '/storage/objects/'), /Nama file/);
  assert.throws(() => keyFromPathname('/x/storage/objects/%E0%A4%A', '/storage/objects/'), /Nama file/);
});

test('tipe konten: hanya type/subtype yang valid, selain itu octet-stream', () => {
  assert.equal(sanitizeContentType('image/PNG; charset=binary'), 'image/png');
  assert.equal(sanitizeContentType('text/plain'), 'text/plain');
  assert.equal(sanitizeContentType('bukan tipe'), 'application/octet-stream');
  assert.equal(sanitizeContentType(undefined), 'application/octet-stream');
  assert.equal(sanitizeContentType('a/b\r\nX-Evil: 1'), 'application/octet-stream');
});

test('konten aktif (html, svg, xml, js) dipaksa diunduh, gambar dan teks tidak', () => {
  for (const t of ['text/html', 'image/svg+xml', 'application/xml', 'text/javascript']) {
    assert.equal(isActiveContent(t), true, t);
  }
  for (const t of ['image/png', 'text/plain', 'application/pdf', 'application/json']) {
    assert.equal(isActiveContent(t), false, t);
  }
});

test('kuota: perubahan yang melewati paket ditolak, penimpaan dihitung selisihnya', () => {
  const plan = 50 * 1024 * 1024;
  assert.doesNotThrow(() => assertWithinQuota({ usedBytes: 40, replacedBytes: 0, newBytes: 10, planBytes: 50 }));
  assert.throws(() => assertWithinQuota({ usedBytes: 45, replacedBytes: 0, newBytes: 10, planBytes: 50 }), /Kuota storage/);
  // Menimpa file 20 byte dengan 25 byte: pemakaian naik 5 byte saja.
  assert.doesNotThrow(() => assertWithinQuota({ usedBytes: 45, replacedBytes: 20, newBytes: 25, planBytes: 50 }));
  assert.doesNotThrow(() => assertWithinQuota({ usedBytes: plan, replacedBytes: plan, newBytes: plan, planBytes: plan }));
});

test('scope dan masa berlaku token storage', () => {
  assert.equal(parseStorageScope(undefined), 'read');
  assert.equal(parseStorageScope('read_write'), 'read_write');
  assert.throws(() => parseStorageScope('migrate'), /Scope tidak dikenal/);
  assert.equal(parseStorageExpiryDays(undefined), 90);
  assert.equal(parseStorageExpiryDays(365), 365);
  assert.throws(() => parseStorageExpiryDays(0), /hari/);
  assert.throws(() => parseStorageExpiryDays(366), /hari/);
  assert.throws(() => parseStorageExpiryDays('abc'), /hari/);
});

test('hash token storage stabil dan tidak sama dengan token mentah', () => {
  const token = 'pgp_st_contoh';
  assert.equal(hashStorageToken(token), hashStorageToken(token));
  assert.notEqual(hashStorageToken(token), token);
  assert.match(hashStorageToken(token), /^[0-9a-f]{64}$/);
});

test('encode RFC 3986 mengikuti SigV4 (karakter !\'()* juga di-encode)', () => {
  assert.equal(encodeRfc3986("a b!'()*~"), 'a%20b%21%27%28%29%2A~');
});

test('signingKey dan signRequest menghasilkan tanda tangan yang deterministik', () => {
  const creds = { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret-test' };
  const args = {
    method: 'GET',
    canonicalPath: '/pgp-demo/a.txt',
    canonicalQuery: 'list-type=2',
    host: '127.0.0.1:3900',
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    amzDate: '20260101T000000Z',
    region: 'garage',
    creds,
  };
  const a = signRequest(args);
  assert.equal(a, signRequest(args));
  assert.match(a, /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/20260101\/garage\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  // Ubah sedikit saja (mis. path) dan tanda tangan berubah.
  assert.notEqual(a, signRequest({ ...args, canonicalPath: '/pgp-demo/b.txt' }));
  assert.equal(signingKey('s', '20260101', 'garage').length, 32);
  assert.match(amzDateNow(new Date('2026-01-02T03:04:05.678Z')), /^20260102T030405Z$/);
});

test('parser ListObjectsV2 mengambil key, ukuran, dan penanda halaman berikutnya', () => {
  const xml = `<?xml version="1.0"?><ListBucketResult>
    <IsTruncated>true</IsTruncated>
    <NextContinuationToken>tok&amp;1</NextContinuationToken>
    <Contents><Key>a&amp;b.txt</Key><Size>12</Size></Contents>
    <Contents><Key>c.png</Key><Size>3</Size></Contents>
  </ListBucketResult>`;
  const page = parseListObjectsXml(xml);
  assert.deepEqual(page.entries, [{ key: 'a&b.txt', size: 12 }, { key: 'c.png', size: 3 }]);
  assert.equal(page.nextToken, 'tok&1');
  const last = parseListObjectsXml('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
  assert.deepEqual(last, { entries: [], nextToken: null });
});
