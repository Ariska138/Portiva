// Verifikasi sesi Clerk dan pemetaan identitas Clerk ke akun portal.
import { createClerkClient, verifyToken } from '@clerk/backend';
import { config } from './config.js';

const clerk = createClerkClient({
  secretKey: config.clerk.secretKey,
  publishableKey: config.clerk.publishableKey,
});

export interface ClerkIdentities {
  usernames: string[];
  emails: string[];
  // Email terverifikasi milik akun Google (oauth_google). Dipakai untuk mendaftar otomatis ke daftar tunggu.
  // Null jika user tidak masuk lewat Google atau tidak punya email terverifikasi.
  googleEmail: string | null;
}

// Data user Clerk di-cache sebentar supaya tidak memanggil API Clerk di setiap request.
const CACHE_MS = 60 * 1000;
const cache = new Map<string, { identities: ClerkIdentities; expiresAt: number }>();

// Mengembalikan user id Clerk dari token Bearer. Melempar error jika token tidak valid.
export async function verifyClerkToken(token: string): Promise<string> {
  const payload = await verifyToken(token, {
    secretKey: config.clerk.secretKey,
    authorizedParties: config.clerk.authorizedParties,
  });
  if (!payload?.sub) throw new Error('token tanpa subject');
  return payload.sub;
}

// Username dan email (yang sudah terverifikasi) milik user Clerk, dalam huruf kecil.
export async function clerkIdentities(userId: string): Promise<ClerkIdentities> {
  const hit = cache.get(userId);
  if (hit && hit.expiresAt > Date.now()) return hit.identities;
  const user = await clerk.users.getUser(userId);
  const verified = (user.emailAddresses ?? [])
    .filter((e) => e.verification?.status === 'verified')
    .map((e) => e.emailAddress.toLowerCase());
  const hasGoogle = (user.externalAccounts ?? []).some((a) => a.provider === 'oauth_google');
  const identities: ClerkIdentities = {
    usernames: user.username ? [user.username.toLowerCase()] : [],
    emails: verified,
    googleEmail: hasGoogle && verified.length > 0 ? verified[0] : null,
  };
  cache.set(userId, { identities, expiresAt: Date.now() + CACHE_MS });
  return identities;
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache) if (v.expiresAt < now) cache.delete(k);
}, 60_000).unref();
