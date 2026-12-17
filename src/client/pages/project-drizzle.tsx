import { useQuery } from '@tanstack/react-query';
import { useOutletContext } from 'react-router-dom';
import type { ProjectApiTokenList, ProjectDetail } from '../../shared/dto';
import { CodeBlock, Step } from '../components/guide';
import { Card, H3, Hint } from '../components/ui';
import { api } from '../lib/api';
import { queryKeys } from '../lib/query';
import { TUNNEL_LOCAL_PORT } from '../components/conn-card';

// Awalan env dari slug, sama dengan tab Token API (it_learning -> IT_LEARNING).
function envPrefix(slug: string): string {
  return slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

// Klien drizzle-orm di atas Token API (pg-proxy). "PFX" diganti awalan env. Tanpa backtick agar aman disimpan sebagai string.
const TOKEN_CLIENT_TEMPLATE = [
  '// src/db/token.ts: Drizzle di atas Token API (VPS, Vercel, serverless). Server-side saja.',
  '// Tanpa transaksi dan tanpa drizzle-kit (lihat tab Drizzle untuk batasannya).',
  "import { drizzle } from 'drizzle-orm/pg-proxy';",
  "import * as schema from './schema';",
  '',
  'const BASE_URL = process.env.PFX_API_URL;',
  'const TOKEN = process.env.PFX_API_TOKEN;',
  '',
  'export const dbToken = drizzle(',
  '  async (sql, params, method) => {',
  '    if (!BASE_URL || !TOKEN) throw new Error("PFX_API_URL atau PFX_API_TOKEN belum di-set");',
  '    const res = await fetch(BASE_URL + "/query", {',
  '      method: "POST",',
  '      headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" },',
  '      body: JSON.stringify({ sql, params, rowMode: method === "all" ? "array" : undefined }),',
  '      cache: "no-store", redirect: "error",',
  '      signal: AbortSignal.timeout(10_000),',
  '    });',
  '    const body = (await res.json().catch(() => null)) as { ok?: boolean; rows?: any[]; error?: string } | null;',
  '    if (!res.ok || !body?.ok) throw new Error("Token API " + res.status + ": " + (body?.error ?? "respons tidak valid"));',
  '    return { rows: body.rows ?? [] };',
  '  },',
  '  { schema },',
  ');',
  '',
  '// Pemakaian: await dbToken.select().from(schema.items).limit(10);',
].join('\n');

const SCHEMA_CODE = [
  "// src/db/schema.ts: sumber kebenaran skema (dipakai drizzle-kit dan drizzle-orm).",
  "import { bigserial, pgTable, text, timestamp } from 'drizzle-orm/pg-core';",
  '',
  'export const items = pgTable("items", {',
  "  id: bigserial('id', { mode: 'number' }).primaryKey(),",
  "  name: text('name').notNull(),",
  "  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),",
  '});',
].join('\n');

const DRIZZLE_CONFIG = [
  '// drizzle.config.ts: drizzle-kit memuat .env sendiri (diuji dengan drizzle-kit 0.31), lalu membaca DATABASE_URL.',
  "import { defineConfig } from 'drizzle-kit';",
  '',
  'export default defineConfig({',
  "  dialect: 'postgresql',",
  "  schema: './src/db/schema.ts',",
  "  out: './drizzle',",
  '  dbCredentials: { url: process.env.DATABASE_URL! },',
  '});',
].join('\n');

const NODE_PG_CODE = [
  '// src/db/index.ts: drizzle-orm dengan driver node-postgres lewat tunnel SSH (laptop, server dengan akses tunnel).',
  "import { drizzle } from 'drizzle-orm/node-postgres';",
  "import * as schema from './schema';",
  '',
  'export const db = drizzle(process.env.DATABASE_URL!, { schema });',
].join('\n');

function envBlock(prefix: string, p: ProjectDetail, baseUrl: string): string {
  return [
    '# .env (jangan di-commit)',
    `DATABASE_URL=postgresql://${p.role}:<password>@localhost:${TUNNEL_LOCAL_PORT}/${p.database}?sslmode=disable`,
    '',
    '# Token API (VPS, Vercel, serverless)',
    `${prefix}_API_URL=${baseUrl}`,
    `${prefix}_API_TOKEN=pgp_pj_token_read_write`,
    `${prefix}_MIGRATE_TOKEN=pgp_pj_token_migrate`,
  ].join('\n');
}

function tokenClient(prefix: string): string {
  return TOKEN_CLIENT_TEMPLATE.split('PFX').join(prefix);
}

function stageCommand(prefix: string): string {
  return [
    `# Dari folder repo (scripts di examples/drizzle/)`,
    `node examples/drizzle/stage-generated.mjs ${prefix} drizzle/0000_nama.sql          # simulasi, tidak mengirim`,
    `node examples/drizzle/stage-generated.mjs ${prefix} drizzle/0000_nama.sql --apply  # kirim ke /migrate/stage`,
  ].join('\n');
}

// Panduan drizzle-orm dan drizzle-kit: lewat tunnel SSH (penuh) dan lewat Token API (query saja).
export default function ProjectDrizzle() {
  const p = useOutletContext<ProjectDetail>();
  const list = useQuery({
    queryKey: queryKeys.apiTokens(p.slug),
    queryFn: () => api<ProjectApiTokenList>(`/api/databases/${encodeURIComponent(p.slug)}/api-tokens`),
  });
  const prefix = envPrefix(p.slug);
  const baseUrl = list.data?.baseUrl ?? `https://cloud.finlup.id/v1/projects/${p.slug}`;

  return (
    <div className="grid gap-5">
      <Card>
        <H3>Drizzle ORM dan drizzle-kit</H3>
        <Hint>
          Didukung dengan dua jalur. Lewat <strong>tunnel SSH</strong> semua fitur tersedia: drizzle-kit (generate, migrate, push)
          dan drizzle-orm penuh. Lewat <strong>Token API</strong> drizzle-orm bisa dipakai untuk query, tetapi drizzle-kit tidak
          bisa langsung. Untuk migrasi dari VPS atau serverless, kirim SQL hasil <code>drizzle-kit generate</code> ke endpoint
          migrasi.
        </Hint>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted">
                <th className="px-2 py-2">Kebutuhan</th>
                <th className="px-2 py-2">Tunnel SSH</th>
                <th className="px-2 py-2">Token API</th>
              </tr>
            </thead>
            <tbody>
              {[
                ['drizzle-kit generate (buat file SQL)', 'Ya, lokal tanpa database', 'Ya, lokal tanpa database'],
                ['drizzle-kit migrate / push (langsung ke database)', 'Ya', 'Tidak'],
                ['drizzle-orm query (select, insert, update, delete)', 'Ya (node-postgres)', 'Ya (pg-proxy), satu statement per panggilan'],
                ['Transaksi (db.transaction)', 'Ya', 'Tidak didukung'],
                ['Migrasi dari VPS atau serverless', 'Tidak (butuh laptop dengan tunnel)', 'Ya, lewat /migrate/stage (token migrate)'],
              ].map(([a, b, c]) => (
                <tr key={a} className="border-t border-line">
                  <td className="px-2 py-2 align-top">{a}</td>
                  <td className="px-2 py-2 align-top text-muted">{b}</td>
                  <td className="px-2 py-2 align-top text-muted">{c}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Step n={1} title="Pasang paket">
        <CodeBlock code={['npm i drizzle-orm pg', 'npm i -D drizzle-kit tsx'].join('\n')} />
        <Hint>
          Dengan Token API saja, cukup <code>npm i drizzle-orm</code>. Driver <code>pg</code> tidak dibutuhkan. Aplikasi yang
          membaca <code>.env</code> sendiri bisa memakai <code>node --env-file=.env</code> (Node 20.6+).
        </Hint>
      </Step>

      <Step n={2} title="Siapkan env">
        <p className="text-sm text-muted">
          <code>DATABASE_URL</code> untuk tunnel (salin dari tab Tunnel SSH, isi password). Env Token API mengikuti awalan{' '}
          <code>{prefix}</code>. Token migrate dibuat terpisah di tab Token API (scope migrate).
        </p>
        <CodeBlock code={envBlock(prefix, p, baseUrl)} />
      </Step>

      <Step n={3} title="Skema dan drizzle.config.ts">
        <CodeBlock code={SCHEMA_CODE} label="Salin schema.ts" />
        <CodeBlock code={DRIZZLE_CONFIG} label="Salin drizzle.config.ts" />
      </Step>

      <Step n={4} title="Generate dan terapkan migrasi lewat tunnel">
        <p className="text-sm text-muted">Tunnel SSH harus aktif (tab Tunnel SSH, langkah 4).</p>
        <CodeBlock
          code={[
            'npx drizzle-kit generate      # membuat file SQL di folder drizzle/ (tanpa database)',
            'npx drizzle-kit migrate       # menerapkan file yang belum pernah dijalankan (disarankan)',
            'npx drizzle-kit push          # sinkronkan skema langsung tanpa file, hanya untuk pengembangan',
          ].join('\n')}
        />
        <Hint>
          <code>migrate</code> mencatat migrasi di <code>drizzle.__drizzle_migrations</code> (schema <code>drizzle</code> dibuat
          otomatis di database project), jadi aman dijalankan ulang. <code>push</code> tidak membuat file dan tidak mencatat
          riwayat. Jangan campur <code>push</code> dan <code>migrate</code> untuk database yang sama: tabel yang sudah dibuat
          <code>push</code> akan membuat <code>migrate</code> gagal.
        </Hint>
      </Step>

      <Step n={5} title="Query dengan drizzle-orm lewat tunnel">
        <CodeBlock code={NODE_PG_CODE} label="Salin src/db/index.ts" />
        <Hint>Tunnel harus aktif selama aplikasi berjalan lokal. Untuk VPS atau serverless, pakai langkah 6.</Hint>
      </Step>

      <Step n={6} title="Query dengan drizzle-orm lewat Token API">
        <p className="text-sm text-muted">
          Tidak butuh tunnel, cocok untuk VPS, Vercel, dan serverless. Token <code>read</code> hanya untuk select, token{' '}
          <code>read_write</code> untuk insert, update, dan delete.
        </p>
        <CodeBlock code={tokenClient(prefix)} label="Salin token.ts" />
        <CodeBlock code={SCHEMA_CODE} label="Salin schema.ts" />
        <Hint>
          Sama seperti Token API biasa: UPDATE dan DELETE wajib punya WHERE yang merujuk kolom, hasil maksimal 1.000 baris,
          timeout 5 detik. Drizzle memakai parameter <code>$1</code>, <code>$2</code>, dan seterusnya.
        </Hint>
      </Step>

      <Step n={7} title="Migrasi dari VPS atau serverless (SQL hasil generate)">
        <p className="text-sm text-muted">
          Jalankan <code>npx drizzle-kit generate</code> di laptop, lalu kirim file SQL-nya ke <code>/migrate/stage</code> dengan
          token migrate. Skrip ada di <code>examples/drizzle/stage-generated.mjs</code>.
        </p>
        <CodeBlock code={stageCommand(prefix)} />
        <Hint>
          Server memvalidasi SQL dulu (allowlist: CREATE TABLE, ALTER TABLE, CREATE INDEX, INSERT, UPDATE, DELETE, DROP TABLE dan
          INDEX). Migrasi yang memuat statement di luar daftar itu ditolak dengan 422 tanpa perubahan. Contohnya CREATE TYPE untuk
          enum pgEnum dan DO. Migrasi lalu diterapkan dalam satu transaksi, dengan backup pengaman lebih dulu. Jalur ini belum
          diuji end-to-end terhadap project nyata.
        </Hint>
      </Step>

      <Card>
        <H3>Batasan dan catatan</H3>
        <ul className="grid gap-2 text-sm">
          <li>
            Jangan jalankan <code>drizzle-kit migrate</code> dari VPS atau serverless. Ia butuh koneksi database langsung, dan jalur
            itu tidak tersedia di luar tunnel.
          </li>
          <li>
            Kolom dengan nama ganda di satu SELECT tidak bisa dipetakan oleh pg-proxy. Beri alias yang unik.
          </li>
          <li>
            Dengan tunnel, koneksi memakai role owner project (<code>{p.role}</code>), jadi migrasi bisa mengubah tabel. Untuk project
            impor, cek kepemilikan tabel dengan <code>\dt+</code> sebelum migrasi.
          </li>
          <li>
            Tutorial psql dan migrasi tanpa ORM ada di tab Tunnel SSH. Dokumen lengkap ada di <code>docs/drizzle.md</code>.
          </li>
        </ul>
      </Card>
    </div>
  );
}
