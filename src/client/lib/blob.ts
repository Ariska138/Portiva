import { useEffect, useState } from 'react';
import { fetchBlobUrl } from './api';

// Gambar yang butuh header Authorization (mis. QRIS) diambil lalu dijadikan URL lokal.
// URL dibebaskan saat komponen pindah atau path berubah. Jika gagal, hasilnya null.
export function useAuthedBlobUrl(path: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let created: string | null = null;
    fetchBlobUrl(path)
      .then((u) => {
        if (cancelled) {
          URL.revokeObjectURL(u);
          return;
        }
        created = u;
        setUrl(u);
      })
      .catch(() => {
        if (!cancelled) setUrl(null);
      });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [path]);

  return path ? url : null;
}
