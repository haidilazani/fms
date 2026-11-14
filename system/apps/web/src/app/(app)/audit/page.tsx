'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Anchor, Download, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Guard } from '@/components/shell';
import { Badge, Card, cx, ErrorBox, Note, PageHeader, Pager, Spinner, useToast } from '@/components/ui';
import { get, post, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateTime, today } from '@/lib/format';

export default function AuditPage() {
  const { can } = useAuth();
  return (
    <Guard perms={['audit.read']}>
      <PageHeader title="Audit trail" subtitle="Append-only and hash-chained: hash(n) = SHA-256(hash(n−1) ‖ canonical record). UPDATE, DELETE and TRUNCATE are refused by the database." />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_360px]">
        <Log />
        <div className="space-y-4">
          {can('audit.verify') && <Verify />}
          {can('audit.export') && <Export />}
        </div>
      </div>
    </Guard>
  );
}

function Verify() {
  const toast = useToast();
  const v = useMutation({ mutationFn: () => get('/v1/audit/verify') });
  const anchor = useMutation({ mutationFn: () => post('/v1/audit/anchor'), onSuccess: (r: any) => toast.ok(`Head #${r?.seq} anchored outside the database`), onError: toast.err });
  const r = v.data;
  const ok = r && r.ok && !r.anchors.mismatched.length;
  return (
    <Card title="Integrity verification">
      <div className="space-y-3">
        <button className="btn-primary w-full" disabled={v.isPending} onClick={() => v.mutate()}><ShieldCheck size={15} /> {v.isPending ? 'Recomputing chain…' : 'Verify hash chain'}</button>
        {r && (
          <div className={cx('rounded-lg border p-3 text-sm', ok ? 'border-green/25 bg-green-soft' : 'border-red/25 bg-red-soft')}>
            <div className={cx('flex items-center gap-1.5 font-semibold', ok ? 'text-green' : 'text-red')}>{ok ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}{ok ? 'Chain intact' : 'Integrity failure'}</div>
            <div className="mt-1 text-xs text-ink-2">{Number(r.checked).toLocaleString()} records recomputed in {r.durationMs} ms. {r.head_seq && <>Head #{r.head_seq}: <code className="break-all">{r.head_hash?.slice(0, 24)}…</code></>}</div>
            {!r.ok && <div className="mt-1 text-xs text-red">First break at #{r.first_broken_seq}: {r.reason}</div>}
            <div className="mt-1 text-xs text-ink-2">External anchors checked: {r.anchors.checked}{r.anchors.mismatched.length ? <span className="text-red"> — {r.anchors.mismatched.length} mismatch (history rewritten)</span> : ' — all match'}</div>
          </div>
        )}
        <ErrorBox error={v.error} />
        <button className="btn-ghost w-full" disabled={anchor.isPending} onClick={() => anchor.mutate()}><Anchor size={14} /> Anchor head hash now</button>
        <Note>The head hash is also anchored automatically every 6 hours to a file outside the database. A DBA who rewrote and re-hashed history would still be caught by the anchors.</Note>
      </div>
    </Card>
  );
}

function Export() {
  const [f, setF] = useState({ from: `${today().slice(0, 4)}-01-01`, to: today() });
  return (
    <Card title="Evidence pack (FR-23)">
      <div className="mb-3 grid grid-cols-2 gap-2">
        <input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        <input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
      </div>
      <div className="flex flex-col gap-2">
        {[['audit', 'Audit log with hashes'], ['journal', 'Journal lines'], ['ai', 'AI decision log']].map(([t, l]) => (
          <a key={t} className="btn-ghost" href={`/api/v1/audit/export${qs({ type: t, ...f })}`}><Download size={14} /> {l} (CSV)</a>
        ))}
      </div>
    </Card>
  );
}

function Log() {
  const [f, setF] = useState({ search: '', entity: '', action: '' });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['audit', f, page], queryFn: () => get(`/v1/audit${qs({ ...f, page, pageSize: 50 })}`) });
  return (
    <div className="min-w-0">
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search action, id or content…" value={f.search} onChange={(e) => { setF({ ...f, search: e.target.value }); setPage(1); }} />
        <select className="input max-w-44" value={f.action} onChange={(e) => { setF({ ...f, action: e.target.value }); setPage(1); }}>
          <option value="">All modules</option>{(q.data?.actions ?? []).map((a: any) => <option key={a.module} value={`${a.module}.`}>{a.module} ({a.n})</option>)}
        </select>
      </div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : (
          <>
            <table className="w-full min-w-[760px]">
              <thead><tr><th className="th">#</th><th className="th">When</th><th className="th">User</th><th className="th">Action</th><th className="th">Entity</th><th className="th">Hash</th></tr></thead>
              <tbody>{q.data.rows.map((a: any) => (
                <Fragment key={a.log_id}>
                  <tr className="cursor-pointer hover:bg-canvas/60" onClick={() => setOpen(open === a.log_id ? null : a.log_id)}>
                    <td className="td num text-ink-3">{a.seq}</td><td className="td whitespace-nowrap text-xs">{dateTime(a.created_at)}</td><td className="td">{a.user_name ?? 'System'}</td>
                    <td className="td"><Badge tone={a.action.includes('fail') || a.action.includes('reject') ? 'red' : a.action.startsWith('ai.') ? 'teal' : 'neutral'}>{a.action}</Badge></td>
                    <td className="td text-xs text-ink-2">{a.entity} {a.entity_id}</td><td className="td font-mono text-[11px] text-ink-3">{a.hash.slice(0, 12)}…</td>
                  </tr>
                  {open === a.log_id && (
                    <tr><td colSpan={6} className="bg-canvas/40 p-3 text-xs">
                      <div className="grid gap-3 md:grid-cols-2">
                        <div><div className="mb-1 font-semibold text-ink-2">Before</div><pre className="max-h-48 overflow-auto rounded bg-surface p-2">{a.before ? JSON.stringify(a.before, null, 2) : '—'}</pre></div>
                        <div><div className="mb-1 font-semibold text-ink-2">After</div><pre className="max-h-48 overflow-auto rounded bg-surface p-2">{a.after ? JSON.stringify(a.after, null, 2) : '—'}</pre></div>
                      </div>
                      <div className="mt-2 break-all text-ink-3">IP {a.ip ?? '—'} · {a.user_agent ?? ''}<br />prev_hash {a.prev_hash}<br />hash&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; {a.hash}</div>
                    </td></tr>
                  )}
                </Fragment>
              ))}</tbody>
            </table>
            <Pager page={page} pageSize={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </div>
    </div>
  );
}
