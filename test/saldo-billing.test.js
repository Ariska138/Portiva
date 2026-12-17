// Token saldo (multi-pemakaian, nonaktif, kedaluwarsa, lihat ulang) dan tagihan per jam. Butuh PG_TEST_ADMIN_URL.
import './helpers/env.js';
import { skipIntegration, skipReason, setupDatabase, resetTables, createUser, closePools, meta, saldo } from './integration/helpers.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { assertBalanceForHour, hourlyRate, tokenStatus } from '../src/saldo.js';

const MB = 1024 * 1024;

test('hourlyRate mengikuti paket storage dan naik per GB di atas 1 GB', () => {
  assert.equal(hourlyRate(50 * MB), 7);
  assert.equal(hourlyRate(125 * MB), 35);
  assert.equal(hourlyRate(256 * MB), 69);
  assert.equal(hourlyRate(200 * MB), 69);
  assert.equal(hourlyRate(512 * MB), 139);
  assert.equal(hourlyRate(1024 * MB), 278);
  assert.equal(hourlyRate(2048 * MB), 556);
});

test('tokenStatus: nonaktif lebih dulu, lalu kedaluwarsa, habis, dan aktif', () => {
  const future = new Date(Date.now() + 60_000);
  const past = new Date(Date.now() - 60_000);
  assert.equal(tokenStatus({ disabledAt: new Date(), expiresAt: past, uses: 9, maxUses: 1 }), 'disabled');
  assert.equal(tokenStatus({ disabledAt: null, expiresAt: past, uses: 0, maxUses: 1 }), 'expired');
  assert.equal(tokenStatus({ disabledAt: null, expiresAt: null, uses: 1, maxUses: 1 }), 'used');
  assert.equal(tokenStatus({ disabledAt: null, expiresAt: future, uses: 1, maxUses: 3 }), 'active');
});

describe('token saldo dan tagihan dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
  });

  after(async () => {
    await closePools();
  });

  test('token multi-pemakaian: tiap user sekali, sampai batas pemakaian', async () => {
    await createUser('a1');
    await createUser('a2');
    await createUser('a3');
    const t = await saldo.createToken({ amount: 30000, note: 'promo', actor: 'dev', maxUses: 2 });
    await saldo.redeemToken('a1', t.code);
    await assert.rejects(saldo.redeemToken('a1', t.code), (e) => e.status === 400);
    await saldo.redeemToken('a2', t.code);
    await assert.rejects(saldo.redeemToken('a3', t.code), (e) => e.status === 400);
    const [row] = (await saldo.listTokens()).filter((x) => x.id === t.id);
    assert.equal(row.uses, 2);
    assert.equal(row.status, 'used');
    const hist = await saldo.listRedemptions(t.id);
    assert.deepEqual(hist.map((h) => h.username).sort(), ['a1', 'a2']);
  });

  test('token nonaktif dan kedaluwarsa tidak bisa ditukar', async () => {
    await createUser('b1');
    const off = await saldo.createToken({ amount: 10000, actor: 'dev' });
    await saldo.disableToken({ id: off.id, actor: 'dev' });
    await assert.rejects(saldo.redeemToken('b1', off.code), (e) => e.status === 400);

    const late = await saldo.createToken({ amount: 10000, actor: 'dev', maxUses: 5, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    await meta.query("UPDATE portal_saldo_tokens SET expires_at = now() - interval '1 minute' WHERE id = $1", [late.id]);
    await assert.rejects(saldo.redeemToken('b1', late.code), (e) => e.status === 400);
    const [row] = (await saldo.listTokens()).filter((x) => x.id === late.id);
    assert.equal(row.status, 'expired');
  });

  test('kode token bisa dilihat ulang dan tampilan dicatat', async () => {
    const t = await saldo.createToken({ amount: 10000, actor: 'dev' });
    const shown = await saldo.revealToken({ id: t.id, actor: 'dev2' });
    assert.equal(shown.code, t.code);
    const [row] = (await saldo.listTokens()).filter((x) => x.id === t.id);
    assert.equal(row.revealedBy, 'dev2');
  });

  test('tagihan per jam: saldo berkurang sesuai tarif × project, saldo tidak pernah minus', async () => {
    await createUser('c1');
    await meta.query("UPDATE portal_users SET balance_idr = 100 WHERE username = 'c1'");
    await meta.query("DELETE FROM portal_projects WHERE slug = 'proj_c1'");
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role)
       VALUES ('proj_c1', 'proj_c1', 'proj_c1_user', 'created', 'c1', 'user')`,
    );
    const first = await saldo.chargeHourly(new Date('2030-01-01T10:20:00Z'));
    assert.equal(first.charged, 69);
    const second = await saldo.chargeHourly(new Date('2030-01-01T10:45:00Z'));
    assert.equal(second.charged, 0, 'jam yang sama tidak ditagih dua kali');
    const third = await saldo.chargeHourly(new Date('2030-01-01T11:05:00Z'));
    assert.equal(third.charged, 31, 'sisa saldo saja yang ditagih');
    const { rows } = await meta.query("SELECT balance_idr FROM portal_users WHERE username = 'c1'");
    assert.equal(Number(rows[0].balance_idr), 0);
    const billing = await saldo.getBilling('c1');
    assert.equal(billing.hourlyCost, 69);
    assert.equal(billing.hoursLeft, 0);
  });

  test('project baru ditolak bila saldo kurang dari tarif satu jam paket itu', async () => {
    await createUser('d1');
    await assert.rejects(assertBalanceForHour('d1', 512 * MB), (e) => e.status === 402);
    await meta.query("UPDATE portal_users SET balance_idr = 100 WHERE username = 'd1'");
    await assert.rejects(assertBalanceForHour('d1', 512 * MB), (e) => e.status === 402);
    await assertBalanceForHour('d1', 256 * MB);
  });

  test('tagihan per project: paket menentukan tarif, project dijeda tidak ditagih', async () => {
    await createUser('e1');
    await meta.query("UPDATE portal_users SET balance_idr = 100000 WHERE username = 'e1'");
    await meta.query("DELETE FROM portal_projects WHERE slug IN ('proj_e1a', 'proj_e1b')");
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username, owner_role, plan_bytes, status)
       VALUES ('proj_e1a', 'proj_e1a', 'proj_e1a_user', 'created', 'e1', 'user', $1, 'active'),
              ('proj_e1b', 'proj_e1b', 'proj_e1b_user', 'created', 'e1', 'user', $2, 'paused')`,
      [512 * MB, 125 * MB],
    );
    const res = await saldo.chargeHourly(new Date('2030-02-01T00:10:00Z'));
    assert.equal(res.charged, 139, 'hanya project aktif 512 MB (Rp 139/jam) yang ditagih');
    const billing = await saldo.getBilling('e1');
    assert.equal(billing.projectCount, 1);
    assert.equal(billing.pausedCount, 1);
    assert.equal(billing.hourlyCost, 139);
  });
});
