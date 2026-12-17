// Klien Garage (object storage S3-compatible yang dijalankan sendiri).
// - Admin API (HTTP, Bearer token): membuat dan menghapus bucket, key, dan izin akses.
// - S3 API: operasi objek (PUT, GET, DELETE, LIST), path-style, ditandatangani SigV4 manual (tanpa SDK, sesuai CLAUDE.md §2).
// Token admin dan secret key tidak pernah ditulis ke log atau pesan error.
import crypto from 'node:crypto';
import { config, type GarageConfig } from './config.js';
import { PortalError } from './db.js';

const SERVICE = 's3';
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const TIMEOUT_MS = 60_000;
const ADMIN_TIMEOUT_MS = 15_000;

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

export function garageReady(): boolean {
  return config.garage !== null;
}

export function garageConfig(): GarageConfig {
  if (!config.garage) throw new PortalError(503, 'Penyimpanan file belum dikonfigurasi di server.');
  return config.garage;
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

// Kunci penandatangan SigV4 untuk service s3.
export function signingKey(secret: string, date: string, region: string): Buffer {
  const kDate = hmac(`AWS4${secret}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, SERVICE);
  return hmac(kService, 'aws4_request');
}

export function amzDateNow(now = new Date()): string {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, '');
}

// Tanda tangan SigV4 untuk request S3. canonicalQuery sudah dalam bentuk terurut dan ter-encode.
export function signRequest(args: {
  method: string;
  canonicalPath: string;
  canonicalQuery: string;
  host: string;
  payloadHash: string;
  amzDate: string;
  region: string;
  contentType?: string;
  creds: S3Credentials;
}): string {
  const dateStamp = args.amzDate.slice(0, 8);
  const headers: Array<[string, string]> = [
    ...(args.contentType ? [['content-type', args.contentType] as [string, string]] : []),
    ['host', args.host],
    ['x-amz-content-sha256', args.payloadHash],
    ['x-amz-date', args.amzDate],
  ];
  const signedHeaders = headers.map(([k]) => k).join(';');
  const canonicalHeaders = headers.map(([k, v]) => `${k}:${v}\n`).join('');
  const canonicalRequest = [
    args.method,
    args.canonicalPath,
    args.canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    args.payloadHash,
  ].join('\n');
  const scope = `${dateStamp}/${args.region}/${SERVICE}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', args.amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signature = crypto
    .createHmac('sha256', signingKey(args.creds.secretAccessKey, dateStamp, args.region))
    .update(stringToSign)
    .digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${args.creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

// Path objek: /<bucket>/<key ter-encode per segmen>. Kunci tidak pernah dirangkai tanpa encode.
function objectPath(bucket: string, key?: string): string {
  const base = `/${encodeRfc3986(bucket)}`;
  return key === undefined ? base : `${base}/${key.split('/').map(encodeRfc3986).join('/')}`;
}

function canonicalQueryOf(query: Record<string, string>): string {
  return Object.keys(query)
    .sort()
    .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(query[k])}`)
    .join('&');
}

interface S3Call {
  method: 'GET' | 'PUT' | 'DELETE';
  bucket: string;
  key?: string;
  query?: Record<string, string>;
  body?: Buffer;
  contentType?: string;
  creds: S3Credentials;
}

async function s3Call(call: S3Call): Promise<Response> {
  const g = garageConfig();
  const endpoint = new URL(g.s3Endpoint);
  const canonicalPath = `${endpoint.pathname.replace(/\/$/, '')}${objectPath(call.bucket, call.key)}`;
  const canonicalQuery = call.query ? canonicalQueryOf(call.query) : '';
  const payloadHash = call.body ? sha256Hex(call.body) : EMPTY_SHA256;
  const amzDate = amzDateNow();
  const authorization = signRequest({
    method: call.method,
    canonicalPath,
    canonicalQuery,
    host: endpoint.host,
    payloadHash,
    amzDate,
    region: g.region,
    contentType: call.contentType,
    creds: call.creds,
  });
  const url = `${endpoint.origin}${canonicalPath}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  const headers: Record<string, string> = {
    authorization,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (call.contentType) headers['content-type'] = call.contentType;
  return fetch(url, {
    method: call.method,
    headers,
    body: call.body ? new Uint8Array(call.body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

// Operasi objek. Status non-2xx dilaporkan sebagai Error generik (status saja, tanpa isi respons).
export async function s3Put(creds: S3Credentials, bucket: string, key: string, body: Buffer, contentType: string): Promise<void> {
  const res = await s3Call({ method: 'PUT', bucket, key, body, contentType, creds });
  await res.body?.cancel();
  if (!res.ok) throw new Error(`Garage PUT ${res.status}`);
}

// Mengembalikan respons mentah (body stream). Pemanggil wajib menutup body bila tidak dipakai.
export async function s3Get(creds: S3Credentials, bucket: string, key: string): Promise<Response> {
  const res = await s3Call({ method: 'GET', bucket, key, creds });
  if (res.status === 404) {
    await res.body?.cancel();
    return res;
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Garage GET ${res.status}`);
  }
  return res;
}

// 404 dianggap sudah terhapus.
export async function s3Delete(creds: S3Credentials, bucket: string, key: string): Promise<void> {
  const res = await s3Call({ method: 'DELETE', bucket, key, creds });
  await res.body?.cancel();
  if (!res.ok && res.status !== 404) throw new Error(`Garage DELETE ${res.status}`);
}

export interface S3ListEntry {
  key: string;
  size: number;
}

export interface S3ListPage {
  entries: S3ListEntry[];
  nextToken: string | null;
}

// Parser kecil untuk respons ListObjectsV2 (XML). Hanya mengambil Key, Size, dan penanda halaman.
export function parseListObjectsXml(xml: string): S3ListPage {
  const entries: S3ListEntry[] = [];
  const contents = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) ?? [];
  for (const block of contents) {
    const key = decodeXml(block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] ?? '');
    const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] ?? 0);
    if (key) entries.push({ key, size });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(xml);
  const token = decodeXml(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? '');
  return { entries, nextToken: truncated && token ? token : null };
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export async function s3ListPage(creds: S3Credentials, bucket: string, continuationToken?: string): Promise<S3ListPage> {
  const query: Record<string, string> = { 'list-type': '2', 'max-keys': '1000' };
  if (continuationToken) query['continuation-token'] = continuationToken;
  const res = await s3Call({ method: 'GET', bucket, query, creds });
  const text = await res.text();
  if (!res.ok) throw new Error(`Garage LIST ${res.status}`);
  return parseListObjectsXml(text);
}

// Kosongkan bucket (dipakai saat project dihapus). Bucket Garage tidak bisa dihapus bila masih berisi objek.
// Setiap putaran menghapus halaman pertama yang tersisa, lalu membaca ulang dari awal sampai kosong.
export async function s3EmptyBucket(creds: S3Credentials, bucket: string): Promise<void> {
  for (;;) {
    const page = await s3ListPage(creds, bucket);
    if (page.entries.length === 0) return;
    for (const entry of page.entries) await s3Delete(creds, bucket, entry.key);
  }
}

// Admin API. Semua operasi memakai POST (sesuai dokumentasi Garage v2). Parameter id dikirim sebagai query.
export async function garageAdmin<T = unknown>(
  operation: string,
  body?: Record<string, unknown>,
  query?: Record<string, string>,
): Promise<T | null> {
  const g = garageConfig();
  const url = new URL(`/v2/${operation}`, g.adminUrl);
  if (query) for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${g.adminToken}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Garage admin ${operation} ${res.status}`);
  return text ? (JSON.parse(text) as T) : null;
}
