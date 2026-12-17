// /llms.txt: dokumen indeks untuk agent AI. Dilayani dari public/ (tanpa login). Tes unit tanpa database.
import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

test('/llms.txt dilayani sebagai teks tanpa login dan memuat tautan spesifikasi OpenAPI', async () => {
  const res = await createApp().request('/llms.txt');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/plain/);
  const body = await res.text();
  assert.match(body, /https:\/\/cloud\.finlup\.id\/openapi\/token-api\.json/);
  assert.match(body, /Authorization: Bearer/);
});

test('/llms.txt tidak memuat rahasia (pola token atau connection string)', async () => {
  const body = await (await createApp().request('/llms.txt')).text();
  assert.doesNotMatch(body, /pgp_(pj|oa)_[A-Za-z0-9]{8,}/);
  assert.doesNotMatch(body, /postgres(ql)?:\/\/[^\s]*:[^\s]*@/);
  assert.doesNotMatch(body, /mcp_[A-Za-z0-9]{8,}/);
});
