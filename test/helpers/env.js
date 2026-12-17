import os from 'node:os';
import path from 'node:path';
// Mengisi env wajib dengan nilai dummy supaya modul bisa di-import tanpa .env.
// Tidak ada koneksi ke database atau Clerk yang dibuat oleh tes unit ini.
// Nilai dari environment sendiri tetap dipakai bila sudah diset.
process.env.PG_ADMIN_URL ??= 'postgresql://portal_admin:test@127.0.0.1:5999/postgres';
process.env.PORTAL_SECRET_KEY ??= Buffer.alloc(32, 7).toString('base64');
process.env.CLERK_PUBLISHABLE_KEY ??= 'pk_test_dummy';
process.env.CLERK_SECRET_KEY ??= 'sk_test_dummy';
process.env.PG_TUNNEL_KEYS_FILE ??= path.join(os.tmpdir(), 'pg-portal-test-authorized_keys');
