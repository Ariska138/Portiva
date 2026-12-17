// Gambar QRIS statis untuk pembayaran top-up. Diunggah developer, lalu ditampilkan ke user yang sudah masuk.
// Disimpan di database registry (pg_portal) supaya ikut backup database portal dan tidak perlu path file.
import { meta, PortalError } from './db.js';

export const QRIS_MAX_BYTES = 2 * 1024 * 1024;
export const QRIS_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type QrisMime = (typeof QRIS_TYPES)[number];

export interface QrisRow {
  mime: QrisMime;
  data: Buffer;
  updated_at: Date;
}

export async function ensureQrisSchema(): Promise<void> {
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_settings (
      key        text PRIMARY KEY,
      mime       text NOT NULL,
      data       bytea NOT NULL,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
}

// Memeriksa isi file (tanda awal), bukan hanya header Content-Type.
export function detectImageType(buf: Buffer): QrisMime | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

export async function saveQris(buf: Buffer, declaredType: string, actor: string): Promise<{ mime: QrisMime; updatedAt: string }> {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new PortalError(400, 'Berkas gambar kosong.');
  if (buf.length > QRIS_MAX_BYTES) throw new PortalError(413, 'Ukuran gambar maksimal 2 MB.');
  const type = detectImageType(buf);
  if (!type || type !== declaredType) throw new PortalError(400, 'Format gambar harus PNG, JPG, atau WEBP.');
  await meta.query(
    `INSERT INTO portal_settings (key, mime, data, updated_by, updated_at)
     VALUES ('qris', $1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data,
       updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [type, buf, actor],
  );
  return { mime: type, updatedAt: new Date().toISOString() };
}

export async function getQris(): Promise<QrisRow | null> {
  const { rows } = await meta.query("SELECT mime, data, updated_at FROM portal_settings WHERE key = 'qris'");
  return rows[0] ?? null;
}

export async function qrisStatus(): Promise<{ available: boolean; updatedAt: Date | null }> {
  const { rows } = await meta.query("SELECT updated_at FROM portal_settings WHERE key = 'qris'");
  return { available: rows.length > 0, updatedAt: rows[0]?.updated_at ?? null };
}
