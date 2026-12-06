import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';

export function Button({
  variant = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
}) {
  const styles = {
    primary: 'bg-primary text-primary-contrast hover:opacity-90',
    secondary: 'border border-line bg-bg text-ink hover:bg-surface-2',
    danger: 'bg-danger text-white hover:opacity-90',
    ghost: 'text-ink hover:bg-surface-2',
  }[variant];
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
    />
  );
}

export function Input({ className = '', ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 ${className}`}
    />
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Card({
  title,
  children,
  className = '',
}: {
  title?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-2xl border border-line bg-surface p-6 ${className}`}>
      {title && <h2 className="mb-4 text-lg font-semibold text-primary-strong">{title}</h2>}
      {children}
    </section>
  );
}

export function Alert({
  tone,
  children,
}: {
  tone: 'danger' | 'ok' | 'warn' | 'info';
  children: ReactNode;
}) {
  const styles = {
    danger: 'border-danger/40 bg-danger/10 text-danger',
    ok: 'border-ok/40 bg-ok/10 text-ok',
    warn: 'border-warn/40 bg-warn/10 text-warn',
    info: 'border-primary/30 bg-primary/10 text-primary-strong',
  }[tone];
  return (
    <div role="alert" className={`rounded-lg border px-3 py-2 text-sm ${styles}`}>
      {children}
    </div>
  );
}

/** Four-digit PIN input: digits only, masked, numeric keypad. */
export function PinInput(props: {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  id?: string;
  name?: string;
}) {
  return (
    <input
      id={props.id}
      name={props.name}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      maxLength={4}
      autoFocus={props.autoFocus}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
      className="block w-32 rounded-lg border border-line bg-bg px-3 py-2 text-center text-lg tracking-[0.6em] text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
      placeholder="••••"
    />
  );
}

export const fmtDateTime = (iso?: string | null) =>
  iso
    ? new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'medium',
        timeZone: 'Africa/Addis_Ababa',
      }).format(new Date(iso))
    : '—';
