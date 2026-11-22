import { forwardRef, useEffect, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, Loader2, X } from 'lucide-react';
import type { FridayErrorInfo } from '@shared/types';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- buttons

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'btn-primary text-accent-contrast font-medium',
  secondary: 'bg-surface-3/80 text-fg border border-line shadow-[inset_0_1px_0_var(--highlight)] hover:border-line-strong hover:bg-elevated',
  ghost: 'text-muted hover:text-fg hover:bg-surface-3',
  danger: 'bg-danger/15 text-danger border border-danger/30 hover:bg-danger/25',
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; icon?: ReactNode; loading?: boolean }>(
  function Button({ variant = 'secondary', size = 'md', icon, loading, className, children, disabled, ...rest }, ref) {
    return (
      <button
        ref={ref}
        className={cx(
          'inline-flex items-center justify-center gap-1.5 rounded-lg transition-colors disabled:opacity-50 disabled:pointer-events-none select-none whitespace-nowrap',
          size === 'sm' ? 'h-7 px-2.5 text-[0.85em]' : 'h-9 px-3.5 text-[0.93em]',
          VARIANTS[variant],
          className,
        )}
        disabled={disabled || loading}
        {...rest}
      >
        {loading ? <Loader2 className="size-3.5 animate-spin" /> : icon}
        {children}
      </button>
    );
  },
);

export function IconButton({ label, children, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button aria-label={label} title={label} className={cx('inline-flex size-8 items-center justify-center rounded-lg text-muted hover:bg-surface-3 hover:text-fg transition-colors disabled:opacity-40', className)} {...rest}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- inputs

const fieldBase = 'w-full rounded-lg border border-line bg-surface-2 px-3 text-fg placeholder:text-faint focus:border-accent focus:outline-none transition-colors';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(fieldBase, 'h-9', className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx(fieldBase, 'py-2 leading-relaxed', className)} {...rest} />;
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cx(fieldBase, 'h-9 pr-8 appearance-none bg-[length:12px] bg-no-repeat bg-[right_10px_center]', className)} {...rest}>
      {children}
    </select>
  );
}

export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  return (
    <label className={cx('flex items-start justify-between gap-6 py-2', disabled ? 'opacity-50' : 'cursor-pointer')}>
      <span>
        <span className="block text-fg">{label}</span>
        {description && <span className="block text-[0.86em] text-muted mt-0.5">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx('relative mt-0.5 h-5 w-9 shrink-0 rounded-full p-0 transition-colors', checked ? 'bg-accent' : 'bg-surface-3 ring-1 ring-inset ring-line-strong')}
      >
        <span className={cx('absolute left-0 top-0.5 size-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-[18px]' : 'translate-x-0.5')} />
      </button>
    </label>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[0.86em] font-medium text-muted mb-1.5">{label}</span>
      {children}
      {hint && <span className="block text-[0.8em] text-faint mt-1">{hint}</span>}
    </label>
  );
}

// ---------------------------------------------------------------- surfaces

export function Card({ className, children, title, subtitle, actions, padded = true }: { className?: string; children: ReactNode; title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; padded?: boolean }) {
  return (
    <section className={cx('panel rounded-2xl', className)}>
      {(title || actions) && (
        <header className="flex items-start justify-between gap-3 px-5 pt-4">
          <div className="min-w-0">
            <h3 className="text-[0.95em] font-semibold text-fg">{title}</h3>
            {subtitle && <p className="mt-0.5 text-[0.8em] text-faint">{subtitle}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">{actions}</div>
        </header>
      )}
      <div className={padded ? (title || actions ? 'px-5 pb-5 pt-3' : 'p-5') : ''}>{children}</div>
    </section>
  );
}

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info';
const TONES: Record<Tone, string> = {
  neutral: 'bg-surface-3 text-muted border-line',
  accent: 'soft-accent text-accent border-accent/30',
  success: 'bg-success/12 text-success border-success/30',
  warning: 'bg-warning/12 text-warning border-warning/30',
  danger: 'bg-danger/12 text-danger border-danger/30',
  info: 'bg-info/12 text-info border-info/30',
};

export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cx('inline-flex items-center gap-1 rounded-full border px-2 py-[3px] text-[0.74em] font-medium leading-none whitespace-nowrap', TONES[tone], className)}>{children}</span>;
}

export function StatusDot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  const color = { neutral: 'bg-faint', accent: 'bg-accent', success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger', info: 'bg-info' }[tone];
  return <span className={cx('inline-block size-2 rounded-full', color, pulse && 'pulse-dot')} />;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx('size-4 animate-spin text-muted', className)} />;
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-14 px-6">
      {icon && <div className="icon-tile mb-4 size-12">{icon}</div>}
      <h3 className="text-fg font-semibold">{title}</h3>
      {children && <div className="mt-1.5 max-w-md text-[0.92em] text-muted">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="drag flex items-end justify-between gap-4 px-8 pt-9 pb-5">
      <div className="min-w-0">
        <h1 className="text-[1.7em] font-semibold leading-tight tracking-tight text-fg">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-3xl text-[0.9em] text-muted">{subtitle}</p>}
      </div>
      <div className="no-drag flex items-center gap-2">{actions}</div>
    </header>
  );
}

export function Collapsible({ title, children, defaultOpen = false, right }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 text-left text-[0.88em] text-muted hover:text-fg" aria-expanded={open}>
        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        <span className="flex-1">{title}</span>
        {right}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- errors

export function ErrorBanner({ error, onRetry, onDismiss }: { error: FridayErrorInfo; onRetry?: () => void; onDismiss?: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-danger/30 bg-danger/8 px-4 py-3 fade-in">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <p className="text-fg font-medium">{error.message}</p>
          {error.suggestedAction && <p className="mt-0.5 text-[0.9em] text-muted">{error.suggestedAction}</p>}
          {error.details && (
            <div className="mt-2">
              <Collapsible title="Technical details">
                <pre className="max-h-48 overflow-auto rounded-lg bg-code p-2.5 text-[0.78em] text-muted font-mono whitespace-pre-wrap">{error.details}</pre>
              </Collapsible>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {onRetry && error.retryable !== false && (
            <Button size="sm" onClick={onRetry}>
              Retry
            </Button>
          )}
          {onDismiss && (
            <IconButton label="Dismiss" onClick={onDismiss}>
              <X className="size-4" />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- modal

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 backdrop-blur-[2px]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={cx('flex max-h-[85vh] w-full flex-col rounded-2xl border border-line-strong bg-elevated shadow-panel fade-in', wide ? 'max-w-4xl' : 'max-w-lg')} onMouseDown={(e) => e.stopPropagation()}>
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="font-semibold text-fg">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-auto p-5">{children}</div>
        {footer && <footer className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </div>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-strong bg-surface-3 px-1 py-px font-mono text-[0.75em] text-muted">{children}</kbd>;
}

/** Pill-style segmented control (e.g. Chart / Table). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
