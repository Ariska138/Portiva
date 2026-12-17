// Kredit top-up Midtrans dengan database nyata. Tidak memanggil API Midtrans: status dikirim langsung ke settleMidtransOrder.
import { skipIntegration, skipReason, setupDatabase, resetTables, createUser, closePools, meta, saldo } from './integration/helpers.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

const ORDER = 'TOP-uji-midtrans-1';

async function insertMidtransTopup(username, amount, orderId = ORDER) {
  await meta.query(
    `INSERT INTO portal_topups (username, base_amount, unique_code, payable_amount, status, expires_at, provider, provider_order_id)
     VALUES ($1, $2, NULL, $2, 'pending', now() + interval '1 day', 'midtrans', $3)`,
    [username, amount, orderId],
  );
}

async function balanceOf(username) {
  const { rows } = await meta.query('SELECT balance_idr FROM portal_users WHERE username = $1', [username]);
  return Number(rows[0].balance_idr);
}

const statusOf = (transaction_status, gross_amount = '50000.00') => ({
  order_id: ORDER,
  status_code: '200',
  gross_amount,
  transaction_status,
  fraud_status: 'accept',
  payment_type: 'qris',
  transaction_id: 'tx-uji-1',
});

describe('top-up Midtrans dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
    await createUser('pembeli');
  });

  after(async () => {
    await closePools();
  });

  test('settlement mengkredit saldo tepat sekali, notifikasi ulang tidak menggandakan', async () => {
    await insertMidtransTopup('pembeli', 50000);
    const first = await saldo.settleMidtransOrder(ORDER, statusOf('settlement'));
    assert.equal(first.outcome, 'paid');
    assert.equal(first.topup.status, 'paid');
    assert.equal(first.topup.provider, 'midtrans');
    const second = await saldo.settleMidtransOrder(ORDER, statusOf('settlement'));
    assert.equal(second.outcome, 'paid');
    assert.equal(await balanceOf('pembeli'), 50000);
    const { rows } = await meta.query("SELECT COUNT(*)::int AS n FROM portal_saldo_entries WHERE username = 'pembeli' AND kind = 'topup'");
    assert.equal(rows[0].n, 1);
  });

  test('status pending tidak mengkredit saldo', async () => {
    await insertMidtransTopup('pembeli', 50000);
    const res = await saldo.settleMidtransOrder(ORDER, statusOf('pending'));
    assert.equal(res.outcome, 'pending');
    assert.equal(res.topup.status, 'pending');
    assert.equal(await balanceOf('pembeli'), 0);
  });

  test('nominal settlement yang tidak sama dengan top-up ditolak dan tidak mengkredit', async () => {
    await insertMidtransTopup('pembeli', 50000);
    await assert.rejects(saldo.settleMidtransOrder(ORDER, statusOf('settlement', '49000.00')), (err) => err.status === 400);
    assert.equal(await balanceOf('pembeli'), 0);
  });

  test('pembayaran yang masuk setelah permintaan kedaluwarsa tetap dikreditkan', async () => {
    await insertMidtransTopup('pembeli', 50000);
    await saldo.settleMidtransOrder(ORDER, statusOf('expire'));
    const { rows } = await meta.query('SELECT status FROM portal_topups WHERE provider_order_id = $1', [ORDER]);
    assert.equal(rows[0].status, 'expired');
    const late = await saldo.settleMidtransOrder(ORDER, statusOf('settlement'));
    assert.equal(late.topup.status, 'paid');
    assert.equal(await balanceOf('pembeli'), 50000);
  });

  test('konfirmasi manual ditolak untuk top-up Midtrans', async () => {
    await insertMidtransTopup('pembeli', 50000);
    const { rows } = await meta.query('SELECT id FROM portal_topups WHERE provider_order_id = $1', [ORDER]);
    await assert.rejects(
      saldo.confirmTopup({ id: Number(rows[0].id), received: 50000, actor: 'dev' }),
      (err) => err.status === 400,
    );
    assert.equal(await balanceOf('pembeli'), 0);
  });
});
