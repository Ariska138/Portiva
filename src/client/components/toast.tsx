import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { toast as sonnerToast } from 'sonner';
import { Toaster } from './shadcn/sonner';

type ToastFn = (message: string) => void;

// Toast memakai Sonner (bagian dari shadcn/ui). API `useToast()` dipertahankan
// supaya call-site yang sudah ada tidak perlu diubah.
export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <Toaster position="bottom-center" />
    </>
  );
}

export function useToast(): ToastFn {
  return useCallback<ToastFn>((message) => {
    sonnerToast(message);
  }, []);
}
