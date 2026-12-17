// DTO respons API yang dipakai frontend. Bentuk mengikuti JSON yang dikirim route (camelCase,
// kecuali beberapa field angka ringkasan yang sudah snake_case di server, mis. success_24h).
// Tipe ini hanya dokumentasi kontrak: server tidak memvalidasinya saat runtime.
import type { Role, UserStatus } from './types.js';

export type Level = 'ok' | 'warning' | 'critical';
export type Managed = 'created' | 'imported';

export interface MonitorAlert {
  level: Level;
  text: string;
}

export interface Monitor {
  cpu: { percent: number };
  memory: { percent: number; used: number; total: number; swap?: { percent: number } };
  disk: { percent?: number; used?: number; total?: number; mount?: string; error?: string };
  host: { hostname: string; cpus: number; loadavg: number[]; uptimeSeconds: number };
  postgres: {
    ok: boolean;
    version?: string;
    connections?: number;
    max_connections?: number;
    latencyMs: number;
    error?: string;
  };
  http: { url: string; ok: boolean; status?: number; latencyMs: number; error?: string }[];
  alerts: MonitorAlert[];
}

export interface MonitorPoint {
  cpu: number | null;
  ram: number | null;
  disk: number | null;
}

export interface Summary {
  projects: number;
  success_24h: number;
  failed_24h: number;
  blocked_24h: number;
}

export interface ProjectListItem {
  slug: string;
  database: string;
  role: string;
  managed: Managed;
  exists: boolean;
  sizeBytes: number | string | null;
  createdAt: string;
  note: string;
  status: ProjectStatus;
  planBytes: number;
  pausedAt: string | null;
}

export type ProjectStatus = 'active' | 'over_quota' | 'over_traffic' | 'no_balance' | 'paused';

export interface ProjectDetail {
  slug: string;
  database: string;
  role: string;
  managed: Managed;
  exists: boolean;
  ownerRole: string | null;
  host: string;
  port: number;
  sslmode: string;
  hasPassword: boolean;
  hasAccessRoles: boolean;
  sizeBytes: number | string | null;
  createdAt: string;
  passwordRotatedAt: string | null;
  note: string;
  status: ProjectStatus;
  planBytes: number;
  pausedAt: string | null;
  owner: string | null;
}

// Hasil create/import project. Password tidak pernah ikut di sini.
export interface ProjectCreated {
  slug: string;
  user: string;
  database: string;
  host: string;
  port: number;
  sslmode: string;
}

export interface ConnInfo {
  user: string;
  database: string;
  host: string;
  port: number;
  sslmode: string;
  hasPassword: boolean;
}

export interface ConnReveal {
  server: { connectionString: string };
  local: { connectionString: string };
}

export interface LogRow {
  createdAt: string;
  level: 'info' | 'warn' | 'error';
  action: string;
  message: string;
  actor: string | null;
}

export interface AccessRule {
  id: number;
  cidr: string;
  label: string | null;
}

export interface Attempt {
  ts: string;
  result: 'allowed' | 'blocked';
  ip: string | null;
  user: string | null;
  registered: boolean;
  reason: string | null;
}

export interface AttemptsResponse {
  available: boolean;
  note?: string;
  items: Attempt[];
}

export interface BackupRow {
  id: number;
  createdAt: string;
  trigger: 'schedule' | 'manual';
  sizeBytes: number | null;
  status: 'ok' | 'failed';
  // true bila file sudah diunggah ke R2 (penyimpanan off-site).
  remote: boolean;
  error: string | null;
}

export interface BackupState {
  // false = R2 belum dikonfigurasi di server; backup dan jadwal tidak bisa dijalankan.
  offsiteReady: boolean;
  schedule: {
    enabled: boolean;
    retentionDays: number;
    nextRunAt: string | null;
    lastRunAt: string | null;
    lastStatus: 'ok' | 'failed' | null;
  };
  backups: BackupRow[];
}

export interface SqlResult {
  command?: string;
  rowCount?: number;
  durationMs: number;
  truncated?: boolean;
  fields: string[];
  rows: Record<string, unknown>[];
}

export interface TableSummary {
  name: string;
  // Perkiraan dari statistik PostgreSQL. Null = belum pernah di-ANALYZE (belum diketahui).
  estimatedRows: number | null;
  columnCount: number;
  sizeBytes: number;
  editable: boolean;
}

export interface ColumnInfo {
  name: string;
  type: string;
  notnull: boolean;
  hasDefault: boolean;
}

export interface RowsPage {
  columns: ColumnInfo[];
  pk: string[];
  editable: boolean;
  rows: Record<string, unknown>[];
  total: number;
  limit: number;
}

export interface SaldoEntry {
  createdAt: string;
  kind: 'token' | 'adjust' | 'charge' | 'topup';
  amount: number;
  balanceAfter: number;
  note: string | null;
}

export interface SaldoState {
  balance: number;
  entries: SaldoEntry[];
  billing: SaldoBilling;
}

export type TopupStatus = 'pending' | 'paid' | 'expired' | 'cancelled';

export type PaymentMethod = 'manual' | 'midtrans';

// Metode pembayaran top-up yang aktif. clientKey dan scriptUrl hanya terisi jika Midtrans siap.
export interface PaymentSettings {
  method: PaymentMethod;
  midtransReady: boolean;
  clientKey: string;
  scriptUrl: string;
}

export interface Topup {
  id: number;
  status: TopupStatus;
  provider: PaymentMethod;
  baseAmount: number;
  payableAmount: number;
  // null untuk top-up Midtrans (tanpa kode unik).
  uniqueCode: number | null;
  // Rekening tujuan saat permintaan dibuat (manual). null untuk Midtrans.
  bankInfo: string | null;
  expiresAt: string;
  paidAt: string | null;
  createdAt: string;
}

export interface PendingTopup extends Topup {
  username: string;
}

export interface TopupAccount {
  id: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
}

export interface TopupBank {
  configured: boolean;
  accounts: TopupAccount[];
}

export interface SaldoAccount {
  username: string;
  role: Role;
  balance: number;
}

export interface UserRow {
  username: string;
  email: string | null;
  role: Role;
  status: UserStatus;
  quotaBytes: number;
  maxProjects: number;
  balance: number;
  createdAt: string;
  statusChangedAt: string | null;
  statusChangedBy: string | null;
}

export interface UsersResponse {
  total: number;
  counts: Record<UserStatus, number>;
  items: UserRow[];
}

export type SaldoTokenStatus = 'active' | 'used' | 'expired' | 'disabled';

export interface SaldoToken {
  id: number;
  amount: number;
  note: string | null;
  createdBy: string;
  createdAt: string;
  maxUses: number;
  uses: number;
  expiresAt: string | null;
  disabledAt: string | null;
  disabledBy: string | null;
  status: SaldoTokenStatus;
  hasCode: boolean;
  revealedBy: string | null;
  revealedAt: string | null;
  redeemedBy: string | null;
  redeemedAt: string | null;
}

export interface SaldoRedemption {
  username: string;
  amount: number;
  redeemedAt: string;
}

export interface SaldoBilling {
  // Tarif per project (mengikuti paketnya). paused = dijeda, tidak ditagih.
  projects: { slug: string; planBytes: number; hourlyRate: number; paused: boolean }[];
  projectCount: number;
  pausedCount: number;
  hourlyCost: number;
  hoursLeft: number | null;
}

export interface Activity {
  createdAt: string;
  event: string;
  username: string | null;
  success: boolean;
  ip: string | null;
  browser: string | null;
  os: string | null;
  device: string | null;
  reason: string | null;
  userAgent: string | null;
}

export interface ExpenseRow {
  id: number;
  name: string;
  category: 'vps' | 'domain' | 'lainnya';
  amount: number;
  currency: 'IDR' | 'USD';
  taxPct: number;
  period: 'year' | 'month' | 'once';
  onceIdr: number;
  annualIdr: number;
}

export interface ExpensesState {
  items: ExpenseRow[];
  totals: { annualIdr: number; monthlyIdr: number; onceIdr: number };
  breakEven: { label: string; rate: number; revenuePerProjectMonthly: number; projectsNeeded: number }[];
  assumptions: { hoursPerMonth: number };
}

export interface QrisStatus {
  available: boolean;
  updatedAt: string | null;
}

export interface McpToken {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface SshKeyItem {
  id: number;
  username: string;
  label: string;
  keyType: string;
  fingerprint: string;
  addedBy: string | null;
  // Project yang di-scope untuk pengelolaan. null = semua project.
  projectSlug: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface McpTokenCreated extends McpToken {
  token: string;
}

// Dashboard user biasa (GET /api/dashboard/me).
export interface UserDashboardProject {
  slug: string;
  dbName: string;
  status: ProjectStatus;
  sizeBytes: number;
  planBytes: number;
  createdAt: string;
  lastBackupAt: string | null;
  // null = daftar tabel tidak bisa dibaca (mis. project dibekukan).
  tableCount: number | null;
  estimatedRows: number | null;
  tables: { name: string; editable: boolean }[];
}

export interface UserDashboard {
  account: { username: string; balance: number; maxProjects: number };
  quota: { storageUsed: number; storageLimit: number; trafficUsed: number; trafficLimit: number; trafficPeriod: string };
  projects: { total: number; active: number; items: UserDashboardProject[] };
  activity: { slug: string; createdAt: string; level: 'info' | 'warn' | 'error'; action: string; message: string }[];
}

// Keuangan (GET /api/finance). Semua nilai dalam rupiah.
export interface FinanceMonth {
  month: number;
  topupIncome: number;
  manualIncome: number;
  usageIncome: number;
  income: number;
  expense: number;
  net: number;
  cumulative: number;
}

export interface FinanceItem {
  kind: 'topup' | 'manual';
  id: number;
  date: string;
  label: string;
  amount: number;
  note: string;
}

export interface FinanceState {
  year: number;
  years: number[];
  months: FinanceMonth[];
  totals: { income: number; expense: number; net: number };
  items: FinanceItem[];
}

// Backup sistem penuh (hanya developer): satu baris per run.
export interface SystemBackupRow {
  id: number;
  createdAt: string;
  finishedAt: string | null;
  trigger: 'manual' | 'schedule';
  actor: string | null;
  status: 'running' | 'ok' | 'failed';
  sizeBytes: number | null;
  fileCount: number;
  error: string | null;
}

// Token API project (jalur /query di subdomain). Token asli hanya ada di ProjectApiTokenCreated, sekali.
export interface ProjectApiToken {
  id: number;
  name: string;
  prefix: string;
  scope: 'read' | 'read_write' | 'migrate';
  tables: string[] | null;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

export interface ProjectApiTokenList {
  baseUrl: string;
  items: ProjectApiToken[];
}

export interface ProjectApiTokenCreated extends ProjectApiToken {
  token: string;
}

// Penyimpanan file per project (lihat CLAUDE.md §4.36).
export type StorageVisibility = 'public' | 'private';

export interface StorageTokenItem {
  id: number;
  name: string;
  prefix: string;
  scope: 'read' | 'read_write';
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface StorageTokenCreated extends StorageTokenItem {
  token: string;
}

export interface StorageState {
  enabled: boolean;
  visibility: StorageVisibility | null;
  bucket: string | null;
  usedBytes: number;
  planBytes: number;
  maxObjectBytes: number;
  tokens: StorageTokenItem[];
}

export interface StorageObjectItem {
  key: string;
  size: number;
  contentType: string;
  updatedAt: string;
}

export interface StorageObjectPage {
  items: StorageObjectItem[];
  nextCursor: string | null;
}
