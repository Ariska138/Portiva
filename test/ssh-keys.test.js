// Kunci SSH per akun: validasi format, fingerprint, dan siklus hidup (dengan database nyata bila PG_TEST_ADMIN_URL diset).
import './helpers/env.js';
import crypto from 'node:crypto';
import { describe, test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { skipIntegration, skipReason, setupDatabase, resetTables, createUser, closePools, meta } from './integration/helpers.js';
import { addSshKey, assertProjectVisible, listSshKeys, parseSshPublicKey, renderTunnelKeys, revokeSshKey, SSH_KEY_MAX_PER_ACCOUNT, TUNNEL_OPTIONS } from '../src/ssh-keys.js';

const sshString = (buf) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(buf.length);
  return Buffer.concat([len, buf]);
};
const mpint = (bytes) => {
  const b = bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes;
  return sshString(b);
};

function ed25519Line(comment = 'laptop') {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const blob = Buffer.concat([sshString(Buffer.from('ssh-ed25519')), sshString(raw)]);
  return `ssh-ed25519 ${blob.toString('base64')} ${comment}`;
}

function rsaLine(bits) {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits });
  const jwk = publicKey.export({ format: 'jwk' });
  const e = Buffer.from(jwk.e, 'base64url');
  const n = Buffer.from(jwk.n, 'base64url');
  const blob = Buffer.concat([sshString(Buffer.from('ssh-rsa')), mpint(e), mpint(n)]);
  return `ssh-rsa ${blob.toString('base64')} rsa-${bits}`;
}

test('parseSshPublicKey menerima ed25519 dan menghitung fingerprint SHA256', () => {
  const k = parseSshPublicKey(ed25519Line());
  assert.equal(k.keyType, 'ssh-ed25519');
  assert.match(k.fingerprint, /^SHA256:[A-Za-z0-9+/]+$/);
  assert.equal(parseSshPublicKey(ed25519Line()).fingerprint === k.fingerprint, false);
});

test('parseSshPublicKey menolak opsi, baris ganda, dan jenis yang tidak cocok dengan isi', () => {
  const line = ed25519Line();
  assert.throws(() => parseSshPublicKey(`command="id" ${line}`), (e) => e.status === 400);
  assert.throws(() => parseSshPublicKey(`${line}\n${line}`), (e) => e.status === 400);
  assert.throws(() => parseSshPublicKey('ssh-dss AAAA x'), (e) => e.status === 400);
  assert.throws(() => parseSshPublicKey('ssh-ed25519 AAAAbukan-base64!!'), (e) => e.status === 400);
  const mismatched = line.replace('ssh-ed25519', 'ecdsa-sha2-nistp256');
  assert.throws(() => parseSshPublicKey(mismatched), (e) => e.status === 400);
  assert.throws(() => parseSshPublicKey(42), (e) => e.status === 400);
});

test('RSA minimal 3072 bit', () => {
  assert.throws(() => parseSshPublicKey(rsaLine(2048)), (e) => e.status === 400 && /3072/.test(e.message));
  assert.equal(parseSshPublicKey(rsaLine(3072)).keyType, 'ssh-rsa');
});

describe('kunci SSH dengan database nyata', { skip: skipIntegration ? skipReason : false }, () => {
  before(async () => {
    await setupDatabase();
  });

  beforeEach(async () => {
    await resetTables();
    await meta.query('DELETE FROM portal_ssh_keys');
    await createUser('ssh_a');
    await createUser('ssh_b');
  });

  after(async () => {
    await closePools();
  });

  test('tambah, daftar, dan render: setiap baris dibatasi ke 127.0.0.1:5432', async () => {
    const item = await addSshKey({ username: 'ssh_a', label: 'Laptop kantor', publicKey: ed25519Line('x') });
    assert.equal(item.username, 'ssh_a');
    const list = await listSshKeys({ username: 'ssh_a' });
    assert.equal(list.length, 1);
    const out = await renderTunnelKeys();
    const lines = out.trim().split('\n');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].startsWith(`${TUNNEL_OPTIONS} ssh-ed25519 `));
    assert.ok(lines[0].endsWith('ssh_a:Laptop kantor'));
    assert.ok(!lines[0].includes('x\n'));
  });

  test('kunci yang sama tidak bisa didaftarkan dua kali', async () => {
    const line = ed25519Line();
    await addSshKey({ username: 'ssh_a', label: 'a', publicKey: line });
    await assert.rejects(addSshKey({ username: 'ssh_b', label: 'b', publicKey: line }), (e) => e.status === 400);
  });

  test('satu akun bisa punya beberapa kunci, sampai batas', async () => {
    for (let i = 0; i < SSH_KEY_MAX_PER_ACCOUNT; i += 1) {
      await addSshKey({ username: 'ssh_a', label: `perangkat ${i}`, publicKey: ed25519Line(`k${i}`) });
    }
    await assert.rejects(addSshKey({ username: 'ssh_a', label: 'ke-sebelas', publicKey: ed25519Line() }), (e) => e.status === 400);
    const out = await renderTunnelKeys();
    assert.equal(out.trim().split('\n').length, SSH_KEY_MAX_PER_ACCOUNT);
  });

  test('kunci dicabut tidak masuk file; pemilik lain tidak bisa mencabut', async () => {
    const item = await addSshKey({ username: 'ssh_a', label: 'hilang', publicKey: ed25519Line() });
    await assert.rejects(revokeSshKey({ id: item.id, username: 'ssh_b', isDeveloper: false }), (e) => e.status === 404);
    await revokeSshKey({ id: item.id, username: 'ssh_a', isDeveloper: false });
    assert.equal(await renderTunnelKeys(), '');
  });

  test('rekan: kunci didaftarkan atas nama akun lain, asal akun tujuan ada; pencatat tercatat', async () => {
    const item = await addSshKey({ username: 'ssh_b', addedBy: 'ssh_a', label: 'Laptop rekan', publicKey: ed25519Line('rekan') });
    assert.equal(item.username, 'ssh_b');
    assert.equal(item.addedBy, 'ssh_a');
    // Pencatat melihat kunci yang didaftarkannya untuk rekan di daftarnya sendiri.
    const mine = await listSshKeys({ username: 'ssh_a' });
    assert.ok(mine.some((k) => k.id === item.id));
    await assert.rejects(
      addSshKey({ username: 'tidak_ada', addedBy: 'ssh_a', label: 'x', publicKey: ed25519Line('tidak-ada') }),
      (e) => e.status === 404,
    );
    // Pencatat boleh mencabut; akun lain yang tidak terkait tidak.
    await createUser('ssh_c');
    await assert.rejects(revokeSshKey({ id: item.id, username: 'ssh_c', isDeveloper: false }), (e) => e.status === 404);
    await revokeSshKey({ id: item.id, username: 'ssh_a', isDeveloper: false });
    assert.equal(await renderTunnelKeys(), '');
  });

  test('akun yang tidak accepted kehilangan kunci dari file', async () => {
    await addSshKey({ username: 'ssh_b', label: 'b', publicKey: ed25519Line() });
    assert.notEqual(await renderTunnelKeys(), '');
    await meta.query("UPDATE portal_users SET status = 'suspended' WHERE username = 'ssh_b'");
    assert.equal(await renderTunnelKeys(), '');
  });

  // Dipanggil di awal tiap tes scope: beforeEach sudah mereset tabel dan akun.
  async function scopeFixtures() {
    await meta.query("DELETE FROM portal_projects WHERE slug LIKE 'ssh_proj_%'");
    await createUser('ssh_owner');
    await createUser('ssh_other');
    await createUser('ssh_dev', 'developer');
    await meta.query(
      `INSERT INTO portal_projects (slug, db_name, role_name, managed, owner_username)
       VALUES ('ssh_proj_a', 'ssh_proj_a', 'ssh_proj_a_user', 'created', 'ssh_owner')`,
    );
  }

  test('kunci dengan projectSlug tersimpan, bisa difilter per project, dan file tunnel tidak berubah', async () => {
    await scopeFixtures();
    const before = await renderTunnelKeys();
    const item = await addSshKey({ username: 'ssh_owner', label: 'untuk proj a', publicKey: ed25519Line('a'), projectSlug: 'ssh_proj_a' });
    assert.equal(item.projectSlug, 'ssh_proj_a');
    const scoped = await listSshKeys({ username: 'ssh_owner', projectSlug: 'ssh_proj_a' });
    assert.equal(scoped.length, 1);
    assert.equal(await listSshKeys({ username: 'ssh_owner', projectSlug: 'ssh_lain' }).then((r) => r.length), 0);
    // Scope tidak mengubah baris authorized_keys: tetap satu baris per kunci dengan opsi yang sama.
    const out = await renderTunnelKeys();
    assert.notEqual(out, before);
    assert.ok(out.trim().split('\n').every((line) => line.startsWith(`${TUNNEL_OPTIONS} `)));
    assert.ok(!out.includes('ssh_proj_a'));
  });

  test('kunci tanpa projectSlug tetap berlaku untuk semua dan muncul di daftar akun', async () => {
    await scopeFixtures();
    await addSshKey({ username: 'ssh_owner', label: 'umum', publicKey: ed25519Line('umum') });
    const all = await listSshKeys({ username: 'ssh_owner' });
    assert.equal(all.length, 1);
    assert.equal(all[0].projectSlug, null);
    assert.equal(await listSshKeys({ username: 'ssh_owner', projectSlug: 'ssh_proj_a' }).then((r) => r.length), 0);
  });

  test('projectSlug harus ada, dan akun tujuan harus pemilik project atau developer', async () => {
    await scopeFixtures();
    await assert.rejects(
      addSshKey({ username: 'ssh_owner', label: 'x', publicKey: ed25519Line('x1'), projectSlug: 'ssh_tidak_ada' }),
      (e) => e.status === 404,
    );
    await assert.rejects(
      addSshKey({ username: 'ssh_other', label: 'x', publicKey: ed25519Line('x2'), projectSlug: 'ssh_proj_a' }),
      (e) => e.status === 400,
    );
    await assert.rejects(
      addSshKey({ username: 'ssh_owner', label: 'x', publicKey: ed25519Line('x3'), projectSlug: 'ssh proj; drop' }),
      (e) => e.status === 400,
    );
    // Developer boleh di-scope ke project milik siapa pun.
    const dev = await addSshKey({ username: 'ssh_dev', label: 'dev', publicKey: ed25519Line('dev'), projectSlug: 'ssh_proj_a' });
    assert.equal(dev.projectSlug, 'ssh_proj_a');
  });

  test('assertProjectVisible: pemilik dan developer boleh; akun lain mendapat 404', async () => {
    await scopeFixtures();
    await assertProjectVisible('ssh_proj_a', { username: 'ssh_owner', role: 'user' });
    await assertProjectVisible('ssh_proj_a', { username: 'ssh_dev', role: 'developer' });
    await assert.rejects(assertProjectVisible('ssh_proj_a', { username: 'ssh_other', role: 'user' }), (e) => e.status === 404);
    await assert.rejects(assertProjectVisible('ssh_tidak_ada', { username: 'ssh_dev', role: 'developer' }), (e) => e.status === 404);
  });
});
