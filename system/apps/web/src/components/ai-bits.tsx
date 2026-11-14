'use client';
import { Sparkles } from 'lucide-react';
import { cx } from './ui';

/** Shows text with the spans that drove a categorisation highlighted (explainability, NFR-07). */
export function Highlighted({ text, spans }: { text: string; spans?: number[][] }) {
  if (!spans?.length) return <span>{text}</span>;
  const out: React.ReactNode[] = [];
  let i = 0;
  spans.forEach(([a, b], k) => {
    if (a > i) out.push(<span key={`t${k}`}>{text.slice(i, a)}</span>);
    out.push(<mark key={`m${k}`} className="rounded bg-amber-soft px-0.5 text-ink">{text.slice(a, b)}</mark>);
    i = b;
  });
  if (i < text.length) out.push(<span key="end">{text.slice(i)}</span>);
  return <span>{out}</span>;
}

export interface TopK { accountId: number; code?: string; name?: string; probability: number }

/** Top-3 account suggestions with confidence; clicking one applies it. */
export function SuggestionChips({ top, onPick, selected, compact }: { top: TopK[]; onPick?: (accountId: number) => void; selected?: number | null; compact?: boolean }) {
  if (!top?.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Sparkles size={12} className="text-teal" />
      {top.slice(0, 3).map((t, i) => (
        <button key={t.accountId} type="button" disabled={!onPick} onClick={() => onPick?.(t.accountId)} title={t.name}
          className={cx('rounded-full border px-2 py-0.5 text-[11px] transition-colors', selected === t.accountId ? 'border-teal bg-teal text-white' : i === 0 ? 'border-teal/40 bg-teal-soft text-teal hover:bg-teal/15' : 'border-line bg-surface text-ink-2 hover:bg-canvas', !onPick && 'cursor-default')}>
          {t.code}{!compact && ` ${t.name}`} · {Math.round(t.probability * 100)}%
        </button>
      ))}
    </div>
  );
}

export function Reasons({ reasons }: { reasons?: { text: string; weight?: number | null; code?: string }[] }) {
  if (!reasons?.length) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-[11px] text-ink-2">
      {reasons.map((r, i) => <li key={i} className="flex gap-1"><span className="text-ink-3">•</span>{r.text}</li>)}
    </ul>
  );
}
