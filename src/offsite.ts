// Penyimpanan off-site backup:
// - R2 (S3-compatible) untuk file backup terenkripsi. Ditandatangani SigV4 manual (tanpa SDK, sesuai CLAUDE.md §2).
// - D1 untuk indeks informasi backup (pemilik, project, waktu, ukuran, kunci R2). Bukan sumber kebenaran:
//   status dan retensi tetap di portal_backups (pg_portal).
// Token dan kunci tidak pernah ditulis ke log atau pesan error.
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { config, type OffsiteConfig } from './config.js';

const REGION = 'auto';
const SERVICE = 's3';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const TIMEOUT_MS = 60_000;

export function offsiteConfig(): OffsiteConfig {
  if (!config.offsite) throw new Error('penyimpanan off-site belum dikonfigurasi');
  return config.offsite;
}

export function offsiteReady(): boolean {
  return config.offsite !== null;
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

// Kunci penandatangan SigV4 (diekspor untuk tes dengan vektor resmi AWS).
export function signingKey(secret: string, date: string, region: string, service: string): Buffer {
  const kDate = hmac(`AWS4${secret}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function encodeRfc3986(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// Membuat header Authorization untuk permintaan S3 (path-style, host <account>.r2.cloudflarestorage.com).
export function signS3Request(args: {
  method: string;
  path: string; // sudah ter-encode, mis. /bucket/slug/file.dump.enc
  host: string;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  amzDate: string; // YYYYMMDDTHHMMSSZ
}): string {
  const dateStamp = args.amzDate.slice(0, 8);
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalHeaders = `host:${args.host}\nx-amz-content-sha256:${args.payloadHash}\nx-amz-date:${args.amzDate}\n`;
  const canonicalRequest = [args.method, args.path, '', canonicalHeaders, signedHeaders, args.payloadHash].join('\n');
  const scope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', args.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(args.secretAccessKey, dateStamp, REGION, SERVICE))
    .update(stringToSign)
    .digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${args.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

function amzNow(): string {
  return new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
}

function r2Target(key: string): { path: string; host: string; url: string } {
  const o = offsiteConfig();
  const path = `/${encodeRfc3986(o.r2Bucket)}/${key.split('/').map(encodeRfc3986).join('/')}`;
  const host = `${o.accountId}.r2.cloudflarestorage.com`;
  return { path, host, url: `https://${host}${path}` };
}

// Unggah file (sudah terenkripsi) ke R2. Hash payload dihitung dulu supaya bisa ditandatangani.
export async function r2UploadFile(key: string, file: string): Promise<void> {
  const o = offsiteConfig();
  const { size } = await fs.stat(file);
  const payloadHash = await sha256File(file);
  const target = r2Target(key);
  const amzDate = amzNow();
  const res = await fetch(target.url, {
    method: 'PUT',
    headers: {
      'content-length': String(size),
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      authorization: signS3Request({
        method: 'PUT',
        path: target.path,
        host: target.host,
        payloadHash,
        accessKeyId: o.r2AccessKeyId,
        secretAccessKey: o.r2SecretAccessKey,
        amzDate,
      }),
    },
    body: Readable.toWeb(createReadStream(file)) as unknown as ReadableStream,
    duplex: 'half',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  } as RequestInit);
  if (!res.ok) throw new Error(`R2 PUT ${res.status}`);
}

// Hapus objek R2. 404 dianggap sudah terhapus.
export async function r2Delete(key: string): Promise<void> {
  const o = offsiteConfig();
  const target = r2Target(key);
  const amzDate = amzNow();
  const res = await fetch(target.url, {
    method: 'DELETE',
    headers: {
      'x-amz-content-sha256': EMPTY_SHA256,
      'x-amz-date': amzDate,
      authorization: signS3Request({
        method: 'DELETE',
        path: target.path,
        host: target.host,
        payloadHash: EMPTY_SHA256,
        accessKeyId: o.r2AccessKeyId,
        secretAccessKey: o.r2SecretAccessKey,
        amzDate,
      }),
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok && res.status !== 404) throw new Error(`R2 DELETE ${res.status}`);
}

export async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// ---- D1 (REST API) ----

async function d1Query(sql: string, params: unknown[] = []): Promise<void> {
  const o = offsiteConfig();
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(o.accountId)}/d1/database/${encodeURIComponent(o.d1DatabaseId)}/query`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${o.apiToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sql, params }),
    signal: AbortSignal.timeout(15_000),
  });
  let json: { success?: boolean } = {};
  try {
    json = (await res.json()) as { success?: boolean };
  } catch {
    // Bukan JSON: dianggap gagal di bawah.
  }
  if (!res.ok || json.success !== true) throw new Error(`D1 query ${res.status}`);
}

export async function ensureD1Schema(): Promise<void> {
  await d1Query(`
    CREATE TABLE IF NOT EXISTS backup_index (
      r2_key         TEXT PRIMARY KEY,
      owner_username TEXT,
      project_slug   TEXT NOT NULL,
      db_name        TEXT,
      trigger        TEXT NOT NULL,
      size_bytes     INTEGER,
      sha256         TEXT,
      created_at     TEXT NOT NULL
    )
  `);
  await d1Query('CREATE INDEX IF NOT EXISTS backup_index_project_idx ON backup_index (project_slug, created_at)');
}

export interface BackupIndexRow {
  r2Key: string;
  ownerUsername: string | null;
  projectSlug: string;
  dbName: string;
  trigger: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
}

export async function d1IndexUpsert(row: BackupIndexRow): Promise<void> {
  await d1Query(
    `INSERT INTO backup_index (r2_key, owner_username, project_slug, db_name, trigger, size_bytes, sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(r2_key) DO UPDATE SET size_bytes = excluded.size_bytes, sha256 = excluded.sha256`,
    [row.r2Key, row.ownerUsername, row.projectSlug, row.dbName, row.trigger, row.sizeBytes, row.sha256, row.createdAt],
  );
}

export async function d1IndexDelete(r2Key: string): Promise<void> {
  await d1Query('DELETE FROM backup_index WHERE r2_key = ?', [r2Key]);
}
