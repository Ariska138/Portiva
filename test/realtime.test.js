import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { canSubscribe, publish, subscribe, subscriberCount } from '../src/realtime.js';

// Sink SSE palsu: menyimpan semua data yang ditulis. end() memicu onClose seperti koneksi yang tertutup.
function fakeStream() {
  const events = new EventEmitter();
  const sink = {
    written: [],
    write(chunk) { sink.written.push(String(chunk)); return true; },
    end() { events.emit('close'); },
    onClose(fn) { events.on('close', fn); },
  };
  return sink;
}

// Timer heartbeat menahan proses tetap hidup. Cleanup selalu dijalankan walau asersi gagal.
test('publish hanya mengirim ke subscriber project yang sama', () => {
  const a = fakeStream();
  const b = fakeStream();
  const cleanupA = subscribe('proj_a', 'user1', a);
  const cleanupB = subscribe('proj_b', 'user1', b);
  try {
    assert.equal(typeof cleanupA, 'function');
    assert.equal(typeof cleanupB, 'function');

    publish('proj_a', { op: 'insert', table: 'orders' });

    assert.equal(a.written.length, 1);
    assert.match(a.written[0], /^event: change\n/);
    assert.match(a.written[0], /data: \{"op":"insert","table":"orders"\}\n\n$/);
    assert.equal(b.written.length, 0);
  } finally {
    cleanupA();
    cleanupB();
  }
});

test('cleanup melepas subscriber dan menghitung ulang jumlahnya', () => {
  const before = subscriberCount();
  const cleanup = subscribe('proj_c', 'user2', fakeStream());
  try {
    assert.equal(subscriberCount(), before + 1);
  } finally {
    cleanup();
  }
  assert.equal(subscriberCount(), before);
});

test('subscribe menolak koneksi melebihi batas per akun', () => {
  const cleanups = [];
  try {
    for (let i = 0; i < 6; i += 1) {
      cleanups.push(subscribe('proj_limit', 'user_limit', fakeStream()));
    }
    assert.ok(cleanups.every((c) => typeof c === 'function'));
    // Koneksi ke-7 dari akun yang sama ditolak.
    assert.equal(subscribe('proj_limit', 'user_limit', fakeStream()), null);
  } finally {
    cleanups.forEach((c) => c());
  }
});

test('canSubscribe mengikuti batas per akun', () => {
  const cleanups = [];
  try {
    assert.equal(canSubscribe('user_cek'), true);
    for (let i = 0; i < 6; i += 1) cleanups.push(subscribe('proj_cek', 'user_cek', fakeStream()));
    assert.equal(canSubscribe('user_cek'), false);
    assert.equal(canSubscribe('user_lain'), true);
  } finally {
    cleanups.forEach((c) => c());
  }
});
