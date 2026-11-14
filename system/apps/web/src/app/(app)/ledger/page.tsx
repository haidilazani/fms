'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Guard } from '@/components/shell';
import { Badge, Card, cx, Empty, ErrorBox, Field, Modal, Note, PageHeader, Pager, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { get, post, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, dateTime, money, num, titleCase, today } from '@/lib/format';

type Tab = 'accounts' | 'journals' | 'periods' | 'fx';
const TYPE = { A: 'Asset', L: 'Liability', E: 'Equity', R: 'Revenue', X: 'Expense' } as Record<string, string>;

export default function LedgerPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('account')) || !can('gl.journal.read') ? 'accounts' : 'journals');
  return (
    <Guard perms={['gl.account.read', 'gl.journal.read']}>
      <PageHeader title="General ledger" subtitle="Double-entry ledger: balanced entries, immutable once posted, period-controlled — enforced by the database"
        actions={can('gl.journal.create') && <Link className="btn-primary" href="/ledger/journals/new"><Plus size={15} /> New journal</Link>} />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'journals', label: 'Journal entries', hidden: !can('gl.journal.read') }, { key: 'accounts', label: 'Chart of accounts' },
        { key: 'periods', label: 'Accounting periods' }, { key: 'fx', label: 'Exchange rates' },
      ]} />
      {tab === 'accounts' && <Accounts />}
      {tab === 'journals' && <Journals />}
      {tab === 'periods' && <Periods />}
      {tab === 'fx' && <Fx />}
    </Guard>
  );
}

function Accounts() {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['accounts'], queryFn: () => get<any[]>('/v1/accounts') });
  const [drill, setDrill] = useState<any>(null);
  const [create, setCreate] = useState(false);
  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get('account'));
    if (id && q.data) setDrill(q.data.find((a) => a.account_id === id) ?? null);
  }, [q.data]);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const depth = (a: any): number => (a.parent_id ? 1 + depth(q.data!.find((x) => x.account_id === a.parent_id) ?? {}) : 0);
  return (
    <>
      <div className="mb-3 flex justify-end">{can('gl.account.manage') && <button className="btn-ghost" onClick={() => setCreate(true)}><Plus size={14} /> Add account</button>}</div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[720px]">
          <thead><tr><th className="th">Code</th><th className="th">Account</th><th className="th">Type</th><th className="th">Subtype</th><th className="th">Cash-flow</th><th className="th text-right">Balance (MYR)</th></tr></thead>
          <tbody>{q.data!.map((a) => (
            <tr key={a.account_id} className={cx(!a.is_postable && 'bg-canvas/50', a.is_postable && 'cursor-pointer hover:bg-canvas/60')} onClick={() => a.is_postable && can('gl.journal.read', 'report.read') && setDrill(a)}>
              <td className="td num">{a.code}</td>
              <td className="td" style={{ paddingLeft: 12 + depth(a) * 18 }}><span className={cx(!a.is_postable && 'font-semibold')}>{a.name}</span>{!a.is_active && <Badge>Inactive</Badge>}</td>
              <td className="td">{TYPE[a.type]}</td><td className="td text-ink-3">{a.subtype ?? ''}</td><td className="td text-ink-3">{a.cash_flow_category}</td>
              <td className="td num text-right">{a.is_postable ? num(a.balance) : ''}</td>
            </tr>))}
          </tbody>
        </table>
      </div>
      {drill && <AccountLedger account={drill} onClose={() => setDrill(null)} />}
      {create && <NewAccount accounts={q.data!} onClose={() => setCreate(false)} />}
    </>
  );
}

function AccountLedger({ account, onClose }: { account: any; onClose: () => void }) {
  const y = today().slice(0, 4);
  const [from, setFrom] = useState(`${y}-01-01`);
  const [to, setTo] = useState(today());
  const q = useQuery({ queryKey: ['acc-ledger', account.account_id, from, to], queryFn: () => get(`/v1/accounts/${account.account_id}/ledger${qs({ from, to })}`) });
  return (
    <Modal open onClose={onClose} wide title={`${account.code} · ${account.name} — ledger drill-down`}>
      <div className="mb-3 flex gap-2"><input type="date" className="input max-w-44" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" className="input max-w-44" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      {q.isLoading ? <Spinner /> : q.data && (
        <table className="w-full">
          <thead><tr><th className="th">Date</th><th className="th">Entry</th><th className="th">Description</th><th className="th text-right">Debit</th><th className="th text-right">Credit</th><th className="th text-right">Balance</th></tr></thead>
          <tbody>
            <tr><td className="td" colSpan={5}>Opening balance</td><td className="td num text-right">{num(q.data.opening)}</td></tr>
            {q.data.lines.map((l: any) => (
              <tr key={l.line_id}>
                <td className="td whitespace-nowrap">{date(l.entry_date)}</td>
                <td className="td"><Link className="text-navy hover:underline" href={`/ledger/journals/${l.entry_id}`}>{l.entry_no}</Link></td>
                <td className="td">{l.description ?? l.memo}</td>
                <td className="td num text-right">{Number(l.base_debit) ? num(l.base_debit) : ''}</td><td className="td num text-right">{Number(l.base_credit) ? num(l.base_credit) : ''}</td>
                <td className="td num text-right">{num(l.running_balance)}</td>
              </tr>))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

function NewAccount({ accounts, onClose }: { accounts: any[]; onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [f, setF] = useState({ code: '', name: '', type: 'X', parentId: '', subtype: '' });
  const m = useMutation({
    mutationFn: () => post('/v1/accounts', { code: f.code, name: f.name, type: f.type, parentId: f.parentId ? Number(f.parentId) : null, subtype: f.subtype || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['accounts'] }); toast.ok('Account created'); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title="New account" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>Create</button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Code"><input className="input" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value, parentId: '' })}>{Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Name" className="col-span-2"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Parent (header)"><select className="input" value={f.parentId} onChange={(e) => setF({ ...f, parentId: e.target.value })}><option value="">—</option>{accounts.filter((a) => !a.is_postable && a.type === f.type).map((a) => <option key={a.account_id} value={a.account_id}>{a.code} {a.name}</option>)}</select></Field>
        <Field label="Subtype (optional)"><input className="input" placeholder="e.g. bank" value={f.subtype} onChange={(e) => setF({ ...f, subtype: e.target.value })} /></Field>
      </div>
      <div className="mt-3"><ErrorBox error={m.error} /></div>
    </Modal>
  );
}

function Journals() {
  const router = useRouter();
  const [f, setF] = useState({ status: '', source: '', search: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['journals', f, page], queryFn: () => get(`/v1/journal-entries${qs({ ...f, page, pageSize: 50 })}`) });
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <select className="input max-w-36" value={f.status} onChange={(e) => { setF({ ...f, status: e.target.value }); setPage(1); }}><option value="">All statuses</option>{['draft', 'posted', 'reversed'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
        <select className="input max-w-40" value={f.source} onChange={(e) => { setF({ ...f, source: e.target.value }); setPage(1); }}><option value="">All sources</option>{['manual', 'ap_bill', 'ar_invoice', 'payment', 'bank', 'expense', 'reimbursement', 'reversal', 'adjustment', 'opening'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
        <input type="date" className="input max-w-40" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        <input type="date" className="input max-w-40" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        <input className="input max-w-xs" placeholder="Search number or memo…" value={f.search} onChange={(e) => { setF({ ...f, search: e.target.value }); setPage(1); }} />
      </div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : (
          <>
            <table className="w-full min-w-[820px]">
              <thead><tr><th className="th">Entry</th><th className="th">Date</th><th className="th">Memo</th><th className="th">Source</th><th className="th">Posted by</th><th className="th text-right">Amount (MYR)</th><th className="th">Status</th></tr></thead>
              <tbody>{q.data.rows.map((e: any) => (
                <tr key={e.entry_id} className="cursor-pointer hover:bg-canvas/60" onClick={() => router.push(`/ledger/journals/${e.entry_id}`)}>
                  <td className="td font-medium text-navy">{e.entry_no ?? `Draft #${e.entry_id}`}</td><td className="td whitespace-nowrap">{date(e.entry_date)}</td>
                  <td className="td max-w-[360px] truncate">{e.memo}</td><td className="td text-ink-2">{titleCase(e.source_type)}</td>
                  <td className="td text-ink-2">{e.posted_by_name ?? e.created_by_name}</td><td className="td num text-right">{num(e.amount)}</td>
                  <td className="td"><StatusBadge status={e.status} /></td>
                </tr>))}
              </tbody>
            </table>
            <Pager page={page} pageSize={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </div>
    </>
  );
}

function Periods() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['periods'], queryFn: () => get<any[]>('/v1/periods') });
  const m = useMutation({
    mutationFn: ({ id, status }: { id: number; status: string }) => post(`/v1/periods/${id}/status`, { status }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['periods'] }); toast.ok('Period updated'); }, onError: toast.err,
  });
  if (q.isLoading) return <Spinner />;
  return (
    <>
      <div className="mb-3"><Note><b>Open</b> → anyone with posting rights. <b>Soft-closed</b> → only users with the <i>period override</i> permission. <b>Hard-closed</b> → nobody, ever (the database trigger refuses it).</Note></div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead><tr><th className="th">Period</th><th className="th">Dates</th><th className="th text-right">Entries</th><th className="th">Status</th><th className="th">Closed by</th><th className="th" /></tr></thead>
          <tbody>{q.data!.map((p) => (
            <tr key={p.period_id}>
              <td className="td font-medium">{p.name}</td><td className="td text-ink-2">{date(p.start_date)} – {date(p.end_date)}</td><td className="td num text-right">{p.entries}</td>
              <td className="td"><StatusBadge status={p.status} />{p.status === 'hard_closed' && <Lock size={12} className="ml-1 inline text-ink-3" />}</td>
              <td className="td text-ink-2">{p.closed_by_name ? `${p.closed_by_name}, ${dateTime(p.closed_at)}` : ''}</td>
              <td className="td text-right">{can('gl.period.manage') && (
                <div className="flex justify-end gap-1">
                  {p.status === 'open' && <button className="btn-ghost btn-sm" onClick={() => m.mutate({ id: p.period_id, status: 'soft_closed' })}>Soft-close</button>}
                  {p.status === 'soft_closed' && <button className="btn-ghost btn-sm" onClick={() => m.mutate({ id: p.period_id, status: 'open' })}>Reopen</button>}
                  {p.status === 'soft_closed' && <button className="btn-danger btn-sm" onClick={() => confirm(`Hard-close ${p.name}? This cannot be undone.`) && m.mutate({ id: p.period_id, status: 'hard_closed' })}>Hard-close</button>}
                </div>)}
              </td>
            </tr>))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Fx() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['fx'], queryFn: () => get<any[]>('/v1/fx-rates') });
  const [f, setF] = useState({ currency: 'USD', date: today(), rate: '' });
  const m = useMutation({ mutationFn: () => post('/v1/fx-rates', f), onSuccess: () => { qc.invalidateQueries({ queryKey: ['fx'] }); toast.ok('Rate saved'); setF({ ...f, rate: '' }); }, onError: toast.err });
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : (
          <table className="w-full"><thead><tr><th className="th">Date</th><th className="th">Currency</th><th className="th text-right">MYR per unit</th><th className="th">Source</th></tr></thead>
            <tbody>{q.data!.slice(0, 120).map((r, i) => <tr key={i}><td className="td">{date(r.rate_date)}</td><td className="td">{r.currency}</td><td className="td num text-right">{Number(r.rate).toFixed(4)}</td><td className="td text-ink-3">{r.source}</td></tr>)}</tbody>
          </table>
        )}
      </div>
      {can('gl.fx.manage') && (
        <Card title="Add rate">
          <div className="space-y-3">
            <Field label="Currency"><select className="input" value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>{['USD', 'SGD', 'EUR', 'GBP', 'CNY'].map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Date"><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
            <Field label="Rate (MYR per 1 unit)"><input className="input num" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></Field>
            <button className="btn-primary w-full" disabled={!f.rate || m.isPending} onClick={() => m.mutate()}>Save</button>
          </div>
        </Card>
      )}
    </div>
  );
}
