import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MCP_TOKEN_PREFIX,
  assertMcpReadSql,
  assertMcpWriteSql,
  assertSingleStatement,
  generateMcpToken,
  hashMcpToken,
} from '../src/mcp.js';
import { PortalError } from '../src/db.js';

const isPortalError = (status) => (err) => err instanceof PortalError && err.status === status;

test('hash token deterministik dan token acak berprefix mcp_', () => {
  const a = generateMcpToken();
  const b = generateMcpToken();
  assert.ok(a.startsWith(MCP_TOKEN_PREFIX));
  assert.notEqual(a, b);
  assert.equal(hashMcpToken(a), hashMcpToken(a));
  assert.notEqual(hashMcpToken(a), hashMcpToken(b));
});

test('assertSingleStatement hanya menerima satu statement', () => {
  assert.equal(assertSingleStatement('  SELECT 1;  '), 'SELECT 1');
  assert.throws(() => assertSingleStatement('SELECT 1; SELECT 2'), isPortalError(400));
  assert.throws(() => assertSingleStatement('   '), isPortalError(400));
});

test('tool read menerima SELECT/WITH/SHOW/EXPLAIN', () => {
  assert.equal(assertMcpReadSql('SELECT 1'), 'SELECT 1');
  assert.equal(assertMcpReadSql('WITH x AS (SELECT 1) SELECT * FROM x'), 'WITH x AS (SELECT 1) SELECT * FROM x');
  assert.equal(assertMcpReadSql('SHOW server_version'), 'SHOW server_version');
  assert.equal(assertMcpReadSql('EXPLAIN SELECT 1'), 'EXPLAIN SELECT 1');
});

test('tool read menolak perubahan data, SELECT INTO, dan fungsi berbahaya', () => {
  for (const sql of [
    'DELETE FROM t',
    'WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x',
    'SELECT * INTO baru FROM t',
    'SELECT pg_read_file(\'/etc/passwd\')',
    'EXPLAIN ANALYZE SELECT 1',
    'SELECT 1; DROP TABLE t',
  ]) {
    assert.throws(() => assertMcpReadSql(sql), isPortalError(400), sql);
  }
});

test('kata kunci di dalam string/komentar tidak dianggap perintah', () => {
  assert.equal(
    assertMcpReadSql("SELECT * FROM t WHERE catatan = 'drop table'"),
    "SELECT * FROM t WHERE catatan = 'drop table'",
  );
  assert.equal(
    assertMcpReadSql('SELECT 1 -- delete from t'),
    'SELECT 1 -- delete from t',
  );
  assert.equal(
    assertMcpWriteSql("INSERT INTO t (catatan) VALUES ('a;b')"),
    "INSERT INTO t (catatan) VALUES ('a;b')",
  );
});

test('tool write hanya menerima INSERT/UPDATE/DELETE tanpa DDL', () => {
  assert.equal(assertMcpWriteSql('INSERT INTO t (a) VALUES (1)'), 'INSERT INTO t (a) VALUES (1)');
  assert.equal(assertMcpWriteSql('UPDATE t SET a = 1 WHERE id = 2'), 'UPDATE t SET a = 1 WHERE id = 2');
  assert.equal(assertMcpWriteSql('DELETE FROM t WHERE id = 2'), 'DELETE FROM t WHERE id = 2');
  for (const sql of [
    'SELECT 1',
    'DELETE FROM t',
    'UPDATE t SET a = 1',
    'CREATE TABLE t (a int)',
    'ALTER TABLE t ADD COLUMN b int',
    'DROP TABLE t',
    'TRUNCATE t',
    'GRANT ALL ON t TO public',
    'DELETE FROM t; DROP TABLE t',
    "DELETE FROM t WHERE a = pg_read_file('/etc/passwd')",
  ]) {
    assert.throws(() => assertMcpWriteSql(sql), isPortalError(400), sql);
  }
});
