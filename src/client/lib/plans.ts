// Paket storage per project untuk tampilan. Angka harus sama dengan TARIFF_PER_HOUR di src/expenses.ts.
const MB = 1024 * 1024;

export const PLAN_OPTIONS = [
  { bytes: 50 * MB, label: '50 MB', rate: 7 },
  { bytes: 125 * MB, label: '125 MB', rate: 35 },
  { bytes: 256 * MB, label: '256 MB', rate: 69 },
  { bytes: 512 * MB, label: '512 MB', rate: 139 },
  { bytes: 1024 * MB, label: '1 GB', rate: 278 },
] as const;

export const DEFAULT_PLAN_BYTES = 256 * MB;

export const PROJECT_STATUS_LABEL: Record<string, string> = {
  active: 'Aktif',
  paused: 'Dijeda',
  over_quota: 'Kuota penuh',
  over_traffic: 'Traffic habis',
  no_balance: 'Saldo habis',
};
