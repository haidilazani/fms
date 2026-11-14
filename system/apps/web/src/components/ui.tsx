'use client';
import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, Lock, X, XCircle } from 'lucide-react';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import { titleCase } from '@/lib/format';

export const cx = clsx;

// ------------------------------------------------------------------ layout
export function PageHeader({ title, subtitle, actions, back }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {back && <Link href={back} className="mb-1 inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink"><ChevronLeft size={14} /> Back</Link>}
        <h1 className="text-xl font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cx('card', className)}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={pad ? 'p-4' : ''}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-medium text-ink-3">{label}</div>
      <div className="num mt-1 text-2xl font-semibold tracking-tight text-ink">{value}</div>
      {hint && <div className={cx('mt-1 text-xs', tone === 'bad' ? 'text-red' : tone === 'warn' ? 'text-amber' : tone === 'good' ? 'text-green' : 'text-ink-3')}>{hint}</div>}
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: ReactNode; hidden?: boolean }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.filter((t) => !t.hidden).map((t) => (
        <button key={t.key} className={cx('tab', value === t.key && 'tab-active')} onClick={() => onChange(t.key)}>{t.label}</button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ status badges
const TONES: Record<string, string> = {
  neutral: 'bg-canvas text-ink-2 border-line', blue: 'bg-blue-soft text-navy border-navy/15', teal: 'bg-teal-soft text-teal border-teal/20',
  green: 'bg-green-soft text-green border-green/20', amber: 'bg-amber-soft text-amber border-amber/25', red: 'bg-red-soft text-red border-red/20',
};
const STATUS_TONE: Record<string, string> = {
  draft: 'neutral', pending_approval: 'amber', submitted: 'amber', approved: 'blue', posted: 'teal', paid: 'green', reimbursed: 'green',
  rejected: 'red', void: 'red', reversed: 'neutral', open: 'green', soft_closed: 'amber', hard_closed: 'neutral',
  unmatched: 'amber', proposed: 'blue', reconciled: 'green', excluded: 'neutral', confirmed: 'green',
  production: 'green', candidate: 'amber', archived: 'neutral', pending: 'amber', accepted: 'green', corrected: 'blue', auto_applied: 'teal',
  info: 'neutral', superseded: 'neutral', valid: 'green', Valid: 'green', invalid: 'red', cancelled: 'neutral', active: 'green', disabled: 'red', anonymised: 'neutral', published: 'green',
};
export function Badge({ children, tone = 'neutral', icon }: { children: ReactNode; tone?: keyof typeof TONES | string; icon?: ReactNode }) {
  return <span className={cx('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap', TONES[tone] ?? TONES.neutral)}>{icon}{children}</span>;
}
export function StatusBadge({ status }: { status?: string | null }) {
  if (!status) return null;
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{titleCase(status)}</Badge>;
}
export function RiskBadge({ risk }: { risk?: number | string | null }) {
  if (risk === null || risk === undefined) return null;
  const r = Number(risk);
  const tone = r >= 0.8 ? 'red' : r >= 0.6 ? 'amber' : 'green';
  return <Badge tone={tone} icon={r >= 0.8 ? <AlertTriangle size={11} /> : undefined}>{r >= 0.8 ? 'High' : r >= 0.6 ? 'Medium' : 'Low'} risk · {Math.round(r * 100)}%</Badge>;
}

// ------------------------------------------------------------------ feedback
export function Spinner({ label }: { label?: string }) {
  return <div className="flex items-center gap-2 p-6 text-sm text-ink-3"><Loader2 className="animate-spin" size={16} />{label ?? 'Loading…'}</div>;
}
export function Empty({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center text-sm text-ink-3">{icon}{children}</div>;
}
export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error as ApiError;
  const forbidden = e?.status === 403;
  return (
    <div className={cx('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm', forbidden ? 'border-amber/30 bg-amber-soft text-amber' : 'border-red/25 bg-red-soft text-red')}>
      {forbidden ? <Lock size={16} className="mt-0.5 shrink-0" /> : <XCircle size={16} className="mt-0.5 shrink-0" />}
      <div>
        <div>{e?.message ?? String(error)}</div>
        {e?.body?.code && <div className="mt-0.5 text-[11px] opacity-80">{e.body.code}{e.body.rule ? ` · ${e.body.rule}` : ''}{e.body.source === 'database' ? ' · enforced by the database' : ''}</div>}
      </div>
    </div>
  );
}
export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return (
    <div className={cx('flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed', tone === 'warn' ? 'border-amber/30 bg-amber-soft text-amber' : 'border-navy/10 bg-blue-soft text-navy')}>
      <Info size={14} className="mt-0.5 shrink-0" /><div>{children}</div>
    </div>
  );
}

// ------------------------------------------------------------------ toasts
type Toast = { id: number; text: string; tone: 'ok' | 'err' };
const ToastCtx = createContext<{ ok: (t: string) => void; err: (e: unknown) => void }>({ ok: () => {}, err: () => {} });
export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast['tone']) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { id, text, tone }]);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), tone === 'err' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={{ ok: (t) => push(t, 'ok'), err: (e) => push((e as any)?.message ?? String(e), 'err') }}>
      {children}
      <div className="fixed bottom-4 right-4 z-[60] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
        {list.map((t) => (
          <div key={t.id} role="status" className={cx('flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm shadow-lg', t.tone === 'ok' ? 'border-green/20 bg-surface text-ink' : 'border-red/25 bg-red-soft text-red')}>
            {t.tone === 'ok' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-green" /> : <XCircle size={16} className="mt-0.5 shrink-0" />}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ------------------------------------------------------------------ modal
export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/40 p-4 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal className={cx('card w-full shadow-xl', wide ? 'max-w-3xl' : 'max-w-lg')}>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h3 className="text-sm font-semibold">{title}</h3>
          <button onClick={onClose} className="text-ink-3 hover:text-ink" aria-label="Close"><X size={18} /></button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ forms
export function Field({ label, children, hint, className }: { label: string; children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-ink-3">{hint}</span>}
    </label>
  );
}

export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between px-3 py-2 text-xs text-ink-3">
      <span>{total.toLocaleString()} records</span>
      <div className="flex items-center gap-2">
        <button className="btn-ghost btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft size={14} /></button>
        <span>Page {page} of {pages}</span>
        <button className="btn-ghost btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight size={14} /></button>
      </div>
    </div>
  );
}

/** A button that is shown disabled with the reason when RBAC/ABAC/SoD blocks the action. */
export function ActionButton({ action, onClick, children, variant = 'btn-primary', busy }: { action?: { allowed: boolean; reason?: string | null }; onClick: () => void; children: ReactNode; variant?: string; busy?: boolean }) {
  if (!action) return null;
  return (
    <span title={action.allowed ? undefined : action.reason ?? undefined} className="inline-flex">
      <button className={variant} disabled={!action.allowed || busy} onClick={onClick}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : !action.allowed ? <Lock size={13} /> : null}{children}
      </button>
    </span>
  );
}
