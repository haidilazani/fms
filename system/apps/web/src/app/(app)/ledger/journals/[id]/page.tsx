'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Guard } from '@/components/shell';
import { ActionButton, Card, ErrorBox, Field, Modal, PageHeader, Spinner, StatusBadge, useToast } from '@/components/ui';
import { del, get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, dateTime, num, titleCase } from '@/lib/format';

const SOURCE_HREF: Record<string, (id: number) => string> = {
  bill: (id) => `/payables/${id}`, invoice: (id) => `/receivables/${id}`, journal: (id) => `/ledger/journals/${id}`,
  bank_transaction: () => '/banking', expense: () => '/expenses',
};

export default function JournalPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient(); const toast = useToast(); const { can } = useAuth();
  const q = useQuery({ queryKey: ['journal', id], queryFn: () => get(`/v1/journal-entries/${id}`) });
  const [rev, setRev] = useState(false);
  const [override, setOverride] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['journal', id] }); qc.invalidateQueries({ queryKey: ['journals'] }); };
  const postM = useMutation({ mutationFn: () => post(`/v1/journal-entries/${id}/post`, { periodOverride: override }), onSuccess: (r: any) => { toast.ok(`Posted as ${r.entryNo}`); refresh(); }, onError: toast.err });
  const delM = useMutation({ mutationFn: () => del(`/v1/journal-entries/${id}`), onSuccess: () => { toast.ok('Draft deleted'); history.back(); }, onError: toast.err });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const e = q.data;
  const td = e.lines.reduce((s: number, l: any) => s + Number(l.base_debit), 0), tc = e.lines.reduce((s: number, l: any) => s + Number(l.base_credit), 0);
  return (
    <Guard perms={['gl.journal.read', 'report.read']}>
      <PageHeader back="/ledger" title={<span className="flex items-center gap-2">{e.entry_no ?? `Draft journal #${e.entry_id}`} <StatusBadge status={e.status} /></span>}
        subtitle={<>{date(e.entry_date)} · {titleCase(e.source_type)} · {e.memo}</>}
        actions={<>
          {e.status === 'draft' && e.source_type === 'manual' && can('gl.journal.create') && <button className="btn-ghost" onClick={() => confirm('Delete draft?') && delM.mutate()}>Delete draft</button>}
          {e.status === 'draft' && can('gl.journal.post') && (
            <>
              {can('gl.period.override') && <label className="flex items-center gap-1 text-xs text-ink-2"><input type="checkbox" checked={override} onChange={(x) => setOverride(x.target.checked)} /> period override</label>}
              <ActionButton action={{ allowed: e.actions.post, reason: 'Above your posting limit (ABAC)' }} busy={postM.isPending} onClick={() => postM.mutate()}>Post</ActionButton>
            </>
          )}
          {e.actions.reverse && <button className="btn-danger" onClick={() => setRev(true)}>Reverse</button>}
        </>} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
        <Card title="Lines" pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead><tr><th className="th">#</th><th className="th">Account</th><th className="th">Description</th><th className="th">Contact</th><th className="th text-right">Debit</th><th className="th text-right">Credit</th></tr></thead>
              <tbody>
                {e.lines.map((l: any) => (
                  <tr key={l.line_id}>
                    <td className="td text-ink-3">{l.line_no}</td><td className="td">{l.account_code} · {l.account_name}</td><td className="td">{l.description}</td><td className="td text-ink-2">{l.contact_name ?? ''}</td>
                    <td className="td num text-right">{Number(l.debit) ? num(l.debit) : ''}{l.currency !== 'MYR' && Number(l.debit) > 0 && <div className="text-[11px] text-ink-3">{l.currency} @ {Number(l.fx_rate)} = {num(l.base_debit)}</div>}</td>
                    <td className="td num text-right">{Number(l.credit) ? num(l.credit) : ''}{l.currency !== 'MYR' && Number(l.credit) > 0 && <div className="text-[11px] text-ink-3">{l.currency} @ {Number(l.fx_rate)} = {num(l.base_credit)}</div>}</td>
                  </tr>))}
                <tr className="font-semibold"><td className="td" colSpan={4}>Total (base currency)</td><td className="td num text-right">{num(td)}</td><td className="td num text-right">{num(tc)}</td></tr>
              </tbody>
            </table>
          </div>
          {e.status !== 'draft' && <div className="flex items-center gap-1.5 border-t border-line px-4 py-2 text-xs text-green"><ShieldCheck size={13} /> Balanced and immutable — enforced by database triggers; corrections only by reversal.</div>}
        </Card>
        <div className="space-y-4">
          <Card title="Provenance">
            <dl className="space-y-1.5 text-sm">
              <div><dt className="inline text-ink-3">Created by </dt><dd className="inline">{e.created_by_name ?? 'System'} · {dateTime(e.created_at)}</dd></div>
              {e.posted_at && <div><dt className="inline text-ink-3">Posted by </dt><dd className="inline">{e.posted_by_name} · {dateTime(e.posted_at)}</dd></div>}
              {e.source && <div><dt className="inline text-ink-3">Source </dt><dd className="inline">{SOURCE_HREF[e.source.kind] ? <Link className="text-navy hover:underline" href={SOURCE_HREF[e.source.kind](e.source.id)}>{e.source.label}</Link> : e.source.label}</dd></div>}
              {e.reversal_of && <div><dt className="inline text-ink-3">Reverses </dt><dd className="inline"><Link className="text-navy hover:underline" href={`/ledger/journals/${e.reversal_of}`}>{e.reversal_of_no}</Link></dd></div>}
              {e.reversed_by && <div><dt className="inline text-ink-3">Reversed by </dt><dd className="inline"><Link className="text-navy hover:underline" href={`/ledger/journals/${e.reversed_by}`}>{e.reversed_by_no}</Link></dd></div>}
            </dl>
          </Card>
          {e.matches.length > 0 && (
            <Card title="Bank reconciliation">
              {e.matches.map((m: any) => <div key={m.match_id} className="text-sm"><StatusBadge status={m.status} /> {date(m.txn_date)} {m.description} <span className="num">{num(m.amount)}</span><div className="text-[11px] text-ink-3">{m.method} · score {Number(m.score).toFixed(2)}</div></div>)}
            </Card>
          )}
          <Card title="Audit records">
            {e.audit.length ? e.audit.map((a: any) => <div key={a.seq} className="text-xs"><span className="font-medium">{a.action}</span> · {a.full_name ?? 'System'} · {dateTime(a.created_at)} <span className="text-ink-3">#{a.seq}</span></div>) : <div className="text-xs text-ink-3">Recorded on the source document.</div>}
          </Card>
        </div>
      </div>
      <ReverseModal open={rev} onClose={() => setRev(false)} id={Number(id)} onDone={refresh} canOverride={can('gl.period.override')} />
    </Guard>
  );
}

function ReverseModal({ open, onClose, id, onDone, canOverride }: { open: boolean; onClose: () => void; id: number; onDone: () => void; canOverride: boolean }) {
  const toast = useToast();
  const [f, setF] = useState({ date: '', memo: '', periodOverride: false });
  const m = useMutation({ mutationFn: () => post(`/v1/journal-entries/${id}/reverse`, { date: f.date || undefined, memo: f.memo || undefined, periodOverride: f.periodOverride }),
    onSuccess: (r: any) => { toast.ok(`Reversed by ${r.reversalEntryNo}`); onClose(); onDone(); } });
  return (
    <Modal open={open} onClose={onClose} title="Reverse journal entry" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-danger" disabled={m.isPending} onClick={() => m.mutate()}>Post reversal</button></>}>
      <div className="space-y-3">
        <p className="text-sm text-ink-2">A new entry with debits and credits swapped is posted; the original stays in the ledger flagged as reversed.</p>
        <Field label="Reversal date (default: original date)"><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Memo"><input className="input" value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} /></Field>
        {canOverride && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.periodOverride} onChange={(e) => setF({ ...f, periodOverride: e.target.checked })} /> Period override</label>}
        <ErrorBox error={m.error} />
      </div>
    </Modal>
  );
}
