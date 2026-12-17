// Editor data untuk database project. Semua operasi berjalan sebagai role project
// (SET ROLE), bukan sebagai admin, supaya hak akses sama dengan kredensial project.
import pg from 'pg';
import {
  PortalError,
  adminUrlFor,
  admin,
  findProject,
  logProject,
  qi,
  validateName,
} from './db.js';

// Dipakai juga oleh sql.js. Saat kuota terlampaui, penulisan lewat portal ditolak.
export function assertWritable(project) {
  if (project.status !== 'active') {
    throw new PortalError(403, 'Akses project dibatasi oleh kuota storage atau traffic. Lihat log project.');
  }
}

const clamp = (n, lo, hi) => Math.min(Math.max(Number(n) || lo, lo), hi);
const TEXT_TYPES = /^(text|character varying|character|varchar|char|citext)/;

// Antrean per role: satu operasi per role dalam satu waktu, supaya GRANT/REVOKE tidak saling bertabrakan.
const queues = new Map();
function serialize(key, fn) {
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  queues.set(key, run.catch(() => {}));
  return run;
}

export async function withProjectRole(project, fn) {
  return serialize(project.role_name, async () => {
    await admin.query(`GRANT ${qi(project.role_name)} TO CURRENT_USER`);
    const client = new pg.Client({ connectionString: adminUrlFor(project.db_name) });
    try {
      await client.connect().catch(() => {
        throw new PortalError(403, 'Portal tidak bisa membuka database ini.');
      });
      await client.query(`SET ROLE ${qi(project.role_name)}`);
      return await fn(client);
    } catch (err) {
      if (err.code === '42501') throw new PortalError(403, 'Role project tidak punya izin untuk operasi ini.');
      throw err;
    } finally {
      await client.end().catch(() => {});
      await admin.query(`REVOKE ${qi(project.role_name)} FROM CURRENT_USER`).catch(() => {});
    }
  });
}

async function tableMeta(client, table) {
  if (typeof table !== 'string' || table.length === 0 || table.length > 63) {
    throw new PortalError(400, 'Nama tabel tidak valid.');
  }
  const { rows: found } = await client.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname = $1`,
    [table],
  );
  if (found.length === 0) throw new PortalError(404, `Tabel "${table}" tidak ditemukan.`);

  const regclass = `${qi('public')}.${qi(table)}`;
  const { rows } = await client.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS notnull, pg_get_expr(d.adbin, d.adrelid) AS default_expr
     FROM pg_attribute a
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attnum`,
    [regclass],
  );
  const columns = rows as Array<{ name: string; type: string; notnull: boolean; default_expr: string | null }>;
  const { rows: pkRows } = await client.query(
    `SELECT a.attname AS name
     FROM pg_index i
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
     WHERE i.indrelid = $1::regclass AND i.indisprimary
     ORDER BY array_position(i.indkey, a.attnum)`,
    [regclass],
  );
  return {
    name: table,
    regclass,
    columns,
    colMap: new Map(columns.map((c) => [c.name, c])),
    pk: pkRows.map((r) => r.name),
  };
}

// Nilai dari form: '' untuk kolom non-teks dianggap NULL.
function coerce(col, value) {
  if (value === null || value === undefined) return null;
  if (value === '' && !TEXT_TYPES.test(col.type)) return null;
  return String(value);
}

function pkFrom(meta, pkObj) {
  if (!meta.pk.length) throw new PortalError(400, 'Tabel ini tidak punya primary key, jadi tidak bisa diubah atau dihapus dari portal.');
  if (!pkObj || typeof pkObj !== 'object') throw new PortalError(400, 'Primary key wajib dikirim.');
  return meta.pk.map((name) => {
    if (!(name in pkObj)) throw new PortalError(400, `Nilai primary key "${name}" wajib diisi.`);
    return { name, value: pkObj[name] === '' ? null : pkObj[name] };
  });
}

function pgToPortalError(err) {
  if (err instanceof PortalError) return err;
  if (/^22/.test(err.code ?? '')) return new PortalError(400, `Nilai tidak valid: ${err.message}`);
  if (/^23/.test(err.code ?? '')) return new PortalError(400, `Ditolak database: ${err.message}`);
  return err;
}

export async function describeTable(slug, table) {
  const project = await findProject(validateName(slug));
  return withProjectRole(project, async (c) => {
    const meta = await tableMeta(c, table);
    const { rows } = await c.query(
      `SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = $1
       ORDER BY indexname`,
      [meta.name],
    );
    return {
      table: meta.name,
      columns: meta.columns,
      primaryKey: meta.pk,
      indexes: rows.map((r) => ({ name: r.indexname, definition: r.indexdef })),
    };
  });
}

// Perkiraan jumlah baris. reltuples dari ANALYZE dipakai bila ada. Kalau tabel belum pernah di-ANALYZE
// (reltuples = -1), pakai n_live_tup dari statistik, yang terus diperbarui tanpa ANALYZE.
// Null hanya bila tidak ada keduanya.
export function rowEstimate(reltuples, liveTuples) {
  // Number(null) = 0, jadi null dan string kosong dianggap tidak ada.
  const toNumber = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const analyzed = toNumber(reltuples);
  if (Number.isFinite(analyzed) && analyzed >= 0) return analyzed;
  const live = toNumber(liveTuples);
  return Number.isFinite(live) && live >= 0 ? live : null;
}

export async function listTables(slug) {
  const project = await findProject(validateName(slug));
  return withProjectRole(project, async (c) => {
    const { rows } = await c.query(
      `SELECT c.relname AS name, c.reltuples::bigint AS est_rows, s.n_live_tup AS live_rows,
              c.relkind = 'p' AS partitioned,
              EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary) AS has_pk,
              (SELECT count(*) FROM pg_attribute a
                WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS column_count,
              pg_total_relation_size(c.oid) AS size_bytes
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
       ORDER BY c.relname`,
    );
    return rows.map((r) => ({
      name: r.name,
      estimatedRows: rowEstimate(r.est_rows, r.live_rows),
      columnCount: Number(r.column_count),
      sizeBytes: Number(r.size_bytes),
      editable: r.has_pk,
    }));
  });
}

export async function listRows(slug, table, { q = '', page = 1, limit = 25 } = {}) {
  const project = await findProject(validateName(slug));
  const lim = clamp(limit, 1, 100);
  const pg_page = clamp(page, 1, 1000000);
  const term = String(q ?? '').trim().slice(0, 100);
  return withProjectRole(project, async (c) => {
    const meta = await tableMeta(c, table);
    const params: any[] = [];
    let where = '';
    if (term && meta.columns.length) {
      params.push(`%${term.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
      where = 'WHERE ' + meta.columns.map((col) => `CAST(${qi(col.name)} AS text) ILIKE $1`).join(' OR ');
    }
    const order = meta.pk.length ? `ORDER BY ${meta.pk.map(qi).join(', ')}` : '';
    const { rows: countRows } = await c.query(`SELECT count(*)::bigint AS n FROM ${meta.regclass} ${where}`, params);
    const offset = (pg_page - 1) * lim;
    const dataParams = [...params, lim, offset];
    const { rows } = await c.query(
      `SELECT * FROM ${meta.regclass} ${where} ${order} LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams,
    );
    return {
      table: meta.name,
      columns: meta.columns.map((col) => ({ name: col.name, type: col.type, notnull: col.notnull, hasDefault: col.default_expr !== null })),
      pk: meta.pk,
      editable: meta.pk.length > 0,
      total: Number(countRows[0].n),
      page: pg_page,
      limit: lim,
      rows,
    };
  });
}

export async function insertRow(slug, table, values, actor) {
  assertWritable(await findProject(validateName(slug)));
  const project = await findProject(validateName(slug));
  return withProjectRole(project, async (c) => {
    const meta = await tableMeta(c, table);
    const input = values && typeof values === 'object' ? values : {};
    const entries = Object.entries(input).filter(([k]) => meta.colMap.has(k));
    const cols = entries.map(([k]) => qi(k));
    const params = entries.map(([k, v]) => coerce(meta.colMap.get(k), v));
    const placeholders = entries.map(([k], i) => `$${i + 1}::${meta.colMap.get(k)!.type}`);
    const sql = cols.length
      ? `INSERT INTO ${meta.regclass} (${cols.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`
      : `INSERT INTO ${meta.regclass} DEFAULT VALUES RETURNING *`;
    try {
      const { rows } = await c.query(sql, params);
      const pkText = meta.pk.map((k) => `${k}=${rows[0][k]}`).join(', ');
      await logProject(slug, 'data.insert', `${table}: 1 baris ditambah${pkText ? ` (${pkText})` : ''}`, { actor });
      return rows[0];
    } catch (err) {
      throw pgToPortalError(err);
    }
  });
}

export async function updateRow(slug, table, pkObj, values, actor) {
  assertWritable(await findProject(validateName(slug)));
  const project = await findProject(validateName(slug));
  return withProjectRole(project, async (c) => {
    const meta = await tableMeta(c, table);
    const pkList = pkFrom(meta, pkObj);
    const input = values && typeof values === 'object' ? values : {};
    const entries = Object.entries(input).filter(([k]) => meta.colMap.has(k) && !meta.pk.includes(k));
    if (!entries.length) throw new PortalError(400, 'Tidak ada kolom yang diubah.');
    const params: any[] = [];
    const sets = entries.map(([k, v]) => {
      params.push(coerce(meta.colMap.get(k), v));
      return `${qi(k)} = $${params.length}::${meta.colMap.get(k)!.type}`;
    });
    const wheres = pkList.map(({ name, value }) => {
      params.push(value === null ? null : String(value));
      return `${qi(name)} = $${params.length}::${meta.colMap.get(name)!.type}`;
    });
    try {
      await c.query('BEGIN');
      const { rows, rowCount } = await c.query(
        `UPDATE ${meta.regclass} SET ${sets.join(', ')} WHERE ${wheres.join(' AND ')} RETURNING *`,
        params,
      );
      if (rowCount !== 1) {
        await c.query('ROLLBACK');
        throw new PortalError(rowCount === 0 ? 404 : 409, rowCount === 0
          ? 'Baris tidak ditemukan (mungkin sudah dihapus).'
          : 'Primary key tidak unik, perubahan dibatalkan.');
      }
      await c.query('COMMIT');
      await logProject(slug, 'data.update', `${table}: ${entries.length} kolom diubah (${pkList.map((p) => `${p.name}=${p.value}`).join(', ')})`, { actor });
      return rows[0];
    } catch (err) {
      throw pgToPortalError(err);
    }
  });
}

export async function deleteRow(slug, table, pkObj, actor) {
  const project = await findProject(validateName(slug));
  return withProjectRole(project, async (c) => {
    const meta = await tableMeta(c, table);
    const pkList = pkFrom(meta, pkObj);
    const params = pkList.map(({ name, value }) => (value === null ? null : String(value)));
    const wheres = pkList.map(({ name }, i) => `${qi(name)} = $${i + 1}::${meta.colMap.get(name)!.type}`);
    try {
      await c.query('BEGIN');
      const { rowCount } = await c.query(`DELETE FROM ${meta.regclass} WHERE ${wheres.join(' AND ')}`, params);
      if (rowCount !== 1) {
        await c.query('ROLLBACK');
        throw new PortalError(rowCount === 0 ? 404 : 409, rowCount === 0
          ? 'Baris tidak ditemukan (mungkin sudah dihapus).'
          : 'Primary key tidak unik, hapus dibatalkan.');
      }
      await c.query('COMMIT');
      await logProject(slug, 'data.delete', `${table}: 1 baris dihapus (${pkList.map((p) => `${p.name}=${p.value}`).join(', ')})`, { level: 'warn', actor });
      return { deleted: true };
    } catch (err) {
      throw pgToPortalError(err);
    }
  });
}

// Baca baris untuk token API (/v1). Hanya filter kesetaraan `kolom = nilai`. Nama kolom dicek ke katalog,
// nilai dikirim sebagai parameter dengan cast ke tipe kolom. Mengambil limit+1 baris untuk tahu ada halaman berikutnya.
export async function readRowsForApi(slug, table, { filters = {}, limit = 25, offset = 0 }: { filters?: Record<string, string>; limit?: number; offset?: number } = {}) {
  const project = await findProject(validateName(slug));
  try {
    return await withProjectRole(project, async (c) => {
      const meta = await tableMeta(c, table);
      const params: any[] = [];
      const conds: string[] = [];
      for (const [name, value] of Object.entries(filters)) {
        const col = meta.colMap.get(name);
        if (!col) throw new PortalError(400, `Kolom "${name}" tidak ada di tabel ini.`);
        params.push(value);
        conds.push(`${qi(name)} = $${params.length}::${col.type}`);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const order = meta.pk.length ? `ORDER BY ${meta.pk.map(qi).join(', ')}` : '';
      params.push(limit + 1, offset);
      const { rows } = await c.query(
        `SELECT * FROM ${meta.regclass} ${where} ${order} LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      return {
        table: meta.name,
        pk: meta.pk,
        limit,
        offset,
        hasMore: rows.length > limit,
        rows: rows.slice(0, limit),
      };
    });
  } catch (err) {
    throw pgToPortalError(err);
  }
}
