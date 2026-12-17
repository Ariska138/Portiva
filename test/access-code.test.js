// Pembacaan kode penolakan akses (403 requireAuth) di klien: menentukan halaman yang ditampilkan.
import test from 'node:test';
import assert from 'node:assert/strict';

test('accessCodeOf membaca code status akun dari respons 403', async () => {
  const { accessCodeOf } = await import('../src/client/lib/errors.ts');
  const { ApiError } = await import('../src/client/lib/api.ts');
  assert.equal(accessCodeOf(new ApiError(403, 'x', { error: 'x', code: 'waiting' })), 'waiting');
  assert.equal(accessCodeOf(new ApiError(403, 'x', { error: 'x', code: 'blocked' })), 'blocked');
  assert.equal(accessCodeOf(new ApiError(403, 'x', { error: 'x', code: 'not_registered' })), 'not_registered');
});

test('accessCodeOf mengembalikan null untuk error yang bukan penolakan akses', async () => {
  const { accessCodeOf } = await import('../src/client/lib/errors.ts');
  const { ApiError } = await import('../src/client/lib/api.ts');
  assert.equal(accessCodeOf(new ApiError(403, 'x', { error: 'Hanya developer' })), null);
  assert.equal(accessCodeOf(new ApiError(403, 'x', { error: 'x', code: 'accepted' })), null);
  assert.equal(accessCodeOf(new ApiError(500, 'x', { error: 'x', code: 'waiting' })), null);
  assert.equal(accessCodeOf(new Error('jaringan')), null);
  assert.equal(accessCodeOf(undefined), null);
});
