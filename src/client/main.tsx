import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

interface PortalConfig {
  clerkPublishableKey: string;
}

async function loadConfig(): Promise<PortalConfig> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Konfigurasi portal gagal dimuat (${res.status}).`);
  return (await res.json()) as PortalConfig;
}

async function bootstrap(): Promise<void> {
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('Elemen #root tidak ditemukan.');

  const root = createRoot(rootEl);
  try {
    const config = await loadConfig();
    root.render(
      <StrictMode>
        <App publishableKey={config.clerkPublishableKey} />
      </StrictMode>,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Aplikasi gagal dimuat.';
    root.render(
      <div className="grid min-h-screen place-items-center p-6">
        <p className="text-sm text-crit">{message}</p>
      </div>,
    );
  }
}

void bootstrap();
