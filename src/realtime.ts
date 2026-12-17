// Realtime tahap 1: notifikasi perubahan yang dibuat lewat editor portal (insert, update, delete).
// Perubahan dari luar portal (aplikasi lain, psql) belum terkirim. Itu perlu LISTEN/NOTIFY atau replikasi logis.
// Hanya berisi nama tabel dan jenis operasi, tidak pernah isi baris.
// Koneksi disimpan di memori. Satu proses, jadi tidak perlu broker. Restart = klien menyambung ulang.

const HEARTBEAT_MS = 25_000;
const MAX_STREAM_MS = 10 * 60_000; // ditutup berkala supaya token sesi Clerk diperbarui saat menyambung lagi
const MAX_PER_USER = 6;
const MAX_TOTAL = 200;

export interface RealtimeSink {
  write(text: string): void;
  end(): void;
  onClose(fn: () => void): void;
}

interface SubEntry {
  sink: RealtimeSink;
  username: string;
}

const subs = new Map<string, Set<SubEntry>>(); // slug -> Set<{ res, username }>
const perUser = new Map<string, number>(); // username -> jumlah koneksi aktif
let total = 0;

// Mendaftarkan stream SSE. sink = { write(teks), end(), onClose(fn) } (tidak terikat ke Express atau Hono).
// Mengembalikan fungsi cleanup, atau null jika melewati batas.
export function subscribe(slug: string, username: string, sink: RealtimeSink): (() => void) | null {
  if (total >= MAX_TOTAL || (perUser.get(username) ?? 0) >= MAX_PER_USER) return null;

  const entry: SubEntry = { sink, username };
  if (!subs.has(slug)) subs.set(slug, new Set());
  subs.get(slug)!.add(entry);
  total += 1;
  perUser.set(username, (perUser.get(username) ?? 0) + 1);

  const heartbeat = setInterval(() => sink.write(': ping\n\n'), HEARTBEAT_MS);
  const stop = setTimeout(() => sink.end(), MAX_STREAM_MS);

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(stop);
    const set = subs.get(slug);
    if (set) {
      set.delete(entry);
      if (set.size === 0) subs.delete(slug);
    }
    total -= 1;
    const n = (perUser.get(username) ?? 1) - 1;
    if (n > 0) perUser.set(username, n);
    else perUser.delete(username);
  };
  sink.onClose(cleanup);
  return cleanup;
}

// Mengirim event ke semua klien yang sedang membuka project ini.
export function publish(slug: string, event: unknown): void {
  const set = subs.get(slug);
  if (!set || set.size === 0) return;
  const data = `event: change\ndata: ${JSON.stringify(event)}\n\n`;
  for (const { sink } of set) sink.write(data);
}

export function subscriberCount(): number {
  return total;
}

// Mengecek batas koneksi sebelum stream dimulai (dipakai untuk membalas 429 lebih dulu).
export function canSubscribe(username: string): boolean {
  return !(total >= MAX_TOTAL || (perUser.get(username) ?? 0) >= MAX_PER_USER);
}
