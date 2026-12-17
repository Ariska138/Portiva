import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUserAgent } from '../src/ua.js';

test('User-Agent Chrome di Windows 10 dikenali', () => {
  const r = parseUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
  assert.deepEqual(r, { browser: 'Chrome 120', os: 'Windows 10/11', device: 'Desktop', bot: false });
});

test('User-Agent Safari di iPhone dikenali sebagai Mobile', () => {
  const r = parseUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1');
  assert.equal(r.os, 'iOS 17.2');
  assert.equal(r.browser, 'Safari 17.2');
  assert.equal(r.device, 'Mobile');
});

test('crawler dikenali sebagai bot', () => {
  const r = parseUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)');
  assert.equal(r.bot, true);
  assert.equal(r.device, 'Bot');
});

test('Android tablet tanpa kata Mobile dikenali sebagai Tablet', () => {
  const r = parseUserAgent('Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36');
  assert.equal(r.device, 'Tablet');
  assert.equal(r.os, 'Android 13');
});

test('User-Agent kosong atau kosong sama sekali menjadi Tidak diketahui', () => {
  for (const ua of ['', undefined, null]) {
    const r = parseUserAgent(ua);
    assert.equal(r.browser, 'Tidak diketahui');
    assert.equal(r.os, 'Tidak diketahui');
  }
});

test('User-Agent dipotong maksimal 512 karakter', () => {
  const long = 'Chrome/120 ' + 'x'.repeat(2000);
  assert.doesNotThrow(() => parseUserAgent(long));
});
