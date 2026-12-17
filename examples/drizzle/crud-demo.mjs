// CRUD dengan query builder Drizzle lewat Token API. Butuh token read_write.
// Jalankan: LMS_API_URL=https://cloud.finlup.id/v1/projects/lms LMS_API_TOKEN=pgp_pj_... node examples/drizzle/crud-demo.mjs LMS
import { eq } from 'drizzle-orm';
import { pathToFileURL } from 'node:url';
import { drizzleFromToken } from './token-api.mjs';
import { items } from './schema.mjs';

export async function crud(db) {
  const [created] = await db.insert(items).values({ name: 'contoh drizzle' }).returning();
  const [updated] = await db.update(items).set({ name: 'contoh diubah' }).where(eq(items.id, created.id)).returning();
  const found = await db.select().from(items).where(eq(items.id, created.id));
  const list = await db.select().from(items).limit(5);
  const [deleted] = await db.delete(items).where(eq(items.id, created.id)).returning({ id: items.id });
  return { created, updated, found, list, deleted };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const db = drizzleFromToken(process.argv[2] ?? 'LMS', { schema: { items } });
  crud(db)
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .catch((err) => {
      console.error(err.message);
      process.exitCode = 1;
    });
}
