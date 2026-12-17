// Membuat akun Clerk uji di instance development. Tidak mendaftarkan akun portal:
// untuk itu jalankan scripts/user.js dengan nama yang sama.
//   node --env-file=.env scripts/clerk-test-user.js [username]
// Menolak berjalan bila CLERK_SECRET_KEY bukan kunci development (sk_test_).
import { createClerkClient } from '@clerk/backend';

const username = process.argv[2] || process.env.CLERK_TEST_USERNAME || 'portal_uji';
const key = process.env.CLERK_SECRET_KEY || '';
if (!key.startsWith('sk_test_')) {
  console.error('Dibatalkan: CLERK_SECRET_KEY bukan kunci development (sk_test_).');
  process.exit(1);
}

const clerk = createClerkClient({ secretKey: key, publishableKey: process.env.CLERK_PUBLISHABLE_KEY });
try {
  const found = await clerk.users.getUserList({ username: [username], limit: 1 });
  if (found.data.length > 0) {
    console.log(`Akun Clerk "${username}" sudah ada.`);
  } else {
    await clerk.users.createUser({ username, emailAddress: [`${username}@example.com`], skipPasswordRequirement: true });
    console.log(`Akun Clerk "${username}" dibuat di instance development.`);
  }
} catch (err) {
  console.error('Gagal:', err.errors?.[0]?.longMessage ?? err.message);
  process.exitCode = 1;
}
