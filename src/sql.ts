// Pembuatan tabel (lewat form) dan menjalankan SQL bebas di database project.
// Keduanya berjalan sebagai role project (lihat withProjectRole di editor.js).
import { PortalError, findProject, logProject, qi, validateName } from './db.js';
import { assertWritable, withProjectRole } from './editor.js';

const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;
const NUMERIC_RE = /^-?\d+(\.\d+)?$/;
const MAX_SQL = 20000;
const MAX_ROWS = 500;

// Daftar tipe yang diizinkan untuk form pembuatan tabel. Nilainya literal dari kode, bukan input user.
const TYPES = new Map([
  ['text', 'text'],
  ['varchar(255)', 'varchar(255)'],
  ['integer', 'integer'],
  ['bigint', 'bigint'],
  ['numeric', 'numeric'],
  ['boolean', 'boolean'],
  ['date', 'date'],
  ['timestamptz', 'timestamptz'],
  ['uuid', 'uuid'],
  ['jsonb', 'jsonb'],
]);

const ql = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// Default yang diizinkan: none | now | uuid | literal (nilai dicek sesuai tipe).
function defaultExpr(type, def) {
  if (!def || !def.mode || def.mode === 'none') return '';
  if (def.mode === 'now') {
    if (!['date', 'timestamptz'].includes(type)) throw new PortalError(400, `Default "now" tidak cocok untuk tipe ${type}.`);
    return ' DEFAULT CURRENT_TIMESTAMP';
  }
  if (def.mode === 'uuid') {
    if (type !== 'uuid') throw new PortalError(400, 'Default "uuid" hanya untuk tipe uuid.');
    return ' DEFAULT gen_random_uuid()';
  }
  if (def.mode === 'literal') {
    const v = String(def.value ?? '');
    if (['integer', 'bigint', 'numeric'].includes(type)) {
      if (!NUMERIC_RE.test(v)) throw new PortalError(400, `Default "${v}" bukan angka untuk tipe ${type}.`);
      return ` DEFAULT ${v}`;
    }
    if (type === 'boolean') {
      if (!['true', 'false'].includes(v)) throw new PortalError(400, 'Default boolean harus true atau false.');
      return ` DEFAULT ${v}`;
    }
    return ` DEFAULT ${ql(v)}::${TYPES.get(type)}`;
  }
  throw new PortalError(400, 'Mode default tidak dikenal.');
}

// Saat kuota terlampaui, hanya baca dan hapus data yang diizinkan (lewat portal).
// Login langsung ke database sudah dicabut oleh pemeriksa kuota (lihat quota.js).
export async function createTable(slug, body, actor) {
  const project = await findProject(validateName(slug));
  assertWritable(project);
  const table = body?.name;
  if (typeof table !== 'string' || !NAME_RE.test(table)) {
    throw new PortalError(400, 'Nama tabel: huruf kecil, angka, underscore, diawali huruf (maks 63 karakter).');
  }
  const cols = Array.isArray(body?.columns) ? body.columns : [];
  if (cols.length === 0 || cols.length > 50) throw new PortalError(400, 'Tabel butuh 1 sampai 50 kolom.');

  const seen = new Set();
  const defs: string[] = [];
  const pk: string[] = [];
  for (const col of cols) {
    const name = col?.name;
    if (typeof name !== 'string' || !NAME_RE.test(name)) {
      throw new PortalError(400, `Nama kolom "${name ?? ''}" tidak valid.`);
    }
    if (seen.has(name)) throw new PortalError(400, `Kolom "${name}" dobel.`);
    seen.add(name);
    if (!TYPES.has(col.type)) throw new PortalError(400, `Tipe "${col.type}" tidak didukung.`);
    const notNull = col.pk === true || col.nullable === false;
    defs.push(`${qi(name)} ${TYPES.get(col.type)}${notNull ? ' NOT NULL' : ''}${defaultExpr(col.type, col.default)}`);
    if (col.pk === true) pk.push(qi(name));
  }
  if (pk.length) defs.push(`PRIMARY KEY (${pk.join(', ')})`);
  const ddl = `CREATE TABLE ${qi('public')}.${qi(table)} (\n  ${defs.join(',\n  ')}\n)`;

  return withProjectRole(project, async (c) => {
    const { rows } = await c.query(
      `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = $1`,
      [table],
    );
    if (rows.length) throw new PortalError(409, `Tabel "${table}" sudah ada.`);
    try {
      await c.query(ddl);
    } catch (err) {
      if (err.code) throw new PortalError(400, err.message);
      throw err;
    }
    await logProject(slug, 'table.create', `Tabel "${table}" dibuat (${cols.length} kolom${pk.length ? ', ada primary key' : ', tanpa primary key'})`, { actor });
    return { table, columns: cols.length, primaryKey: pk.length > 0 };
  });
}

// Saat over_quota, hanya pernyataan yang tidak menambah data yang lolos. WITH dan SELECT ... INTO
// ditolak karena bisa menulis. Ini pemeriksaan sederhana di portal; pembatasan utamanya ada di login role.
const READ_OR_DELETE = /^\s*(select|delete|truncate|drop|show|explain)\b/i;
function assertSqlAllowed(project, text) {
  if (project.status === 'active') return;
  const statements = text.split(';').map((s) => s.trim()).filter(Boolean);
  const ok = statements.every((s) => READ_OR_DELETE.test(s) && !/\binto\b/i.test(s));
  if (!ok) {
    throw new PortalError(403, 'Akses dibatasi (kuota storage atau traffic): hanya SELECT dan penghapusan data yang diizinkan.');
  }
}

// readOnly: jalankan dalam transaksi READ ONLY. Dipakai tool MCP read supaya
// bypass guard sekalipun tetap tidak bisa menulis (termasuk lewat fungsi).
export async function runSql(slug, sql, actor, { readOnly = false } = {}) {
  const project = await findProject(validateName(slug));
  const text = typeof sql === 'string' ? sql : '';
  if (!text.trim()) throw new PortalError(400, 'SQL kosong.');
  if (text.length > MAX_SQL) throw new PortalError(400, `SQL terlalu panjang (maks ${MAX_SQL} karakter).`);
  assertSqlAllowed(project, text);

  return withProjectRole(project, async (c) => {
    const started = Date.now();
    if (readOnly) {
      await c.query('BEGIN TRANSACTION READ ONLY');
      await c.query("SET LOCAL statement_timeout = '15s'");
    } else {
      await c.query("SET statement_timeout = '15s'");
    }
    let res;
    try {
      res = await c.query(text);
      if (readOnly) await c.query('COMMIT');
    } catch (err) {
      if (readOnly) await c.query('ROLLBACK').catch(() => {});
      if (!err.code) throw err;
      const pos = err.position ? ` (posisi ${err.position})` : '';
      await logProject(slug, 'sql.run', `Gagal${pos}: ${err.message.slice(0, 120)}`, { level: 'warn', actor });
      throw new PortalError(400, `${err.message}${pos}`);
    }
    // Multi-statement: hasil yang ditampilkan adalah statement terakhir.
    const last = Array.isArray(res) ? res[res.length - 1] : res;
    const fields = (last.fields ?? []).map((f) => f.name);
    const rows = last.rows ?? [];
    const durationMs = Date.now() - started;
    await logProject(slug, 'sql.run', `${last.command ?? 'SQL'} OK (${rows.length || last.rowCount || 0} baris, ${durationMs} ms): ${text.trim().slice(0, 80)}`, { actor });
    return {
      command: last.command,
      rowCount: last.rowCount ?? rows.length,
      fields,
      rows: rows.slice(0, MAX_ROWS),
      truncated: rows.length > MAX_ROWS,
      durationMs,
    };
  });
}
