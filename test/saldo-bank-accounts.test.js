// Daftar rekening tujuan top-up dengan database nyata (butuh PG_TEST_ADMIN_URL).
import { skipIntegration, skipReason, setupDatabase, resetTables, createUser, closePools, saldo } from './integration/helpers.js';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

const bank = { bankName: 'Bank Uji', accountNumber: '1234567890', accountName: 'Nama Pemilik', actor: 'dev' };

async function expectError(fn, status, message) {
  await assert.rejects(fn, (err) => {
    assert.equal(err.status, status);
    assert.equal(err.message, message);
    return true;
  });
}

describe('daftar rekening tujuan top-up dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
  });

  after(async () => {
    await closePools();
  });

  test('beberapa rekening bisa ditambah, diubah, dan dihapus; top-up mencatat rekening yang dipilih', async () => {
    await saldo.addTopupBank({ ...bank, bankName: 'BCA', actor: 'dev' });
    const info = await saldo.addTopupBank({ bankName: 'BRI', accountNumber: '987654321', accountName: 'Pemilik Dua', actor: 'dev' });
    assert.equal(info.accounts.length, 2);
    const [first, second] = info.accounts;
    await createUser('user_pilih');
    const t = await saldo.createTopup({ username: 'user_pilih', amount: 10000, bankId: second.id });
    assert.match(t.bankInfo, /^BRI 987654321 a\.n\. Pemilik Dua$/);
    const fallback = await saldo.createTopup({ username: 'user_pilih', amount: 20000 });
    assert.match(fallback.bankInfo, /^BCA 1234567890/);
    await expectError(() => saldo.createTopup({ username: 'user_pilih', amount: 30000, bankId: 'tidak-ada' }), 400,
      'Rekening tujuan tidak ditemukan. Pilih rekening lain.');

    const updated = await saldo.updateTopupBank({ id: first.id, ...bank, bankName: 'BCA Syariah', actor: 'dev' });
    assert.equal(updated.accounts[0].bankName, 'BCA Syariah');
    await expectError(() => saldo.updateTopupBank({ id: 'tidak-ada', ...bank, actor: 'dev' }), 404, 'Rekening tidak ditemukan.');

    const removed = await saldo.deleteTopupBank({ id: first.id, actor: 'dev' });
    assert.equal(removed.accounts.length, 1);
    assert.equal(removed.accounts[0].id, second.id);
  });
});
