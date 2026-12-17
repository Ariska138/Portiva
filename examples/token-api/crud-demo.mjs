// Contoh CRUD ke tabel `items` lewat Token API. Butuh token scope read_write.
//
// Pemakaian (awalan env = slug project dalam huruf besar, mis. LMS):
//   LMS_API_URL=https://cloud.finlup.id/v1/projects/lms LMS_API_TOKEN=pgp_pj_... node examples/token-api/crud-demo.mjs
//   node examples/token-api/crud-demo.mjs LMS
//
// Ganti "items" dan kolomnya dengan tabel milikmu. Tabel contoh (jalankan sekali lewat tunnel atau psql):
//   CREATE TABLE items (id bigserial PRIMARY KEY, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
import { pathToFileURL } from 'node:url';
import { clientFromEnv } from './db.mjs';

// Semua fungsi menerima client, jadi mudah diuji dan dipakai ulang.
export async function listItems(db, limit = 25) {
  const { rows } = await db.query('SELECT id, name, created_at FROM items ORDER BY id LIMIT $1', [limit]);
  return rows;
}

export async function getItem(db, id) {
  const { rows } = await db.query('SELECT id, name, created_at FROM items WHERE id = $1', [id]);
  return rows[0] ?? null;
}

export async function createItem(db, name) {
  const { rows } = await db.query('INSERT INTO items (name) VALUES ($1) RETURNING id, name, created_at', [name]);
  return rows[0];
}

export async function updateItem(db, id, name) {
  // UPDATE wajib WHERE yang merujuk kolom. Server menolak WHERE 1=1.
  const { rows } = await db.query('UPDATE items SET name = $2 WHERE id = $1 RETURNING id, name', [id, name]);
  return rows[0] ?? null;
}

export async function deleteItem(db, id) {
  const { rows } = await db.query('DELETE FROM items WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}

// Demo: buat, ubah, baca, hapus. Berhenti dengan error bila salah satu langkah gagal.
async function main() {
  const prefix = process.argv[2] ?? 'LMS';
  const db = clientFromEnv(prefix);

  const created = await createItem(db, 'contoh pertama');
  console.log('create :', created);

  const updated = await updateItem(db, created.id, 'contoh diubah');
  console.log('update :', updated);

  console.log('get    :', await getItem(db, created.id));
  console.log('list   :', await listItems(db, 5));

  console.log('delete :', await deleteItem(db, created.id));
}

// Jalankan main hanya bila file ini dieksekusi langsung (bukan saat di-import).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
