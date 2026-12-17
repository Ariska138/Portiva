import type { ReactNode } from 'react';
import { Button, Card, H3 } from './ui';
import { useToast } from './toast';

// Blok perintah atau konfigurasi dengan tombol salin. Teks berasal dari aplikasi (bukan dari server), tetap di-render sebagai teks.
export function CodeBlock({ code, label = 'Salin' }: { code: string; label?: string }) {
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      toast('Disalin ke clipboard.');
    } catch {
      toast('Tidak bisa menyalin. Salin manual.');
    }
  };
  return (
    <div className="relative">
      <pre className="overflow-x-auto whitespace-pre rounded-lg border border-line bg-bg p-3 pr-20 font-mono text-xs leading-relaxed">
        {code}
      </pre>
      <Button variant="ghost" size="sm" className="absolute right-2 top-2" onClick={() => void copy()}>
        {label}
      </Button>
    </div>
  );
}

// Satu langkah panduan: nomor, judul, dan isi.
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <Card>
      <div className="flex items-start gap-3">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent/15 text-sm font-semibold text-accent">
          {n}
        </span>
        <div className="grid min-w-0 flex-1 gap-3">
          <H3>{title}</H3>
          {children}
        </div>
      </div>
    </Card>
  );
}
