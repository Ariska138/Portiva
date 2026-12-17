// Jalur khusus tes: menyuntikkan akun portal tanpa Clerk, supaya route dan database bisa diuji
// lewat app.request(). Produksi tidak memakai ini (lihat createApp di src/app.ts).
import { createApp } from '../../src/app.js';

// Middleware yang meniru hasil requireAuth untuk akun yang diberikan.
export function authAs(account) {
  return async (c, next) => {
    c.set('user', account.username);
    c.set('account', account);
    return next();
  };
}

// Aplikasi lengkap dengan identitas tetap. Akun minimal: { username, role: 'user' | 'developer', status: 'accepted' }.
export function appAs(account) {
  return createApp({ authMiddleware: authAs(account) });
}

export const DEV_ACCOUNT = { username: 'tes_developer', role: 'developer', status: 'accepted', email: null };
export const USER_ACCOUNT = { username: 'tes_user', role: 'user', status: 'accepted', email: null };
