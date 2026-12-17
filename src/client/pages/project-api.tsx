import { useQuery } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import type { ProjectApiTokenList, ProjectDetail } from '../../shared/dto';
import { AccessRolesCard } from '../components/access-roles-card';
import { ApiTokenCard } from '../components/api-token-card';
import { CodeBlock, Step } from '../components/guide';
import { Card, ErrorBox, H3, Hint } from '../components/ui';
import { api } from '../lib/api';
import { messageOf } from '../lib/errors';
import { queryKeys } from '../lib/query';

// Awalan nama env dari slug: huruf besar, selain huruf dan angka jadi "_" (it_learning -> IT_LEARNING).
function envPrefix(slug: string): string {
  return slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

// Contoh klien di server. "PFX" diganti awalan env project. Tidak memakai backtick agar aman disimpan sebagai string.
const CLIENT_TEMPLATE = [
  '// db.ts: klien Token API untuk project ini. Jalankan di server saja (route handler, server action, atau script).',
  '// Env: PFX_API_URL dan PFX_API_TOKEN. Jangan beri awalan NEXT_PUBLIC_, karena token ikut terkirim ke browser.',
  '',
  'const BASE_URL = process.env.PFX_API_URL;',
  'const TOKEN = process.env.PFX_API_TOKEN;',
  '',
  'export type Row = Record<string, unknown>;',
  '',
  '// Satu statement SQL dengan parameter $1, $2, ... Mengembalikan baris hasil. Error dilempar bila server menolak.',
  'export async function query<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {',
  '  if (!BASE_URL || !TOKEN) throw new Error("PFX_API_URL atau PFX_API_TOKEN belum di-set");',
  '  const res = await fetch(BASE_URL + "/query", {',
  '    method: "POST", cache: "no-store", redirect: "error",',
  '    headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" },',
  '    body: JSON.stringify({ sql, params }),',
  '    signal: AbortSignal.timeout(10_000),',
  '  });',
  '  const body = (await res.json().catch(() => null)) as { ok?: boolean; rows?: T[]; error?: string } | null;',
  '  if (!res.ok || !body?.ok) throw new Error("Token API " + res.status + ": " + (body?.error ?? "respons tidak valid"));',
  '  return body.rows ?? [];',
  '}',
  '',
  '// CRUD contoh. Ganti "items" dan kolomnya dengan tabel milikmu. Butuh token scope read_write.',
  'export async function listItems(limit = 25) {',
  '  return query("SELECT id, name FROM items ORDER BY id LIMIT $1", [limit]);',
  '}',
  '',
  'export async function getItem(id: number) {',
  '  const rows = await query("SELECT id, name FROM items WHERE id = $1", [id]);',
  '  return rows[0] ?? null;',
  '}',
  '',
  'export async function createItem(name: string) {',
  '  const rows = await query("INSERT INTO items (name) VALUES ($1) RETURNING id, name", [name]);',
  '  return rows[0];',
  '}',
  '',
  'export async function updateItem(id: number, name: string) {',
  '  // UPDATE dan DELETE wajib WHERE yang merujuk kolom. WHERE 1=1 ditolak server.',
  '  const rows = await query("UPDATE items SET name = $2 WHERE id = $1 RETURNING id, name", [id, name]);',
  '  return rows[0] ?? null;',
  '}',
  '',
  'export async function deleteItem(id: number) {',
  '  const rows = await query("DELETE FROM items WHERE id = $1 RETURNING id", [id]);',
  '  return rows.length > 0;',
  '}',
].join('\n');

function envBlock(prefix: string, baseUrl: string): string {
  return [
    `${prefix}_API_URL=${baseUrl}`,
    `${prefix}_API_TOKEN=pgp_pj_isi_dari_token_yang_dibuat_di_bawah`,
  ].join('\n');
}

function curlBlock(prefix: string): string {
  return [
    `curl -X POST "$${prefix}_API_URL/query" \\`,
    `  -H "Authorization: Bearer $${prefix}_API_TOKEN" \\`,
    '  -H "content-type: application/json" \\',
    `  -d '{"sql":"select now() as waktu","params":[]}'`,
  ].join('\n');
}

// Halaman Token API: nama host dan env, syarat role akses, token, contoh klien, dan CRUD.
export default function ProjectApi() {
  const p = useOutletContext<ProjectDetail>();
  const list = useQuery({
    queryKey: queryKeys.apiTokens(p.slug),
    queryFn: () => api<ProjectApiTokenList>(`/api/databases/${encodeURIComponent(p.slug)}/api-tokens`),
  });

  const baseUrl = list.data?.baseUrl ?? `https://cloud.finlup.id/v1/projects/${p.slug}`;
  const prefix = envPrefix(p.slug);
  const clientCode = CLIENT_TEMPLATE.split('PFX').join(prefix);

  return (
    <div className="grid gap-5">
      <Card>
        <H3>Token API (VPS dan serverless)</H3>
        <Hint>
          Untuk aplikasi yang berjalan di VPS, Vercel, atau serverless. Semua lewat HTTPS dengan header{' '}
          <code>Authorization: Bearer</code>, tanpa SSH dan tanpa membuka port database. Tunnel SSH hanya untuk laptop.
        </Hint>
        <div className="mt-3 grid gap-1 text-sm">
          <div>
            Alamat dasar: <code className="break-all">{baseUrl}</code>
          </div>
          <div className="text-muted">
            Endpoint query: <code>POST {baseUrl}/query</code>. Migrasi: <code>POST {baseUrl}/migrate/stage</code> (token migrate).
          </div>
        </div>
      </Card>

      {list.isError && <ErrorBox>{messageOf(list.error)}</ErrorBox>}

      <Step n={1} title="Syarat: role akses project">
        <AccessRolesCard p={p} />
      </Step>

      <Step n={2} title="Buat token">
        <Hint>
          Pilih scope sesuai kebutuhan: <strong>read</strong> untuk baca saja (SELECT), <strong>read_write</strong> untuk CRUD
          (INSERT, UPDATE, DELETE), dan <strong>migrate</strong> hanya untuk pipeline migrasi. Token asli tampil sekali. Simpan
          di env server, jangan di repo.
        </Hint>
        <ApiTokenCard slug={p.slug} />
      </Step>

      <Step n={3} title="Alamat project dan env">
        <p className="text-sm text-muted">
          Alamat API memakai slug asli project. Nama env dibuat dari slug dengan huruf besar.
          Dengan slug <code>{p.slug}</code>, pakai:
        </p>
        <CodeBlock code={envBlock(prefix, baseUrl)} />
        <Hint>
          Contoh lain: slug <code>it_learning</code> memakai <code>/v1/projects/it_learning</code> dan env{' '}
          <code>IT_LEARNING_API_URL</code>. Pakai nama env yang berbeda dari <code>DATABASE_URL</code> (tunnel), supaya kedua jalur
          tidak tertukar. Di Vercel, isi env ini di Project Settings, Environment Variables (Production).
        </Hint>
      </Step>

      <Step n={4} title="Contoh klien (TypeScript)">
        <p className="text-sm text-muted">
          Satu fungsi <code>query</code> untuk semua SQL, lalu CRUD di atasnya. Tidak ada dependensi tambahan (Node 20 atau lebih
          baru, dengan fetch bawaan).
        </p>
        <CodeBlock code={clientCode} label="Salin db.ts" />
        <Hint>
          Pakai di route handler, misalnya <code>app/api/items/route.ts</code>, dengan memanggil <code>listItems()</code> atau{' '}
          <code>createItem(name)</code>. Contoh yang bisa dijalankan ada di folder <code>examples/token-api/</code>.
        </Hint>
      </Step>

      <Step n={5} title="Coba dari terminal (curl)">
        <CodeBlock code={curlBlock(prefix)} />
        <Hint>
          Respons sukses berbentuk <code>{'{ "ok": true, "rows": [...], "rowCount": 1 }'}</code>. Error berbentuk{' '}
          <code>{'{ "ok": false, "error": "..." }'}</code> dengan status 400, 401, 403, 408, 422, atau 429.
        </Hint>
      </Step>

      <Card>
        <H3>Aturan penting</H3>
        <ul className="grid gap-2 text-sm">
          <li>
            Satu statement per request. Parameter memakai <code>$1</code>, <code>$2</code>, dan seterusnya. Jangan merangkai nilai
            ke dalam string SQL.
          </li>
          <li>
            Batas: SQL 8.000 karakter, body 64 KB, hasil 1.000 baris, timeout 5 detik, 120 permintaan per menit per token.
          </li>
          <li>
            <code>UPDATE</code> dan <code>DELETE</code> wajib punya <code>WHERE</code> yang merujuk kolom.
          </li>
          <li>
            Token dengan daftar tabel hanya bisa menyentuh tabel di daftar itu. Pilih daftar tabel sesempit mungkin.
          </li>
          <li>
            Token migrate tidak bisa membaca data dan tidak bisa dipakai di <code>/query</code>.
          </li>
        </ul>
        <Hint>Spesifikasi lengkap (OpenAPI): https://cloud.finlup.id/openapi/token-api.json</Hint>
      </Card>
    </div>
  );
}
