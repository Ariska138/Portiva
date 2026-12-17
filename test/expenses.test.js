import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOURS_PER_MONTH, TARIFF_PER_HOUR, idrAmount } from '../src/expenses.js';

test('idrAmount untuk nominal rupiah tanpa pajak sama dengan nominal', () => {
  assert.equal(idrAmount({ amount: 50000, taxPct: 0, fxRate: 1 }), 50000);
});

test('idrAmount untuk USD mengalikan kurs dan PPN', () => {
  const v = idrAmount({ amount: 10, taxPct: 10, fxRate: 16000 });
  assert.ok(Math.abs(v - 176000) < 1e-6, `nilai ${v}`);
});

test('tarif usulan naik seiring ukuran storage dan dasar 720 jam per bulan', () => {
  const rates = TARIFF_PER_HOUR.map((t) => t.rate);
  assert.deepEqual(rates, [...rates].sort((a, b) => a - b));
  assert.equal(HOURS_PER_MONTH, 720);
});
