import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Error 4xx (mis. 403 penolakan akses) tidak diulang: jawabannya sama, hanya menunda layar.
      retry: (failureCount, error) =>
        !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failureCount < 1,
      refetchOnWindowFocus: false,
      staleTime: 15_000,
    },
  },
});

// Satu sumber kebenaran untuk query key. Dipakai juga saat invalidasi setelah mutasi.
export const queryKeys = {
  me: ['me'] as const,
  apiTokens: (slug: string) => ['apiTokens', slug] as const,
  storage: (slug: string) => ['projects', slug, 'storage'] as const,
  storageObjects: (slug: string, prefix: string, after: string) => ['projects', slug, 'storage', 'objects', prefix, after] as const,
  dashboardMe: ['dashboard', 'me'] as const,
  summary: ['summary'] as const,
  monitor: ['monitor'] as const,
  monitorHistory: ['monitor', 'history'] as const,
  projects: ['projects'] as const,
  project: (slug: string) => ['projects', slug] as const,
  projectLogs: (slug: string) => ['projects', slug, 'logs'] as const,
  projectAccess: (slug: string) => ['projects', slug, 'access'] as const,
  projectAttempts: (slug: string) => ['projects', slug, 'attempts'] as const,
  tables: (slug: string) => ['projects', slug, 'tables'] as const,
  rows: (slug: string, table: string, q: string, page: number) =>
    ['projects', slug, 'tables', table, 'rows', q, page] as const,
  backup: (slug: string) => ['projects', slug, 'backup'] as const,
  activities: (params: Record<string, string>) => ['activities', params] as const,
  users: (params: Record<string, string>) => ['users', params] as const,
  saldo: ['saldo'] as const,
  topups: ['topups'] as const,
  topupInfo: ['topups', 'info'] as const,
  paymentMethod: ['topups', 'method'] as const,
  pendingTopups: ['topups', 'pending'] as const,
  saldoAccounts: ['saldo', 'accounts'] as const,
  saldoTokens: ['saldo', 'tokens'] as const,
  systemBackups: ['system', 'backups'] as const,
  expenses: ['expenses'] as const,
  finance: ['finance'] as const,
  qrisStatus: ['qris', 'status'] as const,
  mcpTokens: ['mcp', 'tokens'] as const,
  sshKeys: ['ssh', 'keys'] as const,
  projectSshKeys: (slug: string) => ['ssh', 'keys', 'project', slug] as const,
};
