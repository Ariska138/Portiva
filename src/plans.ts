// Paket storage per project. Batas storage project = paket, dan tarif per jam mengikuti paket (TARIFF_PER_HOUR).
import { DEFAULT_PLAN_BYTES, PortalError } from './db.js';
import { TARIFF_PER_HOUR } from './expenses.js';

export { DEFAULT_PLAN_BYTES };

export const PLAN_OPTIONS: number[] = TARIFF_PER_HOUR.map((t) => t.bytes);

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${+(n / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

// Nilai kosong memakai paket default. Selain paket yang tersedia ditolak.
export function parsePlan(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_PLAN_BYTES;
  const n = Number(value);
  if (!PLAN_OPTIONS.includes(n)) {
    throw new PortalError(400, 'Paket tidak tersedia. Pilih 50 MB, 125 MB, 256 MB, 512 MB, atau 1 GB.');
  }
  return n;
}
