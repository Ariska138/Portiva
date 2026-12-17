// Memuat snap.js Midtrans dan membuka popup pembayaran. Client key datang dari server (/api/topups/method).
import { api } from './api';

interface SnapCallbacks {
  onSuccess?: (result: unknown) => void;
  onPending?: (result: unknown) => void;
  onError?: (result: unknown) => void;
  onClose?: () => void;
}

interface SnapGlobal {
  snap?: { pay: (token: string, callbacks: SnapCallbacks) => void };
}

let loading: Promise<void> | null = null;

function loadSnap(clientKey: string, scriptUrl: string): Promise<void> {
  if ((window as unknown as SnapGlobal).snap) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = scriptUrl;
    script.async = true;
    script.setAttribute('data-client-key', clientKey);
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Gagal memuat halaman pembayaran Midtrans. Coba lagi.'));
    };
    document.head.append(script);
  });
  return loading;
}

// Membuka popup Snap. Setelah popup selesai (apa pun hasilnya), status disinkronkan dari server lalu onDone dipanggil.
// Saldo hanya bertambah setelah server memverifikasi status, bukan dari callback browser.
export async function openSnapPayment(
  opts: { topupId: number; snapToken: string; clientKey: string; scriptUrl: string },
  onDone: () => void,
): Promise<void> {
  await loadSnap(opts.clientKey, opts.scriptUrl);
  const snap = (window as unknown as SnapGlobal).snap;
  if (!snap) throw new Error('Halaman pembayaran Midtrans tidak tersedia.');
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    api(`/api/topups/${opts.topupId}/sync`, { method: 'POST' })
      .catch(() => undefined)
      .finally(onDone);
  };
  snap.pay(opts.snapToken, {
    onSuccess: finish,
    onPending: finish,
    onError: finish,
    onClose: finish,
  });
}
