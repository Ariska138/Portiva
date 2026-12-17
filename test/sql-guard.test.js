// Guard query /query: pembatasan tabel token dan aturan WHERE untuk UPDATE/DELETE. Murni (tanpa database).
import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guardQuerySql } from '../src/sql-guard.ts';

const SCHEMA = 'it_learning';
const allow = (sql, tables) => guardQuerySql(sql, { allowedTables: tables, schema: SCHEMA });
const rejects = (promise, status, pattern) =>
  promise.then(
    () => assert.fail('seharusnya ditolak'),
    (err) => {
      assert.equal(err.status, status, err.message);
      if (pattern) assert.match(err.message, pattern);
    },
  );

test('tanpa daftar tabel: semua tabel diizinkan (perilaku lama)', async () => {
  await allow('SELECT * FROM secret_table', null);
  await allow('SELECT * FROM products p JOIN orders o ON o.pid = p.id', null);
});

test('daftar tabel: SELECT pada tabel yang diizinkan lolos', async () => {
  await allow('SELECT id, title FROM products WHERE id = $1', ['products']);
  await allow('SELECT * FROM public.products', ['products']);
});

test('daftar tabel: tabel lain ditolak, termasuk di JOIN dan subquery', async () => {
  await rejects(allow('SELECT * FROM users', ['products']), 403, /"users"/);
  await rejects(allow('SELECT * FROM products p JOIN users u ON u.id = p.owner', ['products']), 403, /"users"/);
  await rejects(allow('SELECT * FROM products WHERE id IN (SELECT user_id FROM sessions)', ['products']), 403, /"sessions"/);
});

test('daftar tabel: CTE dengan nama sendiri tidak dihitung sebagai tabel, tetapi isinya diperiksa', async () => {
  await allow('WITH x AS (SELECT * FROM products) SELECT * FROM x', ['products']);
  await rejects(allow('WITH x AS (SELECT * FROM users) SELECT * FROM x', ['products']), 403, /"users"/);
});

test('daftar tabel: skema lain ditolak, skema project dan public diterima', async () => {
  await rejects(allow('SELECT * FROM other.products', ['products']), 403, /Skema/);
  await allow(`SELECT * FROM ${SCHEMA}.products`, ['products']);
});

test('daftar tabel: INSERT, UPDATE, DELETE ke tabel lain ditolak', async () => {
  await rejects(allow("INSERT INTO users (name) VALUES ('x')", ['products']), 403, /"users"/);
  await rejects(allow('UPDATE users SET name = $1 WHERE id = $2', ['products']), 403, /"users"/);
  await rejects(allow('DELETE FROM users WHERE id = 1', ['products']), 403, /"users"/);
});

test('DML pada tabel yang diizinkan dengan WHERE lolos', async () => {
  await allow('UPDATE products SET title = $1 WHERE id = $2', ['products']);
  await allow('DELETE FROM products WHERE id = $1', ['products']);
  await allow('INSERT INTO products (title) VALUES ($1)', ['products']);
});

test('UPDATE dan DELETE tanpa WHERE ditolak (400)', async () => {
  await rejects(allow('DELETE FROM products', null), 400, /DELETE wajib memakai WHERE/);
  await rejects(allow('UPDATE products SET title = $1', null), 400, /UPDATE wajib memakai WHERE/);
});

test('WHERE yang tidak merujuk kolom ditolak (1=1, true, parameter saja)', async () => {
  await rejects(allow('DELETE FROM products WHERE 1 = 1', null), 400, /merujuk kolom/);
  await rejects(allow('UPDATE products SET title = $1 WHERE true', null), 400, /merujuk kolom/);
  await rejects(allow('DELETE FROM products WHERE $1', null), 400, /merujuk kolom/);
  await allow('DELETE FROM products WHERE id IS NOT NULL', null);
  await allow('DELETE FROM products WHERE id IN (SELECT product_id FROM old_items)', null);
});

test('DELETE tanpa WHERE di dalam CTE juga ditolak', async () => {
  await rejects(allow('WITH d AS (DELETE FROM products RETURNING id) SELECT * FROM d', null), 400, /DELETE wajib/);
});

test('sintaks tidak valid ditolak sebagai 400 tanpa membocorkan detail parser', async () => {
  await rejects(allow('SELECT FROM WHERE ((', null), 400, /Sintaks SQL tidak valid/);
});

test('WHERE 1=1 di dalam CTE ditolak', async () => {
  await rejects(allow('WITH d AS (DELETE FROM products WHERE 1 = 1 RETURNING id) SELECT * FROM d', null), 400, /merujuk kolom/);
});

test('token read (readOnly) ditolak 403 untuk tulis apa pun, termasuk INSERT dan DELETE di CTE', async () => {
  const ro = (sql) => guardQuerySql(sql, { allowedTables: null, schema: SCHEMA, readOnly: true });
  await rejects(ro('with x as (select 1) delete from products'), 403, /hanya boleh membaca/);
  await rejects(ro("insert into products (title) values ('x')"), 403, /hanya boleh membaca/);
  await rejects(ro('with w as (insert into products (title) values ($1) returning id) select * from w'), 403, /hanya boleh membaca/);
  await guardQuerySql('select id from products where id = $1', { allowedTables: null, schema: SCHEMA, readOnly: true });
});

test('INSERT tanpa WHERE tetap boleh untuk token tulis', async () => {
  await allow("INSERT INTO products (title) VALUES ('x')", null);
});
