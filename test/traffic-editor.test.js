import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentPeriod, TRAFFIC_LIMIT_BYTES, TRAFFIC_WARN_RATIO } from '../src/traffic.js';
import { assertWritable } from '../src/editor.js';
import { PortalError } from '../src/db.js';

test('currentPeriod memakai format YYYY-MM dalam UTC', () => {
  assert.equal(currentPeriod(new Date('2026-12-01T00:00:00Z')), '2026-12');
  // Pergantian bulan dihitung dari UTC, bukan zona lokal.
  assert.equal(currentPeriod(new Date('2026-12-31T23:30:00Z')), '2026-12');
  assert.equal(currentPeriod(new Date('2027-01-01T00:30:00Z')), '2027-01');
});

test('batas traffic default 10 GB dan peringatan pada 80 persen', () => {
  assert.equal(TRAFFIC_LIMIT_BYTES, 10 * 1024 ** 3);
  assert.equal(TRAFFIC_WARN_RATIO, 0.8);
});

test('assertWritable mengizinkan project aktif', () => {
  assert.doesNotThrow(() => assertWritable({ status: 'active' }));
});

test('assertWritable menolak project yang kena kuota storage atau traffic', () => {
  for (const status of ['over_quota', 'over_traffic']) {
    assert.throws(
      () => assertWritable({ status }),
      (e) => e instanceof PortalError && e.status === 403,
      status,
    );
  }
});
