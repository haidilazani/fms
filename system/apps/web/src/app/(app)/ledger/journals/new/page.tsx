'use client';
import { useMutation } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { AccountSelect } from '@/components/pickers';
import { Guard } from '@/components/shell';
import { Card, cx, ErrorBox, Field, Note, PageHeader, useToast } from '@/components/ui';
import { post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { money, num, today } from '@/lib/format';

interface L { accountId: number | null; description: string; debit: string; credit: string }

export default function NewJournal() {
  const router = useRouter(); const toast = useToast(); const { can, me } = useAuth();
  const [h, setH] = useState({ date: today(), memo: '', periodOverride: false });
  const [lines, setLines] = useState<L[]>([{ accountId: null, description: '', debit: '', credit: '' }, { accountId: null, description: '', debit: '', credit: '' }]);
  const [key] = useState(() => `je-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
  const t = useMemo(() => ({ d: lines.reduce((s, l) => s + Number(l.debit || 0), 0), c: lines.reduce((s, l) => s + Number(l.credit || 0), 0) }), [lines]);
  const balanced = Math.abs(t.d - t.c) < 0.005 && t.d > 0;
  const set = (i: number, p: Partial<L>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...p } : l)));
  const m = useMutation({
    mutationFn: (postIt: boolean) => post('/v1/journal-entries', {
      date: h.date, memo: h.memo, post: postIt, periodOverride: h.periodOverride,
      lines: lines.filter((l) => l.accountId && (l.debit || l.credit)).map((l) => ({ accountId: l.accountId, description: l.description || null, debit: l.debit || undefined, credit: l.credit || undefined })),
    }, { 'idempotency-key': `${key}-${postIt ? 'p' : 'd'}` }),
    onSuccess: (r: any) => { toast.ok(r.status === 'posted' ? `Posted as ${r.entryNo}` : 'Draft saved'); router.push(`/ledger/journals/${r.entryId}`); },
  });
  const limit = me?.limits['gl.journal.post'];
  return (
    <Guard perms={['gl.journal.create']}>
      <PageHeader back="/ledger" title="New manual journal"
        actions={<>
          <button className="btn-ghost" disabled={m.isPending || !h.memo} onClick={() => m.mutate(false)}>Save draft</button>
          {can('gl.journal.post') && <button className="btn-primary" disabled={m.isPending || !balanced || !h.memo} onClick={() => m.mutate(true)}>Post</button>}
        </>} />
      <div className="space-y-4">
        <Card>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[180px_1fr_auto]">
            <Field label="Date"><input type="date" className="input" value={h.date} onChange={(e) => setH({ ...h, date: e.target.value })} /></Field>
            <Field label="Memo"><input className="input" value={h.memo} onChange={(e) => setH({ ...h, memo: e.target.value })} placeholder="e.g. Accrued audit fee for the year" /></Field>
            {can('gl.period.override') && <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={h.periodOverride} onChange={(e) => setH({ ...h, periodOverride: e.target.checked })} /> Period override</label>}
          </div>
        </Card>
        <Card pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead><tr><th className="th w-[34%]">Account</th><th className="th">Description</th><th className="th w-36 text-right">Debit</th><th className="th w-36 text-right">Credit</th><th className="th w-8" /></tr></thead>
              <tbody>{lines.map((l, i) => (
                <tr key={i}>
                  <td className="td"><AccountSelect value={l.accountId} onChange={(v) => set(i, { accountId: v })} /></td>
                  <td className="td"><input className="input" value={l.description} onChange={(e) => set(i, { description: e.target.value })} /></td>
                  <td className="td"><input className="input num text-right" inputMode="decimal" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: e.target.value ? '' : l.credit })} /></td>
                  <td className="td"><input className="input num text-right" inputMode="decimal" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: e.target.value ? '' : l.debit })} /></td>
                  <td className="td pt-3"><button aria-label="Remove line" className="text-ink-3 hover:text-red" disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}><Trash2 size={15} /></button></td>
                </tr>))}
                <tr className="font-semibold">
                  <td className="td"><button className="btn-ghost btn-sm" onClick={() => setLines([...lines, { accountId: null, description: '', debit: '', credit: '' }])}><Plus size={13} /> Add line</button></td>
                  <td className="td text-right">Totals</td><td className="td num text-right">{num(t.d)}</td><td className="td num text-right">{num(t.c)}</td><td className="td" />
                </tr>
              </tbody>
            </table>
          </div>
          <div className={cx('border-t border-line px-4 py-2 text-sm', balanced ? 'text-green' : 'text-amber')}>
            {balanced ? 'Balanced ✓' : `Out of balance by ${money(Math.abs(t.d - t.c))} — the database will refuse to post it.`}
          </div>
        </Card>
        <Note>Your posting limit: {limit === undefined ? 'no posting right' : limit === null ? 'unlimited' : money(limit)}. Journals above the SOD-D4 threshold must be posted by a second person. The request carries an Idempotency-Key, so a double-click cannot post twice.</Note>
        <ErrorBox error={m.error} />
      </div>
    </Guard>
  );
}
