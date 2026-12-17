// Backup sistem penuh: penjaga tanpa R2 (tidak ada yang dijalankan). Alur dump dan unggah butuh R2 dan database nyata; belum diuji otomatis.
import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSystemBackup } from '../src/system-backup.js';

test('backup sistem menolak dengan 503 bila R2 belum dikonfigurasi', async () => {
  await assert.rejects(runSystemBackup('manual', 'dev'), (err) => err.status === 503);
});
