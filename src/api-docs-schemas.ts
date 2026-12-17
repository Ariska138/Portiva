// Schema untuk dokumentasi OpenAPI jalur token API (lihat src/openapi.ts dan docs/api-token.md).
// Hanya dipakai untuk menghasilkan spesifikasi. Validasi runtime tetap ada di route masing-masing,
// jadi mengubah schema di sini tidak mengubah perilaku endpoint. Ubah keduanya bila kontrak berubah.
import { z } from 'zod';
import { QUERY_MAX_PARAMS, QUERY_MAX_PARAM_STRING, QUERY_MAX_SQL_LENGTH } from './api-query.js';
import { STAGE_MAX_SQL_BYTES } from './staged-migrations.js';

// Dipakai di /v1 (format { error }).
export const ErrorV1 = z.object({ error: z.string() }).meta({ description: 'Pesan error dalam bahasa Indonesia.' });

// Dipakai di jalur subdomain (format { ok: false, error, code? }).
export const ErrorDb = z.object({
  ok: z.literal(false),
  error: z.string(),
  code: z.string().optional().meta({ description: 'Kode error PostgreSQL bila berasal dari database.' }),
});

export const TableListResponse = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      editable: z.boolean().meta({ description: 'true bila tabel punya primary key.' }),
      estimatedRows: z.union([z.number(), z.string(), z.null()]).meta({ description: 'Perkiraan jumlah baris.' }),
    }),
  ),
});

export const RowsResponse = z.object({
  table: z.string(),
  pk: z.array(z.string()).meta({ description: 'Kolom primary key (kosong bila tidak ada).' }),
  limit: z.number().int(),
  offset: z.number().int(),
  hasMore: z.boolean(),
  rows: z.array(z.record(z.string(), z.unknown())),
});

export const QueryBody = z.object({
  rowMode: z.literal('array').optional(),
  sql: z.string().max(QUERY_MAX_SQL_LENGTH).meta({ description: 'Satu statement SQL. Parameter memakai $1, $2, dst.' }),
  params: z
    .array(z.union([z.string().max(QUERY_MAX_PARAM_STRING), z.number(), z.boolean(), z.null()]))
    .max(QUERY_MAX_PARAMS)
    .optional(),
});

export const QueryResponse = z.object({
  ok: z.literal(true),
  rows: z.union([z.array(z.record(z.string(), z.unknown())), z.array(z.array(z.unknown()))]),
  rowCount: z.number().nullable(),
});

export const MigrateBody = z.object({
  version: z.string().meta({ description: 'Versi migrasi yang terdaftar di server, mis. 001_schema_v1.' }),
});

export const MigrateResponse = z.object({
  ok: z.literal(true),
  version: z.string(),
  status: z.enum(['applied', 'skipped']),
  checksum: z.string(),
});

export const StageBody = z.object({
  name: z.string().meta({ description: 'Nama migrasi, untuk pencatatan.' }),
  sql: z.string().max(STAGE_MAX_SQL_BYTES).meta({ description: 'SQL migrasi, maks 5 MB.' }),
  down: z.string().max(STAGE_MAX_SQL_BYTES).optional().meta({ description: 'SQL pembalik untuk rollback dari portal.' }),
});

export const StageResponse = z.object({
  ok: z.boolean(),
  id: z.number().int(),
  name: z.string(),
  status: z.enum(['applying', 'applied', 'rejected', 'failed']),
  errors: z.array(z.string()),
  warnings: z.array(z.string()),
  statements: z.number().int(),
  backupId: z.number().int().nullable(),
});

// Skema keamanan yang dipakai semua operasi token API.
export const BEARER_SECURITY = [{ bearerAuth: [] }];
