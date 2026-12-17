import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { Link } from 'react-router-dom';
import type { Managed } from '../../shared/dto';
import { cn } from '@/lib/utils';
import { Badge } from './shadcn/badge';
import { Button as ShadcnButton, buttonVariants } from './shadcn/button';
import { Card as ShadcnCard } from './shadcn/card';
import { Input as ShadcnInput } from './shadcn/input';

// Primitif tampilan. Semua teks dari server dirender sebagai children (escape otomatis oleh React).

type Variant = 'primary' | 'ghost' | 'danger';
type Size = 'md' | 'sm';

const VARIANT_MAP: Record<Variant, 'default' | 'outline' | 'destructive'> = {
  primary: 'default',
  ghost: 'outline',
  danger: 'destructive',
};

export function btnClass(variant: Variant = 'primary', size: Size = 'md', extra = ''): string {
  return cn(buttonVariants({ variant: VARIANT_MAP[variant], size }), extra);
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export function Button({ variant = 'primary', size = 'md', className, type = 'button', ...rest }: ButtonProps) {
  return (
    <ShadcnButton variant={VARIANT_MAP[variant]} size={size} type={type} className={className} {...rest} />
  );
}

export const inputCls =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 py-1 text-sm text-foreground transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <ShadcnInput className={className} {...props} />;
}

// Select native dipertahankan agar API call-site (value/onChange/children) tidak berubah.
export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(inputCls, className)} {...props} />;
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <ShadcnCard
      className={cn('grid gap-3 rounded-xl border-line bg-panel p-5 py-5 shadow-none', className)}
    >
      {children}
    </ShadcnCard>
  );
}

// Kartu dengan tabel lebar: scroll horizontal di layar kecil.
export function ScrollCard({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <Card className={`overflow-x-auto ${className}`}>{children}</Card>;
}

export function H3({ children }: { children: ReactNode }) {
  return <h3 className="text-base font-semibold">{children}</h3>;
}

export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted">{children}</p>;
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <p className="text-sm text-crit">{children}</p>;
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-crit/40 bg-crit/10 p-3 text-sm text-crit">{children}</div>;
}

export function Empty({ children, colSpan }: { children: ReactNode; colSpan?: number }) {
  if (colSpan) {
    return (
      <tr>
        <td colSpan={colSpan} className="py-6 text-center text-sm text-muted">
          {children}
        </td>
      </tr>
    );
  }
  return <p className="py-6 text-center text-sm text-muted">{children}</p>;
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </div>
  );
}

export interface Crumb {
  to?: string;
  text: string;
}

export function Crumbs({ items }: { items: Crumb[] }) {
  return (
    <nav className="flex flex-wrap items-center gap-1 text-sm text-muted">
      {items.map((c, i) => (
        <span key={`${c.text}-${i}`} className="flex items-center gap-1">
          {i > 0 && <span>/</span>}
          {c.to ? (
            <Link to={c.to} className="hover:text-text">
              {c.text}
            </Link>
          ) : (
            <span>{c.text}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

export function ManagedBadge({ managed }: { managed: Managed }) {
  const cls = managed === 'imported' ? 'bg-warn/15 text-warn' : 'bg-accent/15 text-accent';
  return (
    <Badge variant="outline" className={cn('rounded-md border-transparent px-2 py-0.5 text-xs font-medium', cls)}>
      {managed === 'imported' ? 'impor' : 'dibuat'}
    </Badge>
  );
}

export function Stat({
  label,
  value,
  sub,
  valueClassName = '',
  to,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  valueClassName?: string;
  to?: string;
}) {
  const body = (
    <>
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${valueClassName}`}>{value}</div>
      {sub !== undefined && <div className="mt-1 text-xs text-muted">{sub}</div>}
    </>
  );
  const cls = 'block rounded-xl border border-line bg-panel p-4';
  return to ? (
    <Link to={to} className={`${cls} hover:border-accent/60`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Pager({ page, pages, linkFor }: { page: number; pages: number; linkFor: (p: number) => string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-muted">
      {page > 1 ? <Link to={linkFor(page - 1)} className="hover:text-text">← Sebelumnya</Link> : <span />}
      <span>
        Halaman {page} dari {pages}
      </span>
      {page < pages ? <Link to={linkFor(page + 1)} className="hover:text-text">Berikutnya →</Link> : <span />}
    </div>
  );
}

export const thCls = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-muted';
export const tdCls = 'border-t border-line px-3 py-2 align-top';
export const numCls = 'tabular-nums';
