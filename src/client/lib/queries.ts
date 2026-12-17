import { useQuery } from '@tanstack/react-query';
import type { Account } from '../../shared/types';
import type { FinanceState, SshKeyItem, StorageObjectPage, StorageState, UserDashboard } from '../../shared/dto';
import type {
  AccessRule,
  Activity,
  AttemptsResponse,
  BackupState,
  ExpensesState,
  LogRow,
  McpToken,
  Monitor,
  MonitorPoint,
  PendingTopup,
  ProjectDetail,
  ProjectListItem,
  QrisStatus,
  RowsPage,
  SaldoAccount,
  SaldoState,
  SaldoToken,
  Summary,
  TableSummary,
  Topup,
  PaymentSettings,
  SaldoRedemption,
  SystemBackupRow,
  TopupBank,
  UsersResponse,
} from '../../shared/dto';
import { api } from './api';
import { queryKeys } from './query';

// Dashboard memuat ulang metrik berkala. Interval sama dengan versi vanilla (15 detik).
export const DASHBOARD_REFRESH_MS = 15_000;

const enc = encodeURIComponent;

export function useMe() {
  return useQuery({ queryKey: queryKeys.me, queryFn: () => api<Account>('/api/me') });
}

export function useUserDashboard() {
  return useQuery({ queryKey: queryKeys.dashboardMe, queryFn: () => api<UserDashboard>('/api/dashboard/me') });
}

export function useSshKeys() {
  return useQuery({ queryKey: queryKeys.sshKeys, queryFn: () => api<{ items: SshKeyItem[] }>('/api/ssh-keys') });
}

export function useMcpTokens() {
  return useQuery({ queryKey: queryKeys.mcpTokens, queryFn: () => api<McpToken[]>('/api/mcp/tokens') });
}

export function useSummary() {
  return useQuery({
    queryKey: queryKeys.summary,
    queryFn: () => api<Summary>('/api/summary'),
    refetchInterval: DASHBOARD_REFRESH_MS,
  });
}

export function useMonitor() {
  return useQuery({
    queryKey: queryKeys.monitor,
    queryFn: () => api<Monitor>('/api/monitor'),
    refetchInterval: DASHBOARD_REFRESH_MS,
  });
}

export function useMonitorHistory() {
  return useQuery({
    queryKey: queryKeys.monitorHistory,
    queryFn: () => api<MonitorPoint[]>('/api/monitor/history'),
    refetchInterval: DASHBOARD_REFRESH_MS,
  });
}

export function useProjects() {
  return useQuery({ queryKey: queryKeys.projects, queryFn: () => api<ProjectListItem[]>('/api/databases') });
}

export function useProject(slug: string) {
  return useQuery({
    queryKey: queryKeys.project(slug),
    queryFn: () => api<ProjectDetail>(`/api/databases/${enc(slug)}`),
  });
}

export function useProjectLogs(slug: string) {
  return useQuery({
    queryKey: queryKeys.projectLogs(slug),
    queryFn: () => api<LogRow[]>(`/api/databases/${enc(slug)}/logs?limit=200`),
  });
}

export function useAccess(slug: string) {
  return useQuery({
    queryKey: queryKeys.projectAccess(slug),
    queryFn: () => api<AccessRule[]>(`/api/databases/${enc(slug)}/access`),
  });
}

export function useAttempts(slug: string) {
  return useQuery({
    queryKey: queryKeys.projectAttempts(slug),
    queryFn: () => api<AttemptsResponse>(`/api/databases/${enc(slug)}/attempts`),
  });
}

export function useTables(slug: string) {
  return useQuery({
    queryKey: queryKeys.tables(slug),
    queryFn: () => api<TableSummary[]>(`/api/databases/${enc(slug)}/tables`),
  });
}

export interface RowsParams {
  q: string;
  page: number;
}

export function useRows(slug: string, table: string, { q, page }: RowsParams) {
  return useQuery({
    queryKey: queryKeys.rows(slug, table, q, page),
    queryFn: () =>
      api<RowsPage>(
        `/api/databases/${enc(slug)}/tables/${enc(table)}/rows?q=${enc(q)}&page=${page}&limit=25`,
      ),
    placeholderData: (prev) => prev,
  });
}

export function useBackup(slug: string) {
  return useQuery({
    queryKey: queryKeys.backup(slug),
    queryFn: () => api<BackupState>(`/api/databases/${enc(slug)}/backup`),
  });
}

export function useStorage(slug: string) {
  return useQuery({
    queryKey: queryKeys.storage(slug),
    queryFn: () => api<StorageState>(`/api/databases/${enc(slug)}/storage`),
  });
}

export function useStorageObjects(slug: string, prefix: string, after: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.storageObjects(slug, prefix, after),
    enabled,
    queryFn: () => {
      const qs = new URLSearchParams({ limit: '50' });
      if (prefix) qs.set('prefix', prefix);
      if (after) qs.set('after', after);
      return api<StorageObjectPage>(`/api/databases/${enc(slug)}/storage/objects?${qs.toString()}`);
    },
  });
}

export interface ActivityParams {
  result: string;
  username: string;
  page: number;
}

export function useActivities({ result, username, page }: ActivityParams) {
  const limit = 50;
  const qs = new URLSearchParams({ limit: String(limit), offset: String((page - 1) * limit) });
  if (result) qs.set('result', result);
  if (username) qs.set('username', username);
  return useQuery({
    queryKey: queryKeys.activities({ result, username, page: String(page) }),
    queryFn: () => api<{ items: Activity[]; total: number }>(`/api/activities?${qs}`),
    placeholderData: (prev) => prev,
  });
}

export interface UsersParams {
  status: string;
  q: string;
  page: number;
}

// Manajemen pengguna (developer). Daftar tunggu tampil sebagai status "waiting".
export function useUsers({ status, q, page }: UsersParams) {
  const limit = 50;
  const qs = new URLSearchParams({ limit: String(limit), offset: String((page - 1) * limit) });
  if (status) qs.set('status', status);
  if (q) qs.set('q', q);
  return useQuery({
    queryKey: queryKeys.users({ status, q, page: String(page) }),
    queryFn: () => api<UsersResponse>(`/api/users?${qs}`),
    placeholderData: (prev) => prev,
  });
}

export function useSaldo() {
  return useQuery({ queryKey: queryKeys.saldo, queryFn: () => api<SaldoState>('/api/saldo') });
}

export function useTopups() {
  return useQuery({
    queryKey: queryKeys.topups,
    queryFn: () => api<{ items: Topup[] }>('/api/topups'),
  });
}

export function useTopupInfo() {
  return useQuery({ queryKey: queryKeys.topupInfo, queryFn: () => api<TopupBank>('/api/topups/info') });
}

export function usePaymentMethod() {
  return useQuery({ queryKey: queryKeys.paymentMethod, queryFn: () => api<PaymentSettings>('/api/topups/method') });
}

// Bagian developer: hanya diambil bila role developer.
export function useDeveloperSaldo(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.saldoAccounts,
    queryFn: () => api<{ items: SaldoAccount[] }>('/api/saldo/accounts'),
    enabled,
  });
}

export function useSystemBackups() {
  return useQuery({
    queryKey: queryKeys.systemBackups,
    queryFn: () => api<{ items: SystemBackupRow[] }>('/api/system/backups'),
  });
}

export function useTokenRedemptions(id: number) {
  return useQuery({
    queryKey: [...queryKeys.saldoTokens, id, 'redemptions'] as const,
    queryFn: () => api<{ items: SaldoRedemption[] }>(`/api/saldo/tokens/${id}/redemptions`),
  });
}

export function useSaldoTokens(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.saldoTokens,
    queryFn: () => api<{ items: SaldoToken[] }>('/api/saldo/tokens'),
    enabled,
  });
}

export function usePendingTopups(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.pendingTopups,
    queryFn: () => api<{ items: PendingTopup[] }>('/api/topups/pending'),
    enabled,
  });
}

export function useQrisStatus() {
  return useQuery({ queryKey: queryKeys.qrisStatus, queryFn: () => api<QrisStatus>('/api/qris/status') });
}

export function useExpenses(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.expenses,
    queryFn: () => api<ExpensesState>('/api/expenses'),
    enabled,
  });
}

// year = undefined: server memakai tahun berjalan.
export function useFinance(year: number | undefined) {
  return useQuery({
    queryKey: [...queryKeys.finance, year ?? 'current'],
    queryFn: () => api<FinanceState>(`/api/finance${year ? `?year=${year}` : ''}`),
  });
}
