import { useEffect, useRef } from 'react';
import { ApiError, authFetch } from './api';

export interface RealtimeEvent {
  table: string;
  op: 'insert' | 'update' | 'delete';
}

// Status yang tidak ada gunanya dicoba ulang: sesi habis, akses ditolak, atau batas koneksi tercapai.
const STOP_STATUSES = new Set([401, 403, 429]);

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

// Berlangganan perubahan baris dari editor portal (SSE). Server menutup stream berkala (10 menit),
// jadi koneksi disambung ulang dengan token Clerk yang baru. Event tidak membawa isi baris.
export function useProjectEvents(slug: string, onChange: (ev: RealtimeEvent) => void): void {
  const handlerRef = useRef(onChange);

  useEffect(() => {
    handlerRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    const ctrl = new AbortController();

    (async () => {
      while (!ctrl.signal.aborted) {
        try {
          const res = await authFetch(`/api/databases/${encodeURIComponent(slug)}/events`, {
            signal: ctrl.signal,
          });
          if (!res.body) throw new Error('stream');
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            let idx: number;
            while ((idx = buf.indexOf('\n\n')) !== -1) {
              const block = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              const data = block
                .split('\n')
                .filter((l) => l.startsWith('data: '))
                .map((l) => l.slice(6))
                .join('\n');
              if (!data) continue;
              try {
                handlerRef.current(JSON.parse(data) as RealtimeEvent);
              } catch {
                // event rusak diabaikan
              }
            }
          }
        } catch (err) {
          if (ctrl.signal.aborted) return;
          if (err instanceof ApiError && STOP_STATUSES.has(err.status)) return;
        }
        await sleep(3000, ctrl.signal);
      }
    })();

    return () => ctrl.abort();
  }, [slug]);
}
