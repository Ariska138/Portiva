import { ApiError } from './api';

// Pesan error yang aman ditampilkan ke pengguna. Detail teknis hanya ada di log server.
export function messageOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Terjadi kesalahan. Coba lagi.';
}

// Alasan penolakan akses dari server (403 requireAuth): status akun atau "not_registered".
export type AccessCode = 'waiting' | 'suspended' | 'blocked' | 'not_registered';

const ACCESS_CODES: readonly string[] = ['waiting', 'suspended', 'blocked', 'not_registered'];

// Null jika error bukan penolakan akses (mis. 500, jaringan, atau 403 dari endpoint developer).
export function accessCodeOf(err: unknown): AccessCode | null {
  if (!(err instanceof ApiError) || err.status !== 403) return null;
  const data = err.data;
  if (data && typeof data === 'object' && 'code' in data && typeof data.code === 'string') {
    return ACCESS_CODES.includes(data.code) ? (data.code as AccessCode) : null;
  }
  return null;
}
