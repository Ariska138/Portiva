process.env.PG_META_DB = 'pg_portal_test';
if (process.env.PG_TEST_ADMIN_URL) process.env.PG_ADMIN_URL = process.env.PG_TEST_ADMIN_URL;

await import('../helpers/env.js');

const { default: pg } = await import('pg');
const { admin, meta, adminUrlFor, ensureSchema } = await import('../../src/db.js');
const { ensureUserSchema } = await import('../../src/auth.js');
const saldo = await import('../../src/saldo.js');
const mcp = await import('../../src/mcp.js');
const oauth = await import('../../src/oauth.js');
const apiTokens = await import('../../src/api-tokens.js');
const sshKeys = await import('../../src/ssh-keys.js');

export const skipIntegration = !process.env.PG_TEST_ADMIN_URL;
export const skipReason = 'PG_TEST_ADMIN_URL belum diset';

export async function setupDatabase() {
  const client = new pg.Client({ connectionString: adminUrlFor('postgres') });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', ['pg_portal_test']);
    if (rowCount === 0) await client.query('CREATE DATABASE pg_portal_test');
  } finally {
    await client.end();
  }
  await ensureSchema();
  await ensureUserSchema();
  await saldo.ensureSaldoSchema();
  await mcp.ensureMcpSchema();
  await oauth.ensureOAuthSchema();
  await apiTokens.ensureApiTokenSchema();
  await sshKeys.ensureSshKeySchema();
}

export async function resetTables() {
  await meta.query(
    'TRUNCATE TABLE portal_saldo_entries, portal_saldo_tokens, portal_topups, portal_app_settings, portal_users RESTART IDENTITY CASCADE',
  );
}

export async function createUser(username, role = 'user') {
  await meta.query(
    'INSERT INTO portal_users (username, password_hash, email, role, balance_idr) VALUES ($1, NULL, NULL, $2, 0)',
    [username, role],
  );
}

export async function closePools() {
  await admin.end();
  await meta.end();
}

export { meta, saldo };
