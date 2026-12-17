import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from './ui';

// Popup berbasis <dialog> (modal, bisa ditutup dengan Escape). Children menerima fungsi tutup.
// Parent cukup melepas komponen ini di onClose.
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className="m-auto max-h-[90vh] w-[min(94vw,40rem)] overflow-auto rounded-xl border border-line bg-panel p-0 text-text backdrop:bg-black/60"
    >
      <div className="grid gap-4 p-5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-base font-semibold">{title}</h3>
          <Button variant="ghost" size="sm" onClick={close} aria-label="Tutup">
            ✕
          </Button>
        </div>
        {children(close)}
      </div>
    </dialog>
  );
}
