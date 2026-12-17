// Token API dengan masa berlaku lifetime (expires_at NULL = tanpa batas).
import './helpers/env.js';
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { skipIntegration, skipReason, setupDatabase, closePools, meta } from './integration/helpers.js';
import { apiTokenStatus, createApiToken, parseExpiryDays, verifyApiToken } from '../src/api-tokens.js';

test('parseExpiryDays: lifetime menghasilkan null, nilai lain tetap berlaku', () => {
  assert.equal(parseExpiryDays('lifetime'), null);
  assert.equal(parseExpiryDays(30), 30);
});

test('apiTokenStatus: expires_at NULL tidak pernah kedaluwarsa', () => {
  assert.equal(apiTokenStatus({ revoked_at: null, expires_at: null }), 'active');
  assert.equal(apiTokenStatus({ revoked_at: new Date(), expires_at: null }), 'revoked');
});

describe('token lifetime dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  const SLUG = 'proj_life';

  before(async () => {
    await setupDatabase();
    await meta.query('DELETE FROM portal_project_token_audit WHERE slug = $1', [SLUG]);
    await meta.query('DELETE FROM portal_project_tokens WHERE slug = $1', [SLUG]);
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, status)
       VALUES ($1, $1, $1 || '_user', 'created', 'owner1', 'user', 'active')`,
      [SLUG],
    );
  });

  after(async () => {
    await meta.query('DELETE FROM portal_project_tokens WHERE slug = $1', [SLUG]).catch(() => {});
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]).catch(() => {});
    await closePools();
  });

  test('token lifetime dibuat tanpa expires_at dan tetap bisa diverifikasi', async () => {
    const t = await createApiToken({ slug: SLUG, name: 'lifetime', scope: 'read', expiresInDays: 'lifetime', actor: 'owner1' });
    assert.equal(t.expiresAt, null);
    assert.equal(t.status, 'active');
    const verified = await verifyApiToken(t.token);
    assert.ok(verified, 'token lifetime harus lolos verifikasi');
    assert.equal(verified.slug, SLUG);
  });

  test('token dengan masa berlaku tetap menghitung expires_at', async () => {
    const t = await createApiToken({ slug: SLUG, name: 'tiga-puluh', scope: 'read', expiresInDays: 30, actor: 'owner1' });
    assert.ok(t.expiresAt);
    const days = (new Date(t.expiresAt) - Date.now()) / 86_400_000;
    assert.ok(days > 29 && days <= 30.01, `masa berlaku sekitar 30 hari, dapat ${days}`);
  });
});
