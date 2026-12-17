// Mendaftarkan akun portal. Login dilakukan lewat Clerk, jadi akun harus sudah ada di Clerk
// dengan username atau email yang sama. Password tidak diatur di sini.
//   node --env-file=.env scripts/user.js set <username|email> [--role developer|user]
// Role default: user. Developer punya akses penuh ke semua project dan monitor.
import { ensureUserSchema, upsertUser } from '../src/auth.js';
import { admin, ensureSchema } from '../src/db.js';

const args = process.argv.slice(2);
const [cmd, login] = args;
const roleIdx = args.indexOf('--role');
const role = roleIdx === -1 ? 'user' : args[roleIdx + 1];
if (cmd !== 'set' || !login) {
  console.error('Pemakaian: node --env-file=.env scripts/user.js set <username|email> [--role developer|user]');
  process.exit(1);
}

try {
  await ensureSchema();
  await ensureUserSchema();
  await upsertUser(login, { role });
  console.log(`Akun "${login}" terdaftar di portal (role: ${role}).`);
} catch (err) {
  console.error('Gagal:', err.message);
  process.exitCode = 1;
} finally {
  await admin.end();
}
