import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { Readable, pipeline } from 'node:stream';
import { promisify } from 'node:util';
import { config } from './config.js';

const pipelineAsync = promisify(pipeline);

// Enkripsi file backup (dump) sebelum disimpan lokal dan dikirim ke R2.
// Kunci turunan dari PORTAL_SECRET_KEY lewat HKDF (info terpisah dari enkripsi password).
// Format file: MAGIC (6 byte) | IV (12 byte) | ciphertext | tag GCM (16 byte, di akhir).
const BACKUP_MAGIC = Buffer.from('PGPBK1');
const BACKUP_IV_LEN = 12;
const BACKUP_TAG_LEN = 16;

// Enkripsi password project agar bisa ditampilkan ulang oleh pengguna portal.
// AES-256-GCM dengan IV acak per nilai. Format: v1.<iv>.<tag>.<cipher>  (semua base64url)

const KEY = Buffer.from(config.secretKey, 'base64');
if (KEY.length !== 32) {
  throw new Error('PORTAL_SECRET_KEY harus 32 byte dalam base64 (openssl rand -base64 32)');
}

export function encryptSecret(plain: string | number): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
}

export function decryptSecret(payload: string): string {
  const [version, ivB64, tagB64, encB64] = String(payload).split('.');
  if (version !== 'v1' || !ivB64 || !tagB64 || !encB64) throw new Error('format secret tidak dikenal');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB64, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encB64, 'base64url')), decipher.final()]).toString('utf8');
}

function backupKey(): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', KEY, Buffer.alloc(0), 'pg-portal:backup:v1', 32));
}

// Enkripsi aliran data (mis. stdout pg_dump) langsung ke file tujuan. Tidak ada plaintext di disk.
export async function encryptStreamToFile(source: AsyncIterable<Buffer>, dest: string): Promise<void> {
  const iv = crypto.randomBytes(BACKUP_IV_LEN);
  const cipher = crypto.createCipheriv('aes-256-gcm', backupKey(), iv);
  async function* chunks() {
    yield Buffer.concat([BACKUP_MAGIC, iv]);
    for await (const chunk of source) {
      const out = cipher.update(chunk);
      if (out.length) yield out;
    }
    yield cipher.final();
    yield cipher.getAuthTag();
  }
  await pipelineAsync(Readable.from(chunks()), createWriteStream(dest, { mode: 0o600 }));
}

// Membuka file backup terenkripsi sebagai aliran plaintext (dump custom pg_dump).
// Tag GCM dibaca di awal dan diperiksa saat aliran habis. Tag tidak cocok = error di akhir aliran.
export async function openBackupStream(src: string): Promise<AsyncIterable<Buffer>> {
  const { size } = await fs.stat(src);
  const header = Buffer.alloc(BACKUP_MAGIC.length + BACKUP_IV_LEN);
  const tag = Buffer.alloc(BACKUP_TAG_LEN);
  const fh = await fs.open(src, 'r');
  try {
    await fh.read(header, 0, header.length, 0);
    await fh.read(tag, 0, BACKUP_TAG_LEN, size - BACKUP_TAG_LEN);
  } finally {
    await fh.close();
  }
  if (!header.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new Error('bukan file backup portal');
  const iv = header.subarray(BACKUP_MAGIC.length);
  const decipher = crypto.createDecipheriv('aes-256-gcm', backupKey(), iv);
  decipher.setAuthTag(tag);
  const body = createReadStream(src, { start: header.length, end: size - BACKUP_TAG_LEN - 1 });
  async function* plain() {
    for await (const chunk of body) {
      const out = decipher.update(chunk);
      if (out.length) yield out;
    }
    yield decipher.final();
  }
  return plain();
}

// Dekripsi file backup portal ke file lain. Gagal bila tag tidak cocok.
export async function decryptBackupFile(src: string, dest: string): Promise<void> {
  const plain = await openBackupStream(src);
  await pipelineAsync(Readable.from(plain), createWriteStream(dest, { mode: 0o600 }));
}
