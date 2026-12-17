// Tes OAuth tanpa database: fungsi murni (PKCE, redirect_uri, challenge), metadata,
// dan jawaban error yang dijawab sebelum menyentuh database.
import './helpers/env.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { assertCodeChallenge, hashOAuthToken, normalizeRedirectUris, verifyPkce, generateAccessToken, OAUTH_ACCESS_PREFIX } from '../src/oauth.js';

const app = createApp();

describe('PKCE', () => {
  test('vektor uji RFC 7636 lolos, verifier salah ditolak', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    assert.equal(verifyPkce(verifier, challenge), true);
    assert.equal(verifyPkce(`${verifier}x`, challenge), false);
    assert.equal(verifyPkce('pendek', challenge), false);
  });

  test('code_challenge harus base64url 43-128 karakter', () => {
    assert.equal(assertCodeChallenge('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    assert.throws(() => assertCodeChallenge('pendek'), /code_challenge tidak valid/);
    assert.throws(() => assertCodeChallenge('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw+cM'), /code_challenge tidak valid/);
    assert.throws(() => assertCodeChallenge(undefined), /code_challenge tidak valid/);
  });
});

describe('redirect_uri', () => {
  test('HTTPS dan HTTP localhost diterima, duplikat dibuang', () => {
    assert.deepEqual(
      normalizeRedirectUris(['https://app.contoh.id/cb', 'http://localhost:8080/cb', 'https://app.contoh.id/cb']),
      ['https://app.contoh.id/cb', 'http://localhost:8080/cb'],
    );
    assert.deepEqual(normalizeRedirectUris('http://127.0.0.1:9000/cb'), ['http://127.0.0.1:9000/cb']);
  });

  test('HTTP ke host lain, fragmen, kredensial, dan daftar kosong ditolak', () => {
    assert.throws(() => normalizeRedirectUris(['http://contoh.id/cb']), /harus HTTPS/);
    assert.throws(() => normalizeRedirectUris(['https://contoh.id/cb#x']), /fragmen/);
    assert.throws(() => normalizeRedirectUris(['https://user:pw@contoh.id/cb']), /kredensial/);
    assert.throws(() => normalizeRedirectUris([]), /minimal satu/);
    assert.throws(() => normalizeRedirectUris(['bukan url']), /tidak valid/);
  });

  test('maksimal 5 redirect_uri per client', () => {
    const six = Array.from({ length: 6 }, (_, i) => `https://contoh.id/cb${i}`);
    assert.throws(() => normalizeRedirectUris(six), /Maksimal 5/);
  });
});

describe('token', () => {
  test('access token memakai prefix OAuth dan hanya hash yang dipakai sebagai kunci', () => {
    const token = generateAccessToken();
    assert.ok(token.startsWith(OAUTH_ACCESS_PREFIX));
    const hash = hashOAuthToken(token);
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.ok(!hash.includes(token));
    assert.equal(hashOAuthToken(token), hash);
  });
});

describe('endpoint OAuth tanpa database', () => {
  test('/mcp tanpa token menjawab 401 dengan challenge resource_metadata', async () => {
    const res = await app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
    const challenge = res.headers.get('www-authenticate') ?? '';
    assert.match(challenge, /^Bearer resource_metadata="http:\/\/localhost\/\.well-known\/oauth-protected-resource\/mcp"$/);
  });

  test('metadata protected resource menunjuk ke /mcp dan authorization server yang sama', async () => {
    const res = await app.request('/.well-known/oauth-protected-resource/mcp');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.resource, 'http://localhost/mcp');
    assert.deepEqual(body.authorization_servers, ['http://localhost']);
    assert.deepEqual(body.bearer_methods_supported, ['header']);
  });

  test('metadata authorization server memuat endpoint dan hanya PKCE S256 + public client', async () => {
    const res = await app.request('/.well-known/oauth-authorization-server');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.authorization_endpoint, 'http://localhost/oauth/authorize');
    assert.equal(body.token_endpoint, 'http://localhost/oauth/token');
    assert.equal(body.registration_endpoint, 'http://localhost/oauth/register');
    assert.equal(body.revocation_endpoint, 'http://localhost/oauth/revoke');
    assert.deepEqual(body.code_challenge_methods_supported, ['S256']);
    assert.deepEqual(body.token_endpoint_auth_methods_supported, ['none']);
  });

  test('origin publik mengikuti header proxy bila PORTAL_PUBLIC_ORIGIN kosong', { skip: config.publicOrigin ? 'PORTAL_PUBLIC_ORIGIN diset' : false }, async () => {
    const res = await app.request('/.well-known/oauth-protected-resource/mcp', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'cloud.finlup.id' },
    });
    assert.equal((await res.json()).resource, 'https://cloud.finlup.id/mcp');
  });

  test('registrasi client dengan redirect_uri HTTP non-localhost ditolak sebelum database', async () => {
    const res = await app.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Uji', redirect_uris: ['http://contoh.id/cb'] }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'invalid_client_metadata');
  });

  test('registrasi dengan auth method selain none ditolak', async () => {
    const res = await app.request('/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['https://contoh.id/cb'], token_endpoint_auth_method: 'client_secret_basic' }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'invalid_client_metadata');
  });

  test('grant_type tidak didukung ditolak dengan unsupported_grant_type', async () => {
    const res = await app.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=password&username=a&password=b',
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'unsupported_grant_type');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('revoke selalu 200 (RFC 7009) meski token kosong', async () => {
    const res = await app.request('/oauth/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: '',
    });
    assert.equal(res.status, 200);
  });

  test('consent API menolak tanpa sesi Clerk', async () => {
    const res = await app.request('/api/oauth/authorize?client_id=x');
    assert.equal(res.status, 401);
  });
});
