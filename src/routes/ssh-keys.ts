// Kunci SSH per akun untuk tunnel database. Akun mendaftarkan kuncinya sendiri atau kunci rekan (dicatat sebagai added_by).
// Developer boleh melihat semua.
import { Hono } from 'hono';
import { addSshKey, assertProjectVisible, listSshKeys, revokeSshKey } from '../ssh-keys.js';
import type { AppEnv } from '../shared/types.js';

const router = new Hono<AppEnv>();

// ?project=<slug>: kunci yang di-scope ke project itu (pemilik project dan developer). Tanpa itu: daftar akun.
router.get('/api/ssh-keys', async (c) => {
  const account = c.get('account');
  const isDeveloper = account?.role === 'developer';
  const project = c.req.query('project');
  if (project) {
    await assertProjectVisible(project, { username: c.get('user'), role: account?.role ?? 'user' });
    return c.json({ items: await listSshKeys({ username: isDeveloper ? null : c.get('user'), projectSlug: project }) });
  }
  const all = isDeveloper && c.req.query('all') === '1';
  return c.json({ items: await listSshKeys({ username: all ? null : c.get('user') }) });
});

// Body: { label, publicKey, username?, projectSlug? }. Tanpa username = untuk akun sendiri. Dengan username = rekan (akun portal lain).
// projectSlug = scope pengelolaan (null/kosong = semua project).
router.post('/api/ssh-keys', async (c) => {
  const body = c.get('body') ?? {};
  const actor = c.get('user');
  const target = typeof body.username === 'string' && body.username.trim() ? body.username.trim() : actor;
  if (body.projectSlug) {
    await assertProjectVisible(String(body.projectSlug), { username: actor, role: c.get('account')?.role ?? 'user' });
  }
  return c.json(await addSshKey({
    username: target,
    addedBy: actor,
    label: body.label,
    publicKey: body.publicKey,
    projectSlug: body.projectSlug,
  }), 201);
});

router.delete('/api/ssh-keys/:id', async (c) => {
  return c.json(await revokeSshKey({
    id: c.req.param('id'),
    username: c.get('user'),
    isDeveloper: c.get('account')?.role === 'developer',
  }));
});

export default router;
