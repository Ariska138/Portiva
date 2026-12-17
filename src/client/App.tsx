import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { ClerkProvider, SignIn, UserButton, useAuth } from '@clerk/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Button } from './components/ui';
import { ThemeToggle } from './components/theme-toggle';
import { ToastProvider } from './components/toast';
import { setTokenGetter } from './lib/api';
import { accessCodeOf } from './lib/errors';
import type { AccessCode } from './lib/errors';
import { queryClient, queryKeys } from './lib/query';
import { useMe } from './lib/queries';
import AccountPage from './pages/account';
import ActivitiesPage from './pages/activities';
import DashboardPage from './pages/dashboard';
import FinancePage from './pages/finance';
import SystemBackupPage from './pages/system-backup';
import McpAuthorizePage from './pages/mcp-authorize';
import ProjectApi from './pages/project-api';
import ProjectBackup from './pages/project-backup';
import ProjectStorage from './pages/project-storage';
import ProjectDrizzle from './pages/project-drizzle';
import ProjectData from './pages/project-data';
import ProjectLayout from './pages/project-layout';
import ProjectLogs from './pages/project-logs';
import ProjectOverview from './pages/project-overview';
import ProjectSql from './pages/project-sql';
import ProjectTunnel from './pages/project-tunnel';
import ProjectsPage from './pages/projects';
import SaldoPage from './pages/saldo';
import TableEditorPage from './pages/table-editor';
import UsersPage from './pages/users';

interface AppProps {
  publishableKey: string;
}

// Tujuan asal sebelum diminta masuk (mis. /mcp/authorize dari klien OAuth). Dipulihkan setelah login.
const RETURN_KEY = 'portal:returnTo';

function readReturnPath(): string {
  const value = sessionStorage.getItem(RETURN_KEY) ?? '';
  // Hanya path lokal: harus diawali "/" dan bukan "//" (mencegah open redirect).
  return value.startsWith('/') && !value.startsWith('//') ? value : '/dashboard';
}

interface NavItem {
  to: string;
  label: string;
  developerOnly?: boolean;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/projects', label: 'Projects' },
  { to: '/saldo', label: 'Saldo' },
  { to: '/pengguna', label: 'Pengguna', developerOnly: true },
  { to: '/keuangan', label: 'Keuangan', developerOnly: true },
  { to: '/backup-sistem', label: 'Backup sistem', developerOnly: true },
  { to: '/activities', label: 'Aktivitas', developerOnly: true },
  { to: '/account', label: 'Akun' },
];

function LoadingScreen() {
  return (
    <div className="grid min-h-screen place-items-center">
      <p className="text-sm text-muted">Memuat…</p>
    </div>
  );
}

function TokenBridge() {
  const { isSignedIn, getToken } = useAuth();

  useEffect(() => {
    setTokenGetter(isSignedIn ? () => getToken() : null);
    return () => setTokenGetter(null);
  }, [isSignedIn, getToken]);

  useEffect(() => {
    // Respons 401 dari API: buang cache data supaya tidak menampilkan data basi.
    const onUnauthorized = () => queryClient.clear();
    window.addEventListener('portal:unauthorized', onUnauthorized);
    return () => window.removeEventListener('portal:unauthorized', onUnauthorized);
  }, []);

  return null;
}

function ClerkWithRouter({ publishableKey }: AppProps) {
  const navigate = useNavigate();
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
    >
      <TokenBridge />
      <Routes>
        <Route path="/login/*" element={<LoginPage />} />
        <Route element={<ProtectedShell />}>
          <Route index element={<Navigate to="/dashboard" replace />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/projects" element={<ProjectsPage />} />
          <Route path="/projects/:slug" element={<ProjectLayout />}>
            <Route index element={<ProjectOverview />} />
            <Route path="tunnel" element={<ProjectTunnel />} />
            <Route path="api" element={<ProjectApi />} />
            <Route path="drizzle" element={<ProjectDrizzle />} />
            <Route path="logs" element={<ProjectLogs />} />
            <Route path="data" element={<ProjectData />} />
            <Route path="sql" element={<ProjectSql />} />
            <Route path="backup" element={<ProjectBackup />} />
            <Route path="storage" element={<ProjectStorage />} />
          </Route>
          <Route path="/projects/:slug/data/:table" element={<TableEditorPage />} />
          <Route path="/saldo" element={<SaldoPage />} />
          <Route path="/pengguna" element={<DeveloperOnly><UsersPage /></DeveloperOnly>} />
          <Route path="/keuangan" element={<DeveloperOnly><FinancePage /></DeveloperOnly>} />
          <Route path="/backup-sistem" element={<DeveloperOnly><SystemBackupPage /></DeveloperOnly>} />
          <Route path="/pengeluaran" element={<Navigate to="/keuangan" replace />} />
          <Route path="/activities" element={<DeveloperOnly><ActivitiesPage /></DeveloperOnly>} />
          <Route path="/account" element={<AccountPage />} />
          <Route path="/mcp/authorize" element={<McpAuthorizePage />} />
          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Route>
      </Routes>
    </ClerkProvider>
  );
}

function LoginPage() {
  const { isLoaded, isSignedIn } = useAuth();
  const returnTo = readReturnPath();

  if (!isLoaded) return <LoadingScreen />;
  if (isSignedIn) {
    sessionStorage.removeItem(RETURN_KEY);
    return <Navigate to={returnTo} replace />;
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="grid w-full max-w-sm gap-6">
        <div className="grid justify-items-center gap-2 text-center">
          <div className="grid size-11 place-items-center rounded-xl bg-accent text-lg font-bold text-white">
            R
          </div>
          <h1 className="text-xl font-semibold">Masuk ke FinlupDB</h1>
          <p className="text-sm text-muted">Portal project: database PostgreSQL dan storage</p>
        </div>
        <SignIn routing="path" path="/login" fallbackRedirectUrl={returnTo} />
        <p className="text-center text-xs text-muted">Akun dibuat oleh administrator. Hubungi admin jika belum punya akun.</p>
      </div>
    </div>
  );
}

function ProtectedShell() {
  const { isLoaded, isSignedIn } = useAuth();
  const location = useLocation();

  if (!isLoaded) return <LoadingScreen />;
  if (!isSignedIn) {
    sessionStorage.setItem(RETURN_KEY, `${location.pathname}${location.search}`);
    return <Navigate to="/login" replace />;
  }
  return <SignedInGate />;
}

// Gerbang setelah login: akun ditolak (waiting/suspended/blocked/belum terdaftar) langsung melihat
// halaman penolakan tanpa header dan navigasi. Layout dan halaman isi baru dirender jika akun boleh masuk.
function SignedInGate() {
  const me = useMe();

  if (me.isPending) return <LoadingScreen />;
  const code = accessCodeOf(me.error);
  if (code) return <AccessPage code={code} />;
  return <AppShell />;
}

// Halaman khusus developer. Akun user diarahkan ke dashboard (API juga menolak, ini hanya UX).
function DeveloperOnly({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me.isPending) return <p className="text-sm text-muted">Memuat akun…</p>;
  if (me.data?.role !== 'developer') return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

const ACCESS_TEXT: Record<AccessCode, { title: string; body: string }> = {
  waiting: {
    title: 'Menunggu persetujuan',
    body: 'Pendaftaran Anda sudah tercatat di daftar tunggu. Akses portal dibuka setelah developer menyetujui akun Anda.',
  },
  suspended: {
    title: 'Akun ditangguhkan',
    body: 'Akses portal Anda sementara ditangguhkan. Hubungi developer untuk informasi lebih lanjut.',
  },
  blocked: {
    title: 'Akun diblokir',
    body: 'Akses portal Anda diblokir. Hubungi developer jika ini keliru.',
  },
  not_registered: {
    title: 'Akun belum terdaftar',
    body: 'Akun Anda belum terdaftar di portal. Minta developer untuk menambahkannya.',
  },
};

// Halaman penolakan akses (di luar layout). "Periksa lagi" memuat ulang status akun dari server,
// jadi setelah disetujui user cukup menekan tombol tanpa keluar dan masuk lagi.
function AccessPage({ code }: { code: AccessCode }) {
  const text = ACCESS_TEXT[code];
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="grid w-full max-w-sm gap-5 text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-xl bg-accent text-lg font-bold text-white">
          R
        </div>
        <div className="grid gap-2">
          <h1 className="text-lg font-semibold">{text.title}</h1>
          <p className="text-sm text-muted">{text.body}</p>
        </div>
        {code === 'waiting' && (
          <p className="text-xs text-muted">Setelah disetujui, tekan Periksa lagi untuk membuka portal.</p>
        )}
        <div className="flex items-center justify-center gap-3">
          <Button onClick={() => void queryClient.invalidateQueries({ queryKey: queryKeys.me })}>Periksa lagi</Button>
          <UserButton />
        </div>
      </div>
    </div>
  );
}

function AppShell() {
  const me = useMe();
  const role = me.data?.role;

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-line bg-panel px-5 py-3">
        <div className="flex items-center gap-6">
          <NavLink to="/dashboard" className="text-base font-bold tracking-tight">
            FinlupDB
          </NavLink>
          <nav className="hidden items-center gap-1 sm:flex">
            {NAV_ITEMS.filter((item) => !item.developerOnly || role === 'developer').map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `rounded-lg px-3 py-1.5 text-sm ${isActive ? 'bg-line text-text' : 'text-muted hover:text-text'}`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-3">
          <ThemeToggle />
          <span className="hidden text-xs text-muted sm:inline">{me.data?.username ?? ''}</span>
          <UserButton />
        </div>
      </header>
      <main className="mx-auto grid w-full max-w-6xl gap-7 p-5">
        <Outlet />
      </main>
    </div>
  );
}

export default function App({ publishableKey }: AppProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <ClerkWithRouter publishableKey={publishableKey} />
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  );
}
