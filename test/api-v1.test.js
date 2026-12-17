// Jalur token API /v1 (scope read): parsing, pembatas laju, dan penolakan sebelum menyentuh database project.
// Bagian integrasi hanya memakai database registry (meta), jadi tidak membaca data project nyata.
import './helpers/env.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { skipIntegration, skipReason, setupDatabase, resetTables, closePools, meta } from './integration/helpers.js';
import { createApiToken } from '../src/api-tokens.js';
import {
  V1_DEFAULT_LIMIT, V1_MAX_FILTERS, V1_RATE_PER_MINUTE, bearerToken, parseReadQuery, tableAllowed, takeRateSlot,
} from '../src/api-v1.js';
import { createApp } from '../src/app.js';

test('bearerToken: hanya skema Bearer yang diterima', () => {
  assert.equal(bearerToken('Bearer pgp_pj_abc'), 'pgp_pj_abc');
  assert.equal(bearerToken('bearer pgp_pj_abc'), 'pgp_pj_abc');
  assert.equal(bearerToken('Basic abc'), null);
  assert.equal(bearerToken('Bearer'), null);
  assert.equal(bearerToken(undefined), null);
});

test('parseReadQuery: default limit dan offset, filter dipisah dari parameter halaman', () => {
  const q = parseReadQuery({ status: 'aktif', id: '3' });
  assert.equal(q.limit, V1_DEFAULT_LIMIT);
  assert.equal(q.offset, 0);
  assert.deepEqual(q.filters, { status: 'aktif', id: '3' });
  const p = parseReadQuery({ limit: '50', offset: '100' });
  assert.equal(p.limit, 50);
  assert.equal(p.offset, 100);
  assert.deepEqual(p.filters, {});
});

test('parseReadQuery: limit maks 100, offset tidak negatif, nilai non-angka ditolak', () => {
  assert.throws(() => parseReadQuery({ limit: '101' }), (e) => e.status === 400);
  assert.throws(() => parseReadQuery({ limit: '0' }), (e) => e.status === 400);
  assert.throws(() => parseReadQuery({ limit: 'abc' }), (e) => e.status === 400);
  assert.throws(() => parseReadQuery({ offset: '-1' }), (e) => e.status === 400);
});

test('parseReadQuery: batas jumlah filter dan panjang nilai', () => {
  const many = Object.fromEntries(Array.from({ length: V1_MAX_FILTERS + 1 }, (_, i) => [`c${i}`, 'x']));
  assert.throws(() => parseReadQuery(many), (e) => e.status === 400);
  assert.throws(() => parseReadQuery({ nama: 'x'.repeat(201) }), (e) => e.status === 400);
});

test('tableAllowed: null berarti semua tabel, daftar membatasi', () => {
  assert.equal(tableAllowed(null, 'apa_saja'), true);
  assert.equal(tableAllowed(['users'], 'users'), true);
  assert.equal(tableAllowed(['users'], 'transactions'), false);
});

test('takeRateSlot: maksimal per menit per token, lalu reset setelah satu menit', () => {
  const id = 9_001;
  const t0 = 1_000_000;
  for (let i = 0; i < V1_RATE_PER_MINUTE; i += 1) assert.equal(takeRateSlot(id, t0), true);
  assert.equal(takeRateSlot(id, t0 + 1), false);
  assert.equal(takeRateSlot(9_002, t0 + 1), true, 'token lain tidak terpengaruh');
  assert.equal(takeRateSlot(id, t0 + 60_000), true, 'jendela baru setelah satu menit');
});

describe('token /v1 dengan database registry', { skip: skipIntegration ? skipReason : false }, () => {
  const SLUG = 'proj_v1t';
  const app = createApp();

  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
    await meta.query('DELETE FROM portal_project_token_audit');
    await meta.query('DELETE FROM portal_project_tokens');
    await meta.query('DELETE FROM portal_projects WHERE slug = $1', [SLUG]);
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, status)
       VALUES ($1, $1, $1 || '_user', 'created', 'owner1', 'user', 'active')`,
      [SLUG],
    );
  });

  after(async () => {
    await closePools();
  });

  async function setStatus(status) {
    await meta.query('UPDATE portal_projects SET status = $2 WHERE slug = $1', [SLUG, status]);
  }

  test('tanpa token atau token salah: 401', async () => {
    const none = await app.request(`/v1/projects/${SLUG}/tables`);
    assert.equal(none.status, 401);
    const bad = await app.request(`/v1/projects/${SLUG}/tables`, { headers: { authorization: 'Bearer pgp_pj_salah' } });
    assert.equal(bad.status, 401);
  });

  test('token project lain di URL: 404 (tidak membocorkan keberadaan project)', async () => {
    const t = await createApiToken({ slug: SLUG, name: 'v1', scope: 'read', actor: 'owner1' });
    const res = await app.request('/v1/projects/proj_lain/tables', { headers: { authorization: `Bearer ${t.token}` } });
    assert.equal(res.status, 404);
  });

  test('token dicabut: 401', async () => {
    const t = await createApiToken({ slug: SLUG, name: 'v1', scope: 'read', actor: 'owner1' });
    await meta.query('UPDATE portal_project_tokens SET revoked_at = now() WHERE id = $1', [t.id]);
    const res = await app.request(`/v1/projects/${SLUG}/tables`, { headers: { authorization: `Bearer ${t.token}` } });
    assert.equal(res.status, 401);
  });

  test('project tidak aktif (paused, over_quota, dst.): 403 dan tercatat di audit', async () => {
    const t = await createApiToken({ slug: SLUG, name: 'v1', scope: 'read', actor: 'owner1' });
    await setStatus('paused');
    const res = await app.request(`/v1/projects/${SLUG}/tables`, { headers: { authorization: `Bearer ${t.token}` } });
    assert.equal(res.status, 403);
    const { rows } = await meta.query('SELECT action, status FROM portal_project_token_audit WHERE token_id = $1', [t.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, 'list_tables');
    assert.equal(rows[0].status, 403);
  });

  test('tabel di luar daftar token: 403 sebelum menyentuh database project, dan tercatat', async () => {
    const t = await createApiToken({ slug: SLUG, name: 'v1', scope: 'read', tables: ['users'], actor: 'owner1' });
    const res = await app.request(`/v1/projects/${SLUG}/tables/transactions/rows`, { headers: { authorization: `Bearer ${t.token}` } });
    assert.equal(res.status, 403);
    const { rows } = await meta.query('SELECT action, table_name, status FROM portal_project_token_audit WHERE token_id = $1', [t.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].action, 'read_rows');
    assert.equal(rows[0].table_name, 'transactions');
    assert.equal(rows[0].status, 403);
  });
});
