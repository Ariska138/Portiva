// Notifikasi Telegram untuk portal (bot khusus pg_portal).
// Tidak aktif bila TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID kosong.
// Token tidak pernah ditulis ke log atau pesan error.
import { config } from './config.js';

const API_TIMEOUT_MS = 10_000;

export function telegramEnabled(): boolean {
  return Boolean(config.telegram.botToken && config.telegram.chatId);
}

export async function sendTelegram(text: string): Promise<boolean> {
  if (!telegramEnabled()) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.telegram.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: config.telegram.chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[notify] Telegram menolak pesan (HTTP ${res.status})`);
      return false;
    }
    return true;
  } catch (err) {
    // Jangan cetak err.message mentah: pada beberapa error fetch URL (berisi token) ikut terbawa.
    console.error(`[notify] gagal kirim Telegram (${(err as Error).name})`);
    return false;
  }
}
