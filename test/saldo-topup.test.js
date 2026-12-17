import { skipIntegration, skipReason, setupDatabase, resetTables, createUser, closePools, meta, saldo } from './integration/helpers.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

async function expectError(fn, status, message) {
  await assert.rejects(fn, (err) => {
    assert.equal(err.status, status);
    if (message instanceof RegExp) assert.match(err.message, message);
    else assert.equal(err.message, message);
    return true;
  });
}

const bank = { bankName: 'Bank Uji', accountNumber: '1234567890', accountName: 'Nama Pemilik', actor: 'dev' };

describe('saldo dan top-up dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
  });

  after(async () => {
    await closePools();
  });

  test('createToken membuat kode 16 karakter dan menyimpan hanya hash', async () => {
    const token = await saldo.createToken({ amount: 50000, note: 'Token uji', actor: 'dev' });
    const compact = token.code.replace(/-/g, '');

    assert.equal(compact.length, 16);
    assert.match(compact, /^[2-9A-HJ-NP-Z]{16}$/);
    assert.equal(token.amount, 50000);

    const { rows } = await meta.query('SELECT token_hash, amount, note FROM portal_saldo_tokens WHERE id = $1', [token.id]);
    assert.equal(rows.length, 1);
    assert.match(rows[0].token_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(rows[0].token_hash, compact);
    assert.equal(Number(rows[0].amount), 50000);
    assert.equal(rows[0].note, 'Token uji');
  });

  test('redeemToken menambah saldo sekali dan mencatat entri token', async () => {
    await createUser('user_redeem');
    const token = await saldo.createToken({ amount: 25000, actor: 'dev' });

    const first = await saldo.redeemToken('user_redeem', token.code);
    assert.deepEqual(first, { amount: 25000, balance: 25000 });
    assert.equal(await saldo.getBalance('user_redeem'), 25000);

    const entries = await saldo.listEntries('user_redeem');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'token');
    assert.equal(entries[0].amount, 25000);
    assert.equal(entries[0].balanceAfter, 25000);

    await expectError(
      () => saldo.redeemToken('user_redeem', token.code.toLowerCase()),
      400,
      'Token tidak valid atau sudah tidak berlaku.',
    );
    assert.equal(await saldo.getBalance('user_redeem'), 25000);
    assert.equal((await saldo.listEntries('user_redeem')).length, 1);
  });

  test('redeemToken menolak kode salah dan format salah tanpa mengubah saldo', async () => {
    await createUser('user_wrong_code');

    await expectError(
      () => saldo.redeemToken('user_wrong_code', 'AAAA-AAAA-AAAA-AAAA'),
      400,
      'Token tidak valid atau sudah tidak berlaku.',
    );
    await expectError(
      () => saldo.redeemToken('user_wrong_code', 'bukan kode'),
      400,
      'Token tidak valid atau sudah tidak berlaku.',
    );

    assert.equal(await saldo.getBalance('user_wrong_code'), 0);
    assert.deepEqual(await saldo.listEntries('user_wrong_code'), []);
  });

  test('redeemToken memblokir lebih dari 10 kegagalan dalam 15 menit per akun', async () => {
    await createUser('user_limit');

    for (let i = 0; i < 10; i += 1) {
      await expectError(
        () => saldo.redeemToken('user_limit', 'BBBB-BBBB-BBBB-BBBB'),
        400,
        'Token tidak valid atau sudah tidak berlaku.',
      );
    }
    await expectError(
      () => saldo.redeemToken('user_limit', 'BBBB-BBBB-BBBB-BBBB'),
      429,
      'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.',
    );
  });

  test('adjustBalance menambah dan mengurangi saldo dengan balance_after yang benar', async () => {
    await createUser('user_adjust');

    const up = await saldo.adjustBalance({ username: 'user_adjust', amount: 50000, note: 'Kompensasi uji', actor: 'dev' });
    assert.equal(up.balance, 50000);
    const down = await saldo.adjustBalance({ username: 'user_adjust', amount: -15000, note: 'Potongan uji', actor: 'dev' });
    assert.equal(down.balance, 35000);
    assert.equal(await saldo.getBalance('user_adjust'), 35000);

    const entries = await saldo.listEntries('user_adjust');
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map((e) => e.amount), [-15000, 50000]);
    assert.deepEqual(entries.map((e) => e.balanceAfter), [35000, 50000]);
    assert.deepEqual(entries.map((e) => e.kind), ['adjust', 'adjust']);
    assert.deepEqual(entries.map((e) => e.note), ['Potongan uji', 'Kompensasi uji']);
  });

  test('adjustBalance menolak pengurangan yang membuat saldo negatif', async () => {
    await createUser('user_negatif');

    await expectError(
      () => saldo.adjustBalance({ username: 'user_negatif', amount: -1, note: 'Potongan uji', actor: 'dev' }),
      400,
      'Saldo tidak cukup untuk pengurangan ini.',
    );

    assert.equal(await saldo.getBalance('user_negatif'), 0);
    assert.deepEqual(await saldo.listEntries('user_negatif'), []);
  });

  test('adjustBalance membolehkan saldo developer negatif dan mencatat balance_after negatif', async () => {
    await createUser('dev_minus', 'developer');

    const r = await saldo.adjustBalance({ username: 'dev_minus', amount: -30000, note: 'Biaya operasional uji', actor: 'dev' });
    assert.equal(r.balance, -30000);
    assert.equal(await saldo.getBalance('dev_minus'), -30000);
    const entries = await saldo.listEntries('dev_minus');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].balanceAfter, -30000);
  });

  test('adjustBalance menolak nominal di luar MAX_AMOUNT', async () => {
    await createUser('user_max');

    await expectError(
      () => saldo.adjustBalance({ username: 'user_max', amount: saldo.MAX_AMOUNT + 1, note: 'Nominal besar', actor: 'dev' }),
      400,
      /Nominal harus bilangan bulat/,
    );
    await expectError(
      () => saldo.adjustBalance({ username: 'user_max', amount: -(saldo.MAX_AMOUNT + 1), note: 'Nominal besar', actor: 'dev' }),
      400,
      /Nominal harus bilangan bulat/,
    );

    const ok = await saldo.adjustBalance({ username: 'user_max', amount: saldo.MAX_AMOUNT, note: 'Batas maksimal', actor: 'dev' });
    assert.equal(ok.balance, saldo.MAX_AMOUNT);
    assert.equal((await saldo.listEntries('user_max')).length, 1);
  });

  test('createTopup ditolak dengan 503 sebelum rekening tujuan diatur', async () => {
    await createUser('user_bank');
    await expectError(
      () => saldo.createTopup({ username: 'user_bank', amount: 10000 }),
      503,
      'Rekening tujuan belum diatur. Top-up belum bisa dilakukan.',
    );

    const info = await saldo.addTopupBank({ ...bank, accountNumber: '1234-5678 90' });
    assert.equal(info.configured, true);
    assert.equal(info.accounts.length, 1);
    assert.deepEqual(
      { ...info.accounts[0], id: undefined },
      { id: undefined, bankName: 'Bank Uji', accountNumber: '1234567890', accountName: 'Nama Pemilik' },
    );
    await expectError(
      () => saldo.addTopupBank({ ...bank, accountNumber: '12345A678' }),
      400,
      'Nomor rekening harus angka 6 sampai 30 digit.',
    );
  });

  test('createTopup menerima kelipatan 1000 dalam rentang 10.000 sampai 10.000.000', async () => {
    await saldo.addTopupBank(bank);
    await createUser('user_amount');

    for (const amount of [9999, 10001, 10_000_001, 0, -1000, 1.5, '10000']) {
      await expectError(
        () => saldo.createTopup({ username: 'user_amount', amount }),
        400,
        /Nominal top-up harus kelipatan/,
      );
    }

    const min = await saldo.createTopup({ username: 'user_amount', amount: 10000 });
    assert.equal(min.baseAmount, 10000);
    const max = await saldo.createTopup({ username: 'user_amount', amount: 10_000_000 });
    assert.equal(max.baseAmount, 10_000_000);
  });

  test('createTopup membatasi 3 permintaan pending dan kode uniknya berbeda', async () => {
    await saldo.addTopupBank(bank);
    await createUser('user_pending');

    const items = [];
    for (const amount of [10000, 20000, 30000]) {
      items.push(await saldo.createTopup({ username: 'user_pending', amount }));
    }
    await expectError(
      () => saldo.createTopup({ username: 'user_pending', amount: 40000 }),
      400,
      'Masih ada top-up yang menunggu. Selesaikan atau batalkan dulu.',
    );

    const codes = items.map((t) => t.uniqueCode);
    assert.equal(new Set(codes).size, 3);
    for (const t of items) {
      assert.ok(t.uniqueCode >= 1 && t.uniqueCode <= 999);
      assert.equal(t.payableAmount, t.baseAmount + t.uniqueCode);
      assert.equal(t.status, 'pending');
    }
    assert.equal((await saldo.listTopups({ username: 'user_pending', pendingOnly: true })).length, 3);
  });

  test('confirmTopup menolak nominal salah lalu menambah saldo sebesar baseAmount', async () => {
    await saldo.addTopupBank(bank);
    await createUser('user_confirm');
    const topup = await saldo.createTopup({ username: 'user_confirm', amount: 25000 });

    await expectError(
      () => saldo.confirmTopup({ id: topup.id, received: topup.payableAmount + 1, actor: 'dev' }),
      400,
      /Nominal diterima harus tepat/,
    );
    assert.equal(await saldo.getBalance('user_confirm'), 0);
    assert.equal((await saldo.listTopups({ username: 'user_confirm' }))[0].status, 'pending');

    const result = await saldo.confirmTopup({ id: topup.id, received: topup.payableAmount, actor: 'dev' });
    assert.equal(result.balance, 25000);

    const paid = (await saldo.listTopups({ username: 'user_confirm' }))[0];
    assert.equal(paid.status, 'paid');
    assert.ok(paid.paidAt);
    assert.equal(paid.confirmedBy, 'dev');
    assert.equal(await saldo.getBalance('user_confirm'), 25000);
    assert.equal((await saldo.listTopups({ username: 'user_confirm', pendingOnly: true })).length, 0);

    const entries = await saldo.listEntries('user_confirm');
    assert.equal(entries.length, 1);
    assert.equal(entries[0].kind, 'topup');
    assert.equal(entries[0].amount, 25000);
    assert.equal(entries[0].balanceAfter, 25000);
  });

  test('cancelTopup berhasil untuk pemilik dan ditolak 404 untuk user lain', async () => {
    await saldo.addTopupBank(bank);
    await createUser('user_owner');
    await createUser('user_other');
    const topup = await saldo.createTopup({ username: 'user_owner', amount: 10000 });

    await expectError(
      () => saldo.cancelTopup({ id: topup.id, username: 'user_other', isDeveloper: false }),
      404,
      'Top-up tidak ditemukan.',
    );
    assert.deepEqual(await saldo.cancelTopup({ id: topup.id, username: 'user_owner', isDeveloper: false }), { cancelled: true });

    assert.equal((await saldo.listTopups({ username: 'user_owner' }))[0].status, 'cancelled');
    assert.equal((await saldo.listTopups({ username: 'user_owner', pendingOnly: true })).length, 0);
    assert.equal(await saldo.getBalance('user_owner'), 0);
  });

  test('listTopups menandai permintaan pending yang sudah lewat menjadi expired', async () => {
    await createUser('user_expired');
    await meta.query(
      `INSERT INTO portal_topups (username, base_amount, unique_code, payable_amount, status, expires_at)
       VALUES ($1, 10000, 777, 10777, 'pending', now() - interval '1 minute')`,
      ['user_expired'],
    );

    const list = await saldo.listTopups({ username: 'user_expired' });
    assert.equal(list.length, 1);
    assert.equal(list[0].status, 'expired');
    assert.equal((await saldo.listTopups({ username: 'user_expired', pendingOnly: true })).length, 0);
  });
});
