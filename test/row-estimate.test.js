// Perkiraan jumlah baris di daftar tabel: reltuples dari ANALYZE, lalu n_live_tup dari statistik.
import './helpers/env.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { rowEstimate } from '../src/editor.ts';

describe('rowEstimate', () => {
  test('memakai reltuples bila tabel sudah pernah di-ANALYZE', () => {
    assert.equal(rowEstimate(42, 7), 42);
    assert.equal(rowEstimate(0, 5), 0);
  });

  test('tabel belum di-ANALYZE (reltuples -1) memakai n_live_tup', () => {
    assert.equal(rowEstimate(-1, 12), 12);
    assert.equal(rowEstimate(-1, 0), 0);
  });

  test('null hanya bila tidak ada reltuples maupun statistik', () => {
    assert.equal(rowEstimate(-1, null), null);
    assert.equal(rowEstimate(-1, undefined), null);
    assert.equal(rowEstimate(null, null), null);
  });

  test('nilai dari database yang berupa string angka tetap dibaca', () => {
    assert.equal(rowEstimate('-1', '3'), 3);
    assert.equal(rowEstimate('10', '3'), 10);
  });
});
