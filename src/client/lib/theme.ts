import { useEffect, useState } from 'react';

// Tema aplikasi: dark atau light (default light). Disimpan di localStorage dan diterapkan sebagai
// atribut data-theme pada <html>. Skrip di index.html menerapkannya sebelum React dimuat.
export type Theme = 'dark' | 'light';

const STORAGE_KEY = 'portal:theme';
const EVENT = 'portal:theme-change';

export function readTheme(): Theme {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Penyimpanan diblokir: tema tetap berlaku untuk sesi ini.
  }
  applyTheme(theme);
  window.dispatchEvent(new Event(EVENT));
}

export function useTheme(): [Theme, (theme: Theme) => void] {
  const [theme, setState] = useState<Theme>(readTheme);

  useEffect(() => {
    const sync = () => setState(readTheme());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);

  return [theme, setTheme];
}
