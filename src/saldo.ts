// Saldo per akun portal (dalam rupiah, bilangan bulat).
// Sumber saldo masuk: token yang dibuat developer lalu ditukarkan user, atau penyesuaian manual oleh developer.
// Setiap perubahan saldo dicatat di portal_saldo_entries dalam satu transaksi dengan pembaruan saldo.
// Saldo akun role user tidak boleh negatif. Akun developer boleh negatif (mis. untuk menutup biaya operasional).
// Pemotongan otomatis per jam belum termasuk di sini.
import crypto from 'node:crypto';
import { config } from './config.js';
import { meta, PortalError } from './db.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { TARIFF_PER_HOUR } from './expenses.js';
import {
  classifyTransaction, createSnapTransaction, fetchTransactionStatus, midtransReady, snapScriptUrl,
  verifyNotificationSignature, type MidtransOutcome, type MidtransStatus,
} from './midtrans.js';

export const MAX_AMOUNT = 100_000_000; // Rp 100 juta per transaksi (batas aman untuk input manual)
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // tanpa 0, 1, I, O agar mudah dibaca
const CODE_LENGTH = 16;
const TOPUP_MIN = 10_000;
const TOPUP_MAX = 10_000_000;
const TOPUP_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam
const TOPUP_PENDING_PER_USER = 3;
const TOKEN_FAIL_LIMIT = 10; // kegagalan tukar token per akun
const TOKEN_FAIL_WINDOW_MS = 15 * 60 * 1000;

export async function ensureSaldoSchema() {
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS balance_idr bigint NOT NULL DEFAULT 0');
  // Tagihan pemakaian per jam: jam terakhir yang sudah ditagih (awal jam, UTC).
  await meta.query('ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS last_charged_hour timestamptz');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_saldo_entries (
      id            bigserial PRIMARY KEY,
      username      text NOT NULL REFERENCES portal_users (username),
      amount        bigint NOT NULL CHECK (amount <> 0),
      balance_after bigint NOT NULL,
      kind          text NOT NULL CHECK (kind IN ('token', 'adjust', 'charge')),
      note          text NOT NULL DEFAULT '',
      actor         text,
      created_at    timestamptz NOT NULL DEFAULT now()
    )`);
  // Saldo developer boleh negatif: batasan >= 0 di tabel entri dilepas (database lama punya constraint ini).
  // Harus dijalankan setelah tabel dibuat, agar database baru juga bisa diinisialisasi.
  await meta.query('ALTER TABLE portal_saldo_entries DROP CONSTRAINT IF EXISTS portal_saldo_entries_balance_after_check');
  await meta.query('CREATE INDEX IF NOT EXISTS portal_saldo_entries_user_idx ON portal_saldo_entries (username, id DESC)');
  await meta.query('ALTER TABLE portal_saldo_entries DROP CONSTRAINT IF EXISTS portal_saldo_entries_kind_check');
  await meta.query("ALTER TABLE portal_saldo_entries ADD CONSTRAINT portal_saldo_entries_kind_check CHECK (kind IN ('token', 'adjust', 'charge', 'topup'))");
  // Top-up transfer: nominal bayar = base + kode unik (001-999). Tiga digit terakhir unik di antara yang masih pending.
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_topups (
      id             bigserial PRIMARY KEY,
      username       text NOT NULL REFERENCES portal_users (username),
      base_amount    bigint NOT NULL CHECK (base_amount > 0),
      unique_code    smallint CHECK (unique_code BETWEEN 1 AND 999),
      payable_amount bigint NOT NULL,
      status         text NOT NULL CHECK (status IN ('pending', 'paid', 'expired', 'cancelled')),
      created_at     timestamptz NOT NULL DEFAULT now(),
      expires_at     timestamptz NOT NULL,
      paid_at        timestamptz,
      confirmed_by   text
    )`);
  // Top-up Midtrans tidak memakai kode unik: kolom ini dibuat nullable (database lama NOT NULL).
  await meta.query('ALTER TABLE portal_topups ALTER COLUMN unique_code DROP NOT NULL');
  await meta.query('ALTER TABLE portal_topups DROP CONSTRAINT IF EXISTS portal_topups_unique_code_check');
  await meta.query('ALTER TABLE portal_topups ADD CONSTRAINT portal_topups_unique_code_check CHECK (unique_code IS NULL OR unique_code BETWEEN 1 AND 999)');
  await meta.query("ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'manual'");
  await meta.query('ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS provider_order_id text');
  await meta.query('ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS provider_status text');
  await meta.query('ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS provider_tx_id text');
  await meta.query('ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS payment_type text');
  await meta.query('ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS snap_token text');
  await meta.query('ALTER TABLE portal_topups ADD COLUMN IF NOT EXISTS bank_info text');
  await meta.query('CREATE UNIQUE INDEX IF NOT EXISTS portal_topups_order_idx ON portal_topups (provider_order_id) WHERE provider_order_id IS NOT NULL');
  await meta.query("CREATE UNIQUE INDEX IF NOT EXISTS portal_topups_pending_code_idx ON portal_topups (unique_code) WHERE status = 'pending' AND unique_code IS NOT NULL");
  // Pengaturan aplikasi kecil (JSON), mis. rekening tujuan top-up. Diatur developer lewat menu Saldo.
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_app_settings (
      key        text PRIMARY KEY,
      value      text NOT NULL,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_saldo_tokens (
      id          bigserial PRIMARY KEY,
      token_hash  text NOT NULL UNIQUE,
      amount      bigint NOT NULL CHECK (amount > 0),
      note        text NOT NULL DEFAULT '',
      created_by  text NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      redeemed_by text,
      redeemed_at timestamptz
    )`);
  await ensureTokenSchema();
}

const isAmount = (n) => Number.isSafeInteger(n) && n !== 0 && Math.abs(n) <= MAX_AMOUNT;

async function withTx(fn) {
  const client = await meta.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Mengubah saldo satu akun di dalam transaksi yang sudah berjalan. Baris akun dikunci (FOR UPDATE).
async function applyEntry(client, { username, amount, kind, note, actor }) {
  const { rows } = await client.query('SELECT balance_idr, role FROM portal_users WHERE username = $1 FOR UPDATE', [username]);
  if (!rows[0]) throw new PortalError(404, 'Akun tidak ditemukan.');
  const after = Number(rows[0].balance_idr) + amount;
  if (after < 0 && rows[0].role !== 'developer') throw new PortalError(400, 'Saldo tidak cukup untuk pengurangan ini.');
  await client.query('UPDATE portal_users SET balance_idr = $2 WHERE username = $1', [username, after]);
  await client.query(
    `INSERT INTO portal_saldo_entries (username, amount, balance_after, kind, note, actor)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [username, amount, after, kind, note, actor ?? null],
  );
  return after;
}

// ---------- token ----------

// Token: kode disimpan dua kali. Hash untuk mencocokkan saat ditukar, dan kode terenkripsi (PORTAL_SECRET_KEY)
// supaya developer bisa melihat kembali. Pemakaian dicatat per user di portal_saldo_redemptions.
async function ensureTokenSchema() {
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS code_enc text`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS max_uses integer NOT NULL DEFAULT 1`);
  await meta.query(`ALTER TABLE portal_saldo_tokens DROP CONSTRAINT IF EXISTS portal_saldo_tokens_max_uses_check`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD CONSTRAINT portal_saldo_tokens_max_uses_check CHECK (max_uses BETWEEN 1 AND 1000)`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS uses integer NOT NULL DEFAULT 0`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS expires_at timestamptz`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS disabled_at timestamptz`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS disabled_by text`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS revealed_by text`);
  await meta.query(`ALTER TABLE portal_saldo_tokens ADD COLUMN IF NOT EXISTS revealed_at timestamptz`);
  // Token lama (sekali pakai) yang sudah dipakai dihitung 1 pemakaian.
  await meta.query('UPDATE portal_saldo_tokens SET uses = 1 WHERE redeemed_at IS NOT NULL AND uses = 0');
  await meta.query(`
    CREATE TABLE IF NOT EXISTS portal_saldo_redemptions (
      id          bigserial PRIMARY KEY,
      token_id    bigint NOT NULL REFERENCES portal_saldo_tokens (id),
      username    text NOT NULL REFERENCES portal_users (username),
      amount      bigint NOT NULL,
      redeemed_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (token_id, username)
    )`);
  // Riwayat untuk token lama: satu baris per token yang sudah dipakai.
  await meta.query(`
    INSERT INTO portal_saldo_redemptions (token_id, username, amount, redeemed_at)
    SELECT t.id, t.redeemed_by, t.amount, t.redeemed_at FROM portal_saldo_tokens t
    WHERE t.redeemed_at IS NOT NULL AND t.redeemed_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM portal_saldo_redemptions r WHERE r.token_id = t.id)
    ON CONFLICT DO NOTHING`);
}


// Kode dibuat acak (80 bit) dan hanya hash-nya yang disimpan. Kode ditampilkan sekali saat dibuat.
function generateCode() {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let raw = '';
  for (const b of bytes) raw += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return raw.match(/.{4}/g)!.join('-');
}

// Menerima kode dengan atau tanpa tanda hubung, huruf besar atau kecil. Null jika formatnya salah.
function normalizeCode(input) {
  if (typeof input !== 'string') return null;
  const compact = input.toUpperCase().replace(/[\s-]/g, '');
  const valid = compact.length === CODE_LENGTH && [...compact].every((c) => CODE_ALPHABET.includes(c));
  return valid ? compact : null;
}

const hashCode = (compact) => crypto.createHash('sha256').update(compact).digest('hex');

export async function createToken({ amount, note = '', actor, maxUses = 1, expiresAt = null }) {
  if (!isAmount(amount) || amount < 0) throw new PortalError(400, 'Nominal token harus bilangan bulat positif.');
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
    throw new PortalError(400, 'Jumlah pemakaian harus bilangan bulat 1 sampai 1000.');
  }
  let expires: Date | null = null;
  if (expiresAt) {
    expires = new Date(expiresAt);
    if (Number.isNaN(expires.getTime()) || expires.getTime() <= Date.now()) {
      throw new PortalError(400, 'Tanggal kedaluwarsa harus di masa depan.');
    }
  }
  const code = generateCode();
  const { rows } = await meta.query(
    `INSERT INTO portal_saldo_tokens (token_hash, code_enc, amount, note, created_by, max_uses, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, amount, note, created_at`,
    [hashCode(code.replace(/-/g, '')), encryptSecret(code), amount, String(note).slice(0, 200), actor, maxUses, expires],
  );
  return { id: Number(rows[0].id), code, amount: Number(rows[0].amount), note: rows[0].note, createdAt: rows[0].created_at };
}

// Kegagalan tukar token dibatasi per akun, supaya tebakan kode tidak bisa diulang tanpa henti.
const failures = new Map(); // username -> { count, resetAt }

function checkTokenLimit(username) {
  const f = failures.get(username);
  if (f && f.resetAt > Date.now() && f.count >= TOKEN_FAIL_LIMIT) {
    throw new PortalError(429, 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.');
  }
}

function recordTokenFailure(username) {
  const now = Date.now();
  const f = failures.get(username);
  if (!f || f.resetAt <= now) failures.set(username, { count: 1, resetAt: now + TOKEN_FAIL_WINDOW_MS });
  else f.count += 1;
}

// Satu user hanya bisa memakai satu token sekali. Token yang nonaktif, kedaluwarsa, atau habis pemakaiannya ditolak
// dengan pesan yang sama dengan kode salah, supaya tidak membocorkan status token.
export async function redeemToken(username, input) {
  checkTokenLimit(username);
  const compact = normalizeCode(input);
  if (!compact) {
    recordTokenFailure(username);
    throw new PortalError(400, 'Token tidak valid atau sudah tidak berlaku.');
  }
  return withTx(async (client) => {
    const { rows } = await client.query(
      `UPDATE portal_saldo_tokens
          SET uses = uses + 1,
              redeemed_by = COALESCE(redeemed_by, $2),
              redeemed_at = COALESCE(redeemed_at, now())
        WHERE token_hash = $1
          AND disabled_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
          AND uses < max_uses
          AND NOT EXISTS (SELECT 1 FROM portal_saldo_redemptions r WHERE r.token_id = portal_saldo_tokens.id AND r.username = $2)
       RETURNING id, amount`,
      [hashCode(compact), username],
    );
    if (!rows[0]) {
      recordTokenFailure(username);
      throw new PortalError(400, 'Token tidak valid atau sudah tidak berlaku.');
    }
    const tokenId = Number(rows[0].id);
    const amount = Number(rows[0].amount);
    await client.query(
      'INSERT INTO portal_saldo_redemptions (token_id, username, amount) VALUES ($1, $2, $3)',
      [tokenId, username, amount],
    );
    const balance = await applyEntry(client, { username, amount, kind: 'token', note: `Token #${tokenId}`, actor: username });
    return { amount, balance };
  });
}

// Status token dihitung dari keadaannya. Urutan: nonaktif, kedaluwarsa, habis, lalu aktif.
export function tokenStatus(t: { disabledAt: Date | null; expiresAt: Date | null; uses: number; maxUses: number }, now = Date.now()) {
  if (t.disabledAt) return 'disabled' as const;
  if (t.expiresAt && new Date(t.expiresAt).getTime() <= now) return 'expired' as const;
  if (t.uses >= t.maxUses) return 'used' as const;
  return 'active' as const;
}

const mapToken = (r) => {
  const base = {
    id: Number(r.id),
    amount: Number(r.amount),
    note: r.note,
    createdBy: r.created_by,
    createdAt: r.created_at,
    maxUses: Number(r.max_uses),
    uses: Number(r.uses),
    expiresAt: r.expires_at,
    disabledAt: r.disabled_at,
    disabledBy: r.disabled_by,
    hasCode: Boolean(r.has_code),
    revealedBy: r.revealed_by,
    revealedAt: r.revealed_at,
    redeemedBy: r.redeemed_by,
    redeemedAt: r.redeemed_at,
  };
  return { ...base, status: tokenStatus({ disabledAt: base.disabledAt, expiresAt: base.expiresAt, uses: base.uses, maxUses: base.maxUses }) };
};

export async function listTokens({ limit = 100 } = {}) {
  const { rows } = await meta.query(
    `SELECT id, amount, note, created_by, created_at, max_uses, uses, expires_at, disabled_at, disabled_by,
            code_enc IS NOT NULL AS has_code, revealed_by, revealed_at, redeemed_by, redeemed_at
     FROM portal_saldo_tokens ORDER BY id DESC LIMIT $1`,
    [limit],
  );
  return rows.map(mapToken);
}

async function tokenExists(id) {
  const { rows } = await meta.query('SELECT 1 FROM portal_saldo_tokens WHERE id = $1', [id]);
  if (!rows[0]) throw new PortalError(404, 'Token tidak ditemukan.');
}

// Menampilkan kode lagi. Setiap tampilan dicatat (siapa dan kapan) di baris token.
export async function revealToken({ id, actor }) {
  const { rows } = await meta.query('SELECT code_enc FROM portal_saldo_tokens WHERE id = $1', [id]);
  if (!rows[0]) throw new PortalError(404, 'Token tidak ditemukan.');
  if (!rows[0].code_enc) {
    throw new PortalError(400, 'Kode token ini tidak tersimpan (dibuat sebelum fitur ini). Buat token baru.');
  }
  await meta.query('UPDATE portal_saldo_tokens SET revealed_by = $2, revealed_at = now() WHERE id = $1', [id, actor]);
  return { code: decryptSecret(rows[0].code_enc) };
}

export async function disableToken({ id, actor }) {
  const { rows } = await meta.query(
    `UPDATE portal_saldo_tokens SET disabled_at = COALESCE(disabled_at, now()), disabled_by = COALESCE(disabled_by, $2)
     WHERE id = $1 RETURNING id`,
    [id, actor],
  );
  if (!rows[0]) throw new PortalError(404, 'Token tidak ditemukan.');
  return { disabled: true };
}

// Riwayat pemakaian: siapa yang menukar, berapa, dan kapan.
export async function listRedemptions(id) {
  await tokenExists(id);
  const { rows } = await meta.query(
    'SELECT username, amount, redeemed_at FROM portal_saldo_redemptions WHERE token_id = $1 ORDER BY id DESC',
    [id],
  );
  return rows.map((r) => ({ username: r.username, amount: Number(r.amount), redeemedAt: r.redeemed_at }));
}

// ---------- saldo akun ----------

export async function getBalance(username) {
  const { rows } = await meta.query('SELECT balance_idr FROM portal_users WHERE username = $1', [username]);
  if (!rows[0]) throw new PortalError(404, 'Akun tidak ditemukan.');
  return Number(rows[0].balance_idr);
}

export async function listEntries(username, { limit = 50 } = {}) {
  const { rows } = await meta.query(
    `SELECT id, amount, balance_after, kind, note, actor, created_at
     FROM portal_saldo_entries WHERE username = $1 ORDER BY id DESC LIMIT $2`,
    [username, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    balanceAfter: Number(r.balance_after),
    kind: r.kind,
    note: r.note,
    actor: r.actor,
    createdAt: r.created_at,
  }));
}

export async function listAccounts() {
  const { rows } = await meta.query(
    'SELECT username, email, role, balance_idr FROM portal_users ORDER BY username',
  );
  return rows.map((r) => ({
    username: r.username,
    email: r.email,
    role: r.role,
    balance: Number(r.balance_idr),
  }));
}

// Penyesuaian manual oleh developer. Amount positif menambah, negatif mengurangi. Catatan wajib.
export async function adjustBalance({ username, amount, note, actor }) {
  if (!isAmount(amount)) throw new PortalError(400, `Nominal harus bilangan bulat, bukan nol, dan maksimal Rp ${MAX_AMOUNT.toLocaleString('id-ID')}.`);
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length < 3 || text.length > 200) throw new PortalError(400, 'Catatan wajib diisi (3 sampai 200 karakter).');
  return withTx(async (client) => {
    const balance = await applyEntry(client, { username, amount, kind: 'adjust', note: text, actor });
    return { balance };
  });
}

// ---------- top-up transfer dengan kode unik ----------

const rupiahText = (n) => `Rp ${Number(n).toLocaleString('id-ID')}`;

async function expireOldTopups() {
  await meta.query("UPDATE portal_topups SET status = 'expired' WHERE status = 'pending' AND expires_at < now()");
}

const mapTopup = (r) => ({
  id: Number(r.id),
  username: r.username,
  provider: r.provider === 'midtrans' ? 'midtrans' : 'manual',
  bankInfo: r.bank_info ?? null,
  baseAmount: Number(r.base_amount),
  uniqueCode: r.unique_code === null ? null : Number(r.unique_code),
  payableAmount: Number(r.payable_amount),
  status: r.status,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  paidAt: r.paid_at,
  confirmedBy: r.confirmed_by,
});

// Validasi nominal dan batas permintaan pending, sama untuk kedua metode.
async function checkNewTopup(username, amount) {
  if (!Number.isSafeInteger(amount) || amount < TOPUP_MIN || amount > TOPUP_MAX || amount % 1000 !== 0) {
    throw new PortalError(400, `Nominal top-up harus kelipatan Rp 1.000, antara ${rupiahText(TOPUP_MIN)} dan ${rupiahText(TOPUP_MAX)}.`);
  }
  await expireOldTopups();
  const { rows: pendingRows } = await meta.query(
    "SELECT COUNT(*)::int AS n FROM portal_topups WHERE username = $1 AND status = 'pending'",
    [username],
  );
  if (pendingRows[0].n >= TOPUP_PENDING_PER_USER) {
    throw new PortalError(400, 'Masih ada top-up yang menunggu. Selesaikan atau batalkan dulu.');
  }
}

// Membuat permintaan top-up. Metode manual: nominal bayar = nominal + kode unik.
// Metode otomatis (midtrans): nominal bayar = nominal, dan respons menyertakan snapToken.
export async function createTopup({ username, amount, bankId = null }) {
  if ((await getPaymentMethod()) === 'midtrans') return createMidtransTopup({ username, amount });
  const accounts = (await readBankAccounts()) ?? [];
  if (!accounts.length) {
    throw new PortalError(503, 'Rekening tujuan belum diatur. Top-up belum bisa dilakukan.');
  }
  const account = bankId ? accounts.find((a) => a.id === bankId) : accounts[0];
  if (!account) throw new PortalError(400, 'Rekening tujuan tidak ditemukan. Pilih rekening lain.');
  await checkNewTopup(username, amount);
  const bankInfo = `${account.bankName} ${account.accountNumber} a.n. ${account.accountName}`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { rows: used } = await meta.query("SELECT unique_code FROM portal_topups WHERE status = 'pending'");
    const taken = new Set(used.map((r) => Number(r.unique_code)));
    const free: number[] = [];
    for (let c = 1; c <= 999; c += 1) if (!taken.has(c)) free.push(c);
    if (!free.length) throw new PortalError(503, 'Antrean top-up sedang penuh. Coba lagi nanti.');
    const code = free[crypto.randomInt(free.length)];
    try {
      const { rows } = await meta.query(
        `INSERT INTO portal_topups (username, base_amount, unique_code, payable_amount, status, expires_at, bank_info)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6) RETURNING *`,
        [username, amount, code, amount + code, new Date(Date.now() + TOPUP_TTL_MS), bankInfo],
      );
      return mapTopup(rows[0]);
    } catch (err) {
      if (err.code !== '23505') throw err; // kode bentrok dengan permintaan lain: coba kode lain
    }
  }
  throw new PortalError(503, 'Gagal membuat kode top-up. Coba lagi.');
}

export async function listTopups({ username = null, pendingOnly = false, limit = 50 } = {}) {
  await expireOldTopups();
  const where: string[] = [];
  const params: any[] = [];
  if (username) { params.push(username); where.push(`username = $${params.length}`); }
  if (pendingOnly) where.push("status = 'pending'");
  params.push(limit);
  const { rows } = await meta.query(
    `SELECT * FROM portal_topups ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  return rows.map(mapTopup);
}

// Developer mengonfirmasi transfer masuk. Nominal yang diterima harus tepat sama dengan nominal bayar.
// Saldo yang ditambahkan hanya nominal dasar, kode unik tidak ikut menjadi saldo.
export async function confirmTopup({ id, received, actor }) {
  // Kedaluwarsa ditandai di luar transaksi: jika di dalam, penandaan ikut di-ROLLBACK saat error dilempar.
  await expireOldTopups();
  return withTx(async (client) => {
    const { rows } = await client.query('SELECT * FROM portal_topups WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw new PortalError(404, 'Top-up tidak ditemukan.');
    const t = mapTopup(rows[0]);
    if (t.provider === 'midtrans') throw new PortalError(400, 'Top-up otomatis dikonfirmasi oleh Midtrans, bukan manual.');
    if (t.status !== 'pending') throw new PortalError(400, `Top-up sudah ${t.status === 'paid' ? 'dibayar' : t.status === 'expired' ? 'kedaluwarsa' : 'dibatalkan'}.`);
    if (Number(received) !== t.payableAmount) {
      throw new PortalError(400, `Nominal diterima harus tepat ${rupiahText(t.payableAmount)}.`);
    }
    await client.query("UPDATE portal_topups SET status = 'paid', paid_at = now(), confirmed_by = $2 WHERE id = $1", [id, actor]);
    const balance = await applyEntry(client, { username: t.username, amount: t.baseAmount, kind: 'topup', note: `Top-up #${id}`, actor });
    return { balance };
  });
}

// Pembatalan oleh pemilik permintaan atau developer. Kode unik langsung bebas dipakai lagi.
export async function cancelTopup({ id, username, isDeveloper }) {
  const { rows } = await meta.query("SELECT username, status FROM portal_topups WHERE id = $1", [id]);
  if (!rows[0] || (!isDeveloper && rows[0].username !== username)) throw new PortalError(404, 'Top-up tidak ditemukan.');
  const { rowCount } = await meta.query("UPDATE portal_topups SET status = 'cancelled' WHERE id = $1 AND status = 'pending'", [id]);
  if (!rowCount) throw new PortalError(400, 'Top-up ini tidak lagi menunggu pembayaran.');
  return { cancelled: true };
}

// ---------- daftar rekening tujuan transfer top-up (diatur developer) ----------

const BANKS_KEY = 'topup_banks';
const LEGACY_BANK_KEY = 'topup_bank'; // rekening tunggal versi lama, dibaca bila daftar belum pernah disimpan
const MAX_BANK_ACCOUNTS = 10;

export interface TopupAccount {
  id: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
}

async function readBankAccounts(): Promise<TopupAccount[] | null> {
  const { rows } = await meta.query('SELECT key, value FROM portal_app_settings WHERE key = ANY($1)', [[BANKS_KEY, LEGACY_BANK_KEY]]);
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (byKey[BANKS_KEY] !== undefined) return JSON.parse(byKey[BANKS_KEY]);
  if (byKey[LEGACY_BANK_KEY] !== undefined) {
    const v = JSON.parse(byKey[LEGACY_BANK_KEY]);
    return [{ id: 'legacy', bankName: v.bankName, accountNumber: v.accountNumber, accountName: v.accountName }];
  }
  return null;
}

async function saveBankAccounts(list: TopupAccount[], actor: string) {
  await meta.query(
    `INSERT INTO portal_app_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [BANKS_KEY, JSON.stringify(list), actor],
  );
}

function normalizeBank({ bankName, accountNumber, accountName }: { bankName?: unknown; accountNumber?: unknown; accountName?: unknown }) {
  const name = typeof bankName === 'string' ? bankName.trim() : '';
  const holder = typeof accountName === 'string' ? accountName.trim() : '';
  const number = typeof accountNumber === 'string' ? accountNumber.replace(/[\s-]/g, '') : '';
  if (name.length < 2 || name.length > 40) throw new PortalError(400, 'Nama bank wajib diisi (2 sampai 40 karakter).');
  if (!/^[0-9]{6,30}$/.test(number)) throw new PortalError(400, 'Nomor rekening harus angka 6 sampai 30 digit.');
  if (holder.length < 3 || holder.length > 60) throw new PortalError(400, 'Atas nama wajib diisi (3 sampai 60 karakter).');
  return { bankName: name, accountNumber: number, accountName: holder };
}

export async function getTopupBankInfo() {
  const list: TopupAccount[] = (await readBankAccounts()) ?? [];
  return { configured: list.length > 0, accounts: list };
}

export async function addTopupBank({ actor, ...input }) {
  const fields = normalizeBank(input);
  const list: TopupAccount[] = (await readBankAccounts()) ?? [];
  if (list.length >= MAX_BANK_ACCOUNTS) throw new PortalError(400, `Maksimal ${MAX_BANK_ACCOUNTS} rekening tujuan.`);
  list.push({ id: crypto.randomBytes(4).toString('hex'), ...fields });
  await saveBankAccounts(list, actor);
  return getTopupBankInfo();
}

export async function updateTopupBank({ id, actor, ...input }) {
  const fields = normalizeBank(input);
  const list: TopupAccount[] = (await readBankAccounts()) ?? [];
  const idx = list.findIndex((a) => a.id === id);
  if (idx < 0) throw new PortalError(404, 'Rekening tidak ditemukan.');
  list[idx] = { id, ...fields };
  await saveBankAccounts(list, actor);
  return getTopupBankInfo();
}

export async function deleteTopupBank({ id, actor }) {
  const list: TopupAccount[] = (await readBankAccounts()) ?? [];
  const next = list.filter((a) => a.id !== id);
  if (next.length === list.length) throw new PortalError(404, 'Rekening tidak ditemukan.');
  await saveBankAccounts(next, actor);
  return getTopupBankInfo();
}

// ---------- metode pembayaran top-up: manual (rekening + kode unik) atau otomatis (Midtrans) ----------

export type PaymentMethod = 'manual' | 'midtrans';
const METHOD_KEY = 'payment_method';

export async function getPaymentMethod(): Promise<PaymentMethod> {
  const { rows } = await meta.query('SELECT value FROM portal_app_settings WHERE key = $1', [METHOD_KEY]);
  return rows[0]?.value === 'midtrans' ? 'midtrans' : 'manual';
}

// Yang boleh dilihat browser: metode aktif, apakah Midtrans siap, dan client key untuk snap.js.
export async function getPaymentSettings() {
  const ready = midtransReady();
  return {
    method: await getPaymentMethod(),
    midtransReady: ready,
    clientKey: ready ? config.midtrans.clientKey : '',
    scriptUrl: ready ? snapScriptUrl() : '',
  };
}

export async function setPaymentMethod({ method, actor }) {
  if (method !== 'manual' && method !== 'midtrans') throw new PortalError(400, 'Metode harus manual atau midtrans.');
  if (method === 'midtrans' && !midtransReady()) {
    throw new PortalError(503, 'Midtrans belum siap: isi MIDTRANS_SERVER_KEY dan MIDTRANS_CLIENT_KEY di server, lalu restart layanan.');
  }
  await meta.query(
    `INSERT INTO portal_app_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [METHOD_KEY, method, actor],
  );
  return getPaymentSettings();
}

const newOrderId = () => `TOP-${crypto.randomBytes(9).toString('hex')}`;

// Top-up Midtrans: nominal bayar = nominal (tanpa kode unik). Order ID dibuat di server dan dikirim ke Midtrans.
async function createMidtransTopup({ username, amount }) {
  if (!midtransReady()) throw new PortalError(503, 'Pembayaran otomatis belum dikonfigurasi di server.');
  await checkNewTopup(username, amount);
  const orderId = newOrderId();
  const { rows } = await meta.query(
    `INSERT INTO portal_topups (username, base_amount, unique_code, payable_amount, status, expires_at, provider, provider_order_id)
     VALUES ($1, $2, NULL, $2, 'pending', $3, 'midtrans', $4) RETURNING *`,
    [username, amount, new Date(Date.now() + TOPUP_TTL_MS), orderId],
  );
  const row = rows[0];
  let snapToken: string;
  try {
    snapToken = await createSnapTransaction({ orderId, grossAmount: amount, username });
  } catch (err) {
    // Transaksi tidak terbentuk di Midtrans: batalkan supaya tidak ikut menghitung batas permintaan pending.
    await meta.query("UPDATE portal_topups SET status = 'cancelled', provider_status = 'snap_failed' WHERE id = $1", [row.id]);
    throw err;
  }
  await meta.query('UPDATE portal_topups SET snap_token = $2 WHERE id = $1', [row.id, snapToken]);
  return { ...mapTopup(row), snapToken };
}

// Mengembalikan token Snap untuk permintaan Midtrans yang masih menunggu (dibuka lagi setelah popup ditutup).
export async function payMidtransTopup({ id, username, isDeveloper }) {
  await expireOldTopups();
  const { rows } = await meta.query('SELECT * FROM portal_topups WHERE id = $1', [id]);
  const t = rows[0];
  if (!t || (!isDeveloper && t.username !== username)) throw new PortalError(404, 'Top-up tidak ditemukan.');
  if (t.provider !== 'midtrans') throw new PortalError(400, 'Top-up ini tidak memakai pembayaran otomatis.');
  if (t.status !== 'pending') throw new PortalError(400, 'Top-up ini tidak lagi menunggu pembayaran.');
  if (t.snap_token) return { snapToken: t.snap_token };
  const snapToken = await createSnapTransaction({ orderId: t.provider_order_id, grossAmount: Number(t.base_amount), username: t.username });
  await meta.query('UPDATE portal_topups SET snap_token = $2 WHERE id = $1', [id, snapToken]);
  return { snapToken };
}

// Menerapkan status transaksi Midtrans ke permintaan top-up. Kredit saldo hanya terjadi sekali (status "paid").
// Pembayaran yang masuk setelah permintaan kedaluwarsa atau dibatalkan tetap dikreditkan, karena uangnya sudah diterima.
export async function settleMidtransOrder(orderId: string, status: MidtransStatus): Promise<{ outcome: MidtransOutcome; topup: ReturnType<typeof mapTopup> }> {
  const outcome = classifyTransaction(status.transaction_status, status.fraud_status);
  return withTx(async (client) => {
    const { rows } = await client.query('SELECT * FROM portal_topups WHERE provider_order_id = $1 FOR UPDATE', [orderId]);
    if (!rows[0]) throw new PortalError(404, 'Top-up tidak ditemukan.');
    const t = rows[0];
    if (t.status === 'paid') return { outcome: 'paid' as const, topup: mapTopup(t) };
    if (outcome === 'paid') {
      if (Math.round(Number(status.gross_amount)) !== Number(t.base_amount)) {
        throw new PortalError(400, 'Nominal pembayaran tidak sesuai dengan top-up.');
      }
      await client.query(
        "UPDATE portal_topups SET status = 'paid', paid_at = now(), provider_status = $2, provider_tx_id = $3, payment_type = $4 WHERE id = $1",
        [t.id, status.transaction_status, status.transaction_id ?? null, status.payment_type ?? null],
      );
      await applyEntry(client, {
        username: t.username, amount: Number(t.base_amount), kind: 'topup', note: `Top-up #${t.id} (Midtrans)`, actor: 'midtrans',
      });
    } else {
      const next = outcome === 'pending' ? null : outcome;
      await client.query(
        `UPDATE portal_topups
            SET provider_status = $2,
                provider_tx_id = COALESCE($3, provider_tx_id),
                payment_type = COALESCE($4, payment_type),
                status = CASE WHEN status = 'pending' AND $5::text IS NOT NULL THEN $5::text ELSE status END
          WHERE id = $1`,
        [t.id, status.transaction_status, status.transaction_id ?? null, status.payment_type ?? null, next],
      );
    }
    const { rows: after } = await client.query('SELECT * FROM portal_topups WHERE id = $1', [t.id]);
    return { outcome, topup: mapTopup(after[0]) };
  });
}

// Pemeriksaan status dari browser setelah popup Snap ditutup (dipakai juga saat webhook belum sampai, mis. di lokal).
export async function syncMidtransTopup({ id, username, isDeveloper }) {
  const { rows } = await meta.query('SELECT provider, provider_order_id, username FROM portal_topups WHERE id = $1', [id]);
  const t = rows[0];
  if (!t || (!isDeveloper && t.username !== username)) throw new PortalError(404, 'Top-up tidak ditemukan.');
  if (t.provider !== 'midtrans') throw new PortalError(400, 'Top-up ini tidak memakai pembayaran otomatis.');
  const status = await fetchTransactionStatus(t.provider_order_id);
  if (!status) {
    const { rows: cur } = await meta.query('SELECT * FROM portal_topups WHERE id = $1', [id]);
    return { outcome: 'pending', topup: mapTopup(cur[0]) };
  }
  return settleMidtransOrder(t.provider_order_id, status);
}

// Notifikasi (webhook) dari Midtrans. Signature diverifikasi, lalu status diambil ulang dari API sebelum mengkredit.
export async function handleMidtransNotification(body) {
  if (!midtransReady()) throw new PortalError(503, 'Pembayaran otomatis belum dikonfigurasi di server.');
  const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const p = {
    order_id: str(body?.order_id),
    status_code: str(body?.status_code),
    gross_amount: str(body?.gross_amount),
    signature_key: str(body?.signature_key),
  };
  if (!p.order_id || !p.status_code || !p.gross_amount || !p.signature_key) {
    throw new PortalError(400, 'Notifikasi tidak lengkap.');
  }
  if (!verifyNotificationSignature(p)) throw new PortalError(403, 'Signature notifikasi tidak valid.');
  const status = await fetchTransactionStatus(p.order_id);
  if (!status) throw new PortalError(404, 'Transaksi tidak dikenal.');
  const { outcome } = await settleMidtransOrder(p.order_id, status);
  return { ok: true, outcome };
}

// ---------- pemakaian per jam (tagihan saldo) ----------

const GB = 1024 * 1024 * 1024;
const HOUR_MS = 60 * 60 * 1000;

// Tarif per jam untuk satu project, dari paketnya. Di atas 1 GB: kelipatan tarif 1 GB.
export function hourlyRate(planBytes: number): number {
  const tier = TARIFF_PER_HOUR.find((t) => planBytes <= t.bytes);
  if (tier) return tier.rate;
  const top = TARIFF_PER_HOUR[TARIFF_PER_HOUR.length - 1];
  return top.rate * Math.ceil(planBytes / GB);
}

// Menagih satu jam pemakaian untuk setiap akun user: jumlah tarif semua project yang tidak dijeda. Dipanggil berkala (lihat quota.ts).
// Saldo tidak pernah minus. Bila saldo kurang, sisanya ditagih dan akun dibekukan lewat pemeriksaan kuota.
// Jam yang terlewat saat server mati tidak ditagih ulang.
export async function chargeHourly(now = new Date()) {
  const hour = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const { rows: due } = await meta.query(
    `SELECT username FROM portal_users
     WHERE role = 'user' AND (last_charged_hour IS NULL OR last_charged_hour < $1)`,
    [hour],
  );
  let charged = 0;
  for (const { username } of due) {
    try {
      charged += await withTx(async (client) => {
        const { rows } = await client.query(
          'SELECT balance_idr, last_charged_hour FROM portal_users WHERE username = $1 FOR UPDATE',
          [username],
        );
        const user = rows[0];
        if (!user) return 0;
        if (user.last_charged_hour && new Date(user.last_charged_hour) >= hour) return 0;
        const { rows: billable } = await client.query(
          "SELECT plan_bytes FROM portal_projects WHERE owner_username = $1 AND status <> 'paused'",
          [username],
        );
        const due = billable.reduce((sum, p) => sum + hourlyRate(Number(p.plan_bytes)), 0);
        const balance = Number(user.balance_idr);
        let amount = 0;
        if (due > 0 && balance > 0) {
          amount = Math.min(balance, due);
          await applyEntry(client, {
            username,
            amount: -amount,
            kind: 'charge',
            note: `Pemakaian ${hour.toISOString().slice(0, 13)}:00 UTC, ${billable.length} project aktif, ${due}/jam`,
            actor: 'system',
          });
        }
        await client.query('UPDATE portal_users SET last_charged_hour = $2 WHERE username = $1', [username, hour]);
        return amount;
      });
    } catch (err) {
      console.error(`[billing] tagihan ${username} gagal:`, (err as Error).message);
    }
  }
  return { hour, accounts: due.length, charged };
}

// Info tagihan untuk halaman Saldo: tarif, jumlah project, biaya per jam, dan perkiraan sisa jam.
export async function getBilling(username: string) {
  const { rows: userRows } = await meta.query('SELECT balance_idr FROM portal_users WHERE username = $1', [username]);
  if (!userRows[0]) throw new PortalError(404, 'Akun tidak ditemukan.');
  const { rows } = await meta.query(
    'SELECT slug, plan_bytes, status FROM portal_projects WHERE owner_username = $1 ORDER BY created_at DESC',
    [username],
  );
  const projects = rows.map((p) => ({
    slug: p.slug as string,
    planBytes: Number(p.plan_bytes),
    hourlyRate: hourlyRate(Number(p.plan_bytes)),
    paused: p.status === 'paused',
  }));
  const billable = projects.filter((p) => !p.paused);
  const perHour = billable.reduce((sum, p) => sum + p.hourlyRate, 0);
  const balance = Number(userRows[0].balance_idr);
  return {
    projects,
    projectCount: billable.length,
    pausedCount: projects.length - billable.length,
    hourlyCost: perHour,
    hoursLeft: perHour > 0 ? Math.floor(balance / perHour) : null,
  };
}

// Membuat project, mengganti paket, atau melanjutkan project yang dijeda butuh saldo minimal satu jam untuk paket itu.
// Developer tidak ditagih.
export async function assertBalanceForHour(username: string, planBytes: number) {
  const { rows } = await meta.query('SELECT balance_idr, role FROM portal_users WHERE username = $1', [username]);
  if (!rows[0] || rows[0].role === 'developer') return;
  const need = hourlyRate(planBytes);
  if (Number(rows[0].balance_idr) < need) {
    throw new PortalError(402, `Saldo kurang dari Rp ${need.toLocaleString('id-ID')} (tarif satu jam untuk paket ini). Top-up dulu.`);
  }
}
