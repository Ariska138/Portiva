// Endpoint query per subdomain (<project>.db.finlup.id): aturan murni dan penolakan sebelum database.
import './helpers/env.js';
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accessKindForScope, httpStatusForPgCode, isSingleStatement, parseQueryBody, projectFromHost, startsReadOnly,
  QUERY_MAX_PARAMS, QUERY_MAX_SQL_LENGTH, hostLabelForSlug,
} from '../src/api-query.ts';
import { createApp } from '../src/app.ts';

const BASE = 'db.finlup.id';

describe('projectFromHost', () => {
  test('mengambil slug dari subdomain', () => {
    assert.equal(projectFromHost('it-learning.db.finlup.id', BASE), 'it_learning');
    assert.equal(projectFromHost('uji.db.finlup.id', BASE), 'uji');
    assert.equal(projectFromHost('IT-Learning.DB.finlup.id:443', BASE), 'it_learning');
  });
  test('menolak host di luar domain dasar atau bentuk yang salah', () => {
    assert.equal(projectFromHost('db.finlup.id', BASE), null);
    assert.equal(projectFromHost('cloud.finlup.id', BASE), null);
    assert.equal(projectFromHost('a.b.db.finlup.id', BASE), null);
    assert.equal(projectFromHost('x.db.finlup.id.evil.com', BASE), null);
    assert.equal(projectFromHost('-bad.db.finlup.id', BASE), null);
    assert.equal(projectFromHost('it_learning.db.finlup.id', BASE), null);
    assert.equal(projectFromHost('', BASE), null);
    assert.equal(projectFromHost(undefined, BASE), null);
  });
});

test('hostLabelForSlug kebalikan dari projectFromHost', () => {
  assert.equal(hostLabelForSlug('it_learning'), 'it-learning');
  assert.equal(projectFromHost(`${hostLabelForSlug('it_learning')}.${BASE}`, BASE), 'it_learning');
});

describe('aturan query', () => {
  test('scope read memakai role visitor, read_write memakai role app', () => {
    assert.equal(accessKindForScope('read'), 'visitor');
    assert.equal(accessKindForScope('read_write'), 'app');
  });

  test('hanya satu statement yang diizinkan', () => {
    assert.equal(isSingleStatement('select 1;'), true);
    assert.equal(isSingleStatement('select 1'), true);
    assert.equal(isSingleStatement('select 1; drop table siswa'), false);
    assert.equal(isSingleStatement('select 1;;'), false);
    assert.equal(isSingleStatement('   '), false);
  });

  test('pemeriksaan read-only untuk scope read', () => {
    assert.equal(startsReadOnly('  SELECT * FROM siswa'), true);
    assert.equal(startsReadOnly('with x as (select 1) select * from x'), true);
    assert.equal(startsReadOnly('insert into siswa values (1)'), false);
  });

  test('parseQueryBody menolak input yang tidak valid', () => {
    assert.throws(() => parseQueryBody({ sql: '' }), /sql wajib/);
    assert.throws(() => parseQueryBody({ sql: 'x'.repeat(QUERY_MAX_SQL_LENGTH + 1) }), /sql wajib/);
    assert.throws(() => parseQueryBody({ sql: 'select 1; select 2' }), /Hanya satu statement/);
    assert.throws(() => parseQueryBody({ sql: 'select $1', params: 'x' }), /params harus/);
    assert.throws(() => parseQueryBody({ sql: 'select $1', params: new Array(QUERY_MAX_PARAMS + 1).fill(1) }), /params harus/);
    assert.throws(() => parseQueryBody({ sql: 'select $1', params: [{ a: 1 }] }), /params hanya boleh/);
    assert.throws(() => parseQueryBody({ sql: 'select $1', params: [Number.NaN] }), /params hanya boleh/);
  });

  test('parseQueryBody menerima input valid', () => {
    assert.deepEqual(parseQueryBody({ sql: 'select $1, $2', params: ['a', 1] }), { sql: 'select $1, $2', params: ['a', 1] });
    assert.deepEqual(parseQueryBody({ sql: 'select 1' }), { sql: 'select 1', params: [] });
  });

  test('kode error PostgreSQL dipetakan ke status HTTP', () => {
    assert.equal(httpStatusForPgCode('23505'), 409);
    assert.equal(httpStatusForPgCode('57014'), 408);
    assert.equal(httpStatusForPgCode('42601'), 400);
    assert.equal(httpStatusForPgCode('22P02'), 400);
    assert.equal(httpStatusForPgCode('28P01'), 500);
    assert.equal(httpStatusForPgCode(undefined), 500);
  });
});

describe('route POST /query', () => {
  const app = createApp();

  test('Host tanpa project dijawab 404 (bukan halaman aplikasi)', async () => {
    const res = await app.request('/query', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"sql":"select 1"}' });
    assert.equal(res.status, 404);
  });

  test('project di Host tanpa token ditolak 401 sebelum menyentuh database', async () => {
    const res = await app.request('/query', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'uji.db.finlup.id' },
      body: '{"sql":"select 1"}',
    });
    assert.equal(res.status, 401);
  });
});
