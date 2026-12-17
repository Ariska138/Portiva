// Pemeriksaan AST untuk query /query (token API project). Berlaku sebelum SQL dikirim ke database.
// Dua aturan:
// 1. Token dengan daftar `tables` hanya boleh menyentuh tabel di daftar itu (di SELECT, JOIN, subquery, CTE, maupun DML).
// 2. UPDATE dan DELETE wajib punya WHERE, termasuk yang ada di dalam CTE.
// Pemeriksaan ini lapisan tambahan. Hak akhir tetap ditegakkan role database (`_app` dan `_visitor`).
import { parse } from 'libpg-query';
import { PortalError } from './db.js';

type Node = Record<string, unknown>;

export interface QueryFacts {
  // Setiap rujukan tabel: nama dan skema (null bila tidak ditulis).
  tables: { relname: string; schemaname: string | null }[];
  // Nama CTE (WITH x AS ...). Rujukan tanpa skema ke nama ini adalah CTE, bukan tabel.
  ctes: Set<string>;
  // Pernyataan tulis (INSERT, UPDATE, DELETE), termasuk di dalam CTE. hasWhere hanya bermakna untuk UPDATE dan DELETE.
  writes: { kind: 'INSERT' | 'UPDATE' | 'DELETE'; hasWhere: boolean }[];
}

// Apakah sebuah subtree memuat referensi kolom. WHERE tanpa kolom (1=1, true, $1) selalu sama untuk semua baris,
// jadi UPDATE/DELETE dengan kondisi seperti itu menyentuh seluruh tabel.
function containsColumnRef(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(containsColumnRef);
  if (!node || typeof node !== 'object') return false;
  const obj = node as Node;
  if ('ColumnRef' in obj) return true;
  return Object.values(obj).some(containsColumnRef);
}

// Mengumpulkan fakta dari seluruh pohon, termasuk subquery dan CTE.
export function collectQueryFacts(tree: unknown): QueryFacts {
  const facts: QueryFacts = { tables: [], ctes: new Set(), writes: [] };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Node;
    if (obj.RangeVar && typeof obj.RangeVar === 'object') {
      const rv = obj.RangeVar as { relname?: unknown; schemaname?: unknown };
      if (typeof rv.relname === 'string') {
        facts.tables.push({ relname: rv.relname, schemaname: typeof rv.schemaname === 'string' ? rv.schemaname : null });
      }
    }
    if (obj.CommonTableExpr && typeof obj.CommonTableExpr === 'object') {
      const name = (obj.CommonTableExpr as { ctename?: unknown }).ctename;
      if (typeof name === 'string') facts.ctes.add(name);
    }
    // Target INSERT, UPDATE, dan DELETE disimpan langsung di `relation` (tanpa pembungkus RangeVar).
    // Rujukan di FROM/JOIN memakai pembungkus `RangeVar`. Keduanya harus diperiksa.
    for (const key of ['relation', 'rel'] as const) {
      const target = obj[key] as { relname?: unknown; schemaname?: unknown } | undefined;
      if (target && typeof target === 'object' && typeof target.relname === 'string') {
        facts.tables.push({ relname: target.relname, schemaname: typeof target.schemaname === 'string' ? target.schemaname : null });
      }
    }
    for (const kind of ['InsertStmt', 'UpdateStmt', 'DeleteStmt'] as const) {
      const body = obj[kind] as Node | undefined;
      if (body && typeof body === 'object') {
        const where = body.whereClause;
        const name = kind === 'InsertStmt' ? 'INSERT' : kind === 'UpdateStmt' ? 'UPDATE' : 'DELETE';
        facts.writes.push({ kind: name, hasWhere: where != null && containsColumnRef(where) });
      }
    }
    for (const value of Object.values(obj)) walk(value);
  };
  walk(tree);
  return facts;
}

// Melempar PortalError bila query melanggar aturan. Sintaks yang tidak bisa diurai juga ditolak di sini.
// readOnly (token scope read): pernyataan tulis apa pun ditolak 403, sebelum pemeriksaan lain.
export async function guardQuerySql(
  sql: string,
  opts: { allowedTables: string[] | null; schema: string; readOnly?: boolean },
): Promise<void> {
  let tree: unknown;
  try {
    tree = await parse(sql);
  } catch {
    throw new PortalError(400, 'Sintaks SQL tidak valid.');
  }
  const facts = collectQueryFacts(tree);

  if (opts.readOnly && facts.writes.length > 0) {
    throw new PortalError(403, 'Token dengan scope read hanya boleh membaca.');
  }
  for (const w of facts.writes) {
    if (w.kind !== 'INSERT' && !w.hasWhere) {
      throw new PortalError(400, `${w.kind} wajib memakai WHERE yang merujuk kolom (mis. WHERE id = $1).`);
    }
  }

  if (opts.allowedTables === null) return;
  const allowed = new Set(opts.allowedTables);
  for (const t of facts.tables) {
    if (t.schemaname === null && facts.ctes.has(t.relname)) continue;
    // Skema lain tidak boleh dipakai token yang dibatasi, supaya tidak ada jalan lewat nama berkualifikasi.
    if (t.schemaname !== null && t.schemaname !== opts.schema && t.schemaname !== 'public') {
      throw new PortalError(403, 'Skema ini tidak diizinkan untuk token ini.');
    }
    if (!allowed.has(t.relname)) {
      throw new PortalError(403, `Tabel "${t.relname}" tidak diizinkan untuk token ini.`);
    }
  }
}
