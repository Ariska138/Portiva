// Klien Midtrans Snap untuk top-up otomatis: membuat transaksi, mengambil status, dan verifikasi webhook.
// Server key hanya dipakai di server (Basic auth). Client key boleh dikirim ke browser untuk memuat snap.js.
// Alur saldo (kredit, idempotensi) ada di saldo.ts. Modul ini tidak menyentuh database.
import crypto from 'node:crypto';
import { config } from './config.js';
import { PortalError } from './db.js';

const TIMEOUT_MS = 10_000;

export interface MidtransStatus {
  order_id: string;
  status_code: string;
  gross_amount: string;
  transaction_status: string;
  fraud_status?: string;
  payment_type?: string;
  transaction_id?: string;
}

export type MidtransOutcome = 'paid' | 'pending' | 'cancelled' | 'expired';

export function midtransReady(): boolean {
  return Boolean(config.midtrans.serverKey && config.midtrans.clientKey);
}

export function midtransEnv(): 'sandbox' | 'production' {
  return config.midtrans.env;
}

// Host API (transaksi, status). Sandbox dan production memakai host berbeda.
export function apiBaseUrl(env: 'sandbox' | 'production' = midtransEnv()): string {
  return env === 'production' ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
}

export function snapScriptUrl(env: 'sandbox' | 'production' = midtransEnv()): string {
  return env === 'production' ? 'https://app.midtrans.com/snap/snap.js' : 'https://app.sandbox.midtrans.com/snap/snap.js';
}

// Signature webhook: sha512(order_id + status_code + gross_amount + server_key), dalam hex.
export function notificationSignature(p: { order_id: string; status_code: string; gross_amount: string }): string {
  return crypto
    .createHash('sha512')
    .update(`${p.order_id}${p.status_code}${p.gross_amount}${config.midtrans.serverKey}`)
    .digest('hex');
}

export function verifyNotificationSignature(p: {
  order_id: string;
  status_code: string;
  gross_amount: string;
  signature_key: string;
}): boolean {
  if (!config.midtrans.serverKey) return false;
  const expected = Buffer.from(notificationSignature(p));
  const given = Buffer.from(String(p.signature_key ?? '').toLowerCase());
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// Pemetaan status transaksi Midtrans ke status top-up. "pending" = belum ada keputusan (atau perlu review).
export function classifyTransaction(transactionStatus: string, fraudStatus?: string): MidtransOutcome {
  switch (transactionStatus) {
    case 'settlement':
      return 'paid';
    case 'capture':
      // Kartu kredit: hanya "accept" yang dianggap lunas. "challenge" menunggu review di Midtrans.
      return fraudStatus === 'accept' ? 'paid' : 'pending';
    case 'expire':
      return 'expired';
    case 'cancel':
    case 'deny':
    case 'failure':
      return 'cancelled';
    default:
      return 'pending';
  }
}

function authHeader(): string {
  return `Basic ${Buffer.from(`${config.midtrans.serverKey}:`).toString('base64')}`;
}

async function midtransFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    console.error('[midtrans] gagal menghubungi API:', err instanceof Error ? err.message : err);
    throw new PortalError(502, 'Gagal menghubungi Midtrans. Coba lagi.');
  }
}

// Membuat transaksi Snap. Mengembalikan token untuk window.snap.pay().
export async function createSnapTransaction(input: { orderId: string; grossAmount: number; username: string }): Promise<string> {
  if (!midtransReady()) throw new PortalError(503, 'Pembayaran otomatis belum dikonfigurasi di server.');
  const res = await midtransFetch(`${apiBaseUrl()}/snap/v1/transactions`, {
    method: 'POST',
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      transaction_details: { order_id: input.orderId, gross_amount: input.grossAmount },
      customer_details: { first_name: input.username },
      item_details: [{ id: 'TOPUP', price: input.grossAmount, quantity: 1, name: 'Top-up saldo finlupDB' }],
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { token?: string; error_messages?: string[] };
  if (!res.ok || !data.token) {
    console.error('[midtrans] snap gagal:', res.status, data.error_messages?.join('; ') ?? '');
    throw new PortalError(502, 'Midtrans menolak pembuatan pembayaran. Coba lagi.');
  }
  return data.token;
}

// Status transaksi dari API. null jika Midtrans belum mengenal order itu (404).
export async function fetchTransactionStatus(orderId: string): Promise<MidtransStatus | null> {
  if (!midtransReady()) throw new PortalError(503, 'Pembayaran otomatis belum dikonfigurasi di server.');
  const res = await midtransFetch(`${apiBaseUrl()}/v2/${encodeURIComponent(orderId)}/status`, {
    headers: { Authorization: authHeader(), Accept: 'application/json' },
  });
  if (res.status === 404) return null;
  const data = (await res.json().catch(() => null)) as MidtransStatus | null;
  if (!res.ok || !data || !data.transaction_status) {
    console.error('[midtrans] status gagal:', res.status);
    throw new PortalError(502, 'Gagal membaca status pembayaran dari Midtrans.');
  }
  return data;
}
