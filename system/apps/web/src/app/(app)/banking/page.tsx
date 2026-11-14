'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, Link2, Sparkles, Upload, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Reasons, SuggestionChips } from '@/components/ai-bits';
import { AccountSelect, useBankAccounts } from '@/components/pickers';
import { Guard } from '@/components/shell';
import { Badge, Card, cx, Empty, ErrorBox, Field, Modal, Note, PageHeader, Pager, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { get, post, qs, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, money, num } from '@/lib/format';

type Tab = 'reconcile' | 'statement';

export default function BankingPage() {
  const { can } = useAuth();
  const banks = useBankAccounts();
  const [bankId, setBankId] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>(can('recon.manage') ? 'reconcile' : 'statement');
  useEffect(() => { if (!bankId && banks.data?.length) setBankId(banks.data[0].bank_account_id); }, [banks.data, bankId]);
  const bank = banks.data?.find((b: any) => b.bank_account_id === bankId);
  return (
    <Guard perms={['bank.read', 'recon.manage']}>
      <PageHeader title="Banking & reconciliation" subtitle="Statement import, AI-scored matching (0.5·amount + 0.2·date + 0.3·description) with human confirmation" />
      {banks.isLoading ? <Spinner /> : (
        <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {banks.data!.map((b: any) => (
            <button key={b.bank_account_id} onClick={() => setBankId(b.bank_account_id)} className={cx('card p-4 text-left transition-colors', bankId === b.bank_account_id ? 'border-navy ring-2 ring-navy/10' : 'hover:bg-canvas/50')}>
              <div className="text-xs text-ink-3">{b.bank_name} ••{b.account_no_last4} · GL {b.gl_code}</div>
              <div className="font-medium">{b.account_name}</div>
              <div className="num mt-2 text-xl font-semibold">{money(b.ledger_balance)}</div>
              <div className="mt-1 flex gap-2 text-[11px]">
                {b.unreconciled > 0 ? <Badge tone="amber">{b.unreconciled} to reconcile</Badge> : <Badge tone="green">Fully reconciled</Badge>}
                {b.proposals > 0 && <Badge tone="blue">{b.proposals} proposals</Badge>}
              </div>
            </button>
          ))}
        </div>
      )}
      {bank && (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'reconcile', label: 'Reconcile', hidden: !can('recon.manage', 'bank.read') }, { key: 'statement', label: 'Statement lines' }]} />
          {tab === 'reconcile' ? <Reconcile bank={bank} /> : <Statement bank={bank} />}
        </>
      )}
    </Guard>
  );
}

function Reconcile({ bank }: { bank: any }) {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const id = bank.bank_account_id;
  const summary = useQuery({ queryKey: ['recon-summary', id], queryFn: () => get(`/v1/reconciliation/summary?bankAccountId=${id}`) });
  const props = useQuery({ queryKey: ['proposals', id], queryFn: () => get<any[]>(`/v1/reconciliation/proposals?bankAccountId=${id}`) });
  const open = useQuery({ queryKey: ['bank-open', id], queryFn: () => get(`/v1/bank-accounts/${id}/transactions${qs({ status: 'unmatched', pageSize: 200 })}`) });
  const [book, setBook] = useState<any>(null);
  const [manual, setManual] = useState<any>(null);
  const [importOpen, setImportOpen] = useState(false);
  const refresh = () => ['proposals', 'bank-open', 'recon-summary', 'bank-accounts', 'bank-txns'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const propose = useMutation({ mutationFn: () => post('/v1/reconciliation/propose', { bankAccountId: id }),
    onSuccess: (r: any) => { toast.ok(`${r.proposals} match proposal(s) by ${r.method === 'ml' ? 'the ML matcher' : 'tolerance rules (ML unavailable)'}; ${r.unmatched} line(s) left, ${r.categorised} with account suggestions`); refresh(); }, onError: toast.err });
  const confirm = useMutation({ mutationFn: (mid: number) => post(`/v1/reconciliation/matches/${mid}/confirm`), onSuccess: (r: any) => { toast.ok(r.adjustmentEntryId ? 'Matched; bank fee difference posted' : 'Matched'); refresh(); }, onError: toast.err });
  const reject = useMutation({ mutationFn: (mid: number) => post(`/v1/reconciliation/matches/${mid}/reject`), onSuccess: () => { toast.ok('Proposal rejected'); refresh(); }, onError: toast.err });
  const batch = useMutation({ mutationFn: () => post('/v1/reconciliation/confirm-batch', { bankAccountId: id, minScore: 0.9 }), onSuccess: (r: any) => { toast.ok(`${r.confirmed} matches confirmed`); refresh(); }, onError: toast.err });
  const s = summary.data;
  const manage = can('recon.manage');
  return (
    <div className="space-y-4">
      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="card p-3"><div className="text-xs text-ink-3">Ledger balance</div><div className="num font-semibold">{money(s.bankAccount.ledgerBalance)}</div></div>
          <div className="card p-3"><div className="text-xs text-ink-3">Bank lines reconciled</div><div className="num font-semibold">{s.reconciled.toLocaleString()}</div></div>
          <div className="card p-3"><div className="text-xs text-ink-3">Open bank lines</div><div className="num font-semibold">{s.open} <span className="text-xs font-normal text-ink-3">net {money(s.unreconciled_bank)}</span></div></div>
          <div className="card p-3"><div className="text-xs text-ink-3">Ledger items not on statement</div><div className="num font-semibold">{s.unmatchedLedger.n} <span className="text-xs font-normal text-ink-3">{money(s.unmatchedLedger.total)}</span></div></div>
        </div>
      )}
      {manage && (
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={propose.isPending} onClick={() => propose.mutate()}><Sparkles size={15} /> {propose.isPending ? 'Matching…' : 'Run AI matching'}</button>
          {can('bank.import') && <button className="btn-ghost" onClick={() => setImportOpen(true)}><Upload size={15} /> Import statement</button>}
          {(props.data?.length ?? 0) > 0 && <button className="btn-ghost" disabled={batch.isPending} onClick={() => batch.mutate()}><CheckCheck size={15} /> Confirm all ≥ 0.90</button>}
        </div>
      )}
      <Card title={`Match proposals (${props.data?.length ?? 0})`} pad={false}>
        {props.isLoading ? <Spinner /> : !props.data?.length ? <Empty>No open proposals. {manage && 'Run AI matching to propose matches for unreconciled bank lines.'}</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px]">
              <thead><tr><th className="th">Bank line</th><th className="th text-right">Bank</th><th className="th">Ledger entry</th><th className="th text-right">Ledger</th><th className="th">Score</th><th className="th" /></tr></thead>
              <tbody>{props.data.map((p) => {
                const c = p.components ?? {};
                return (
                  <tr key={p.match_id}>
                    <td className="td"><div className="text-xs text-ink-3">{date(p.txn_date)}</div>{p.description}</td>
                    <td className="td num text-right">{num(p.amount)}</td>
                    <td className="td"><div className="text-xs text-ink-3">{date(p.entry_date)} · <Link className="text-navy hover:underline" href={`/ledger/journals/${p.entry_id}`}>{p.entry_no}</Link></div>{p.memo}</td>
                    <td className="td num text-right">{num(p.ledger_amount)}{Number(c.amount_difference) > 0 && <div className="text-[11px] text-amber">fee {num(c.amount_difference)}</div>}</td>
                    <td className="td"><div className="flex items-center gap-2"><div className="h-1.5 w-16 rounded-full bg-line-2"><div className="h-1.5 rounded-full bg-teal" style={{ width: `${Number(p.score) * 100}%` }} /></div><span className="num text-xs">{Number(p.score).toFixed(2)}</span></div>
                      {c.amount !== undefined && <div className="mt-0.5 text-[10px] text-ink-3">amt {c.amount} · date {c.date} · text {c.description}{c.lag_days !== undefined && ` · lag ${c.lag_days}d`}</div>}
                      <div className="text-[10px] text-ink-3">{p.method === 'ml' ? 'ML matcher' : 'rule'}</div></td>
                    <td className="td text-right">{manage && <div className="flex justify-end gap-1">
                      <button className="btn-teal btn-sm" disabled={confirm.isPending} onClick={() => confirm.mutate(p.match_id)}>Confirm</button>
                      <button className="btn-ghost btn-sm" aria-label="Reject" onClick={() => reject.mutate(p.match_id)}><X size={13} /></button></div>}</td>
                  </tr>);
              })}</tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title={`Unmatched bank lines (${open.data?.total ?? 0})`} pad={false}>
        {open.isLoading ? <Spinner /> : !open.data?.rows.length ? <Empty>Nothing left to reconcile.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead><tr><th className="th">Date</th><th className="th">Description</th><th className="th text-right">Amount</th><th className="th">AI account suggestion</th><th className="th" /></tr></thead>
              <tbody>{open.data.rows.map((t: any) => (
                <tr key={t.bank_txn_id}>
                  <td className="td whitespace-nowrap">{date(t.txn_date)}</td><td className="td">{t.description}</td>
                  <td className={cx('td num text-right', Number(t.amount) < 0 ? 'text-ink' : 'text-green')}>{num(t.amount)}</td>
                  <td className="td">{t.suggestion ? <><SuggestionChips compact top={t.suggestion.top_k} onPick={manage ? (a) => setBook({ ...t, accountId: a }) : undefined} /><Reasons reasons={t.suggestion.explanation?.reasons?.slice(0, 1)} /></> : <span className="text-xs text-ink-3">—</span>}</td>
                  <td className="td text-right">{manage && <div className="flex justify-end gap-1">
                    <button className="btn-ghost btn-sm" onClick={() => setManual(t)}><Link2 size={12} /> Match</button>
                    <button className="btn-ghost btn-sm" onClick={() => setBook({ ...t, accountId: t.suggestion?.top_k?.[0]?.accountId ?? null })}>Book</button></div>}</td>
                </tr>))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {book && <BookModal txn={book} onClose={() => setBook(null)} onDone={refresh} />}
      {manual && <ManualModal txn={manual} onClose={() => setManual(null)} onDone={refresh} />}
      {importOpen && <ImportModal bank={bank} onClose={() => setImportOpen(false)} onDone={refresh} />}
    </div>
  );
}

function BookModal({ txn, onClose, onDone }: { txn: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [accountId, setAccountId] = useState<number | null>(txn.accountId);
  const [desc, setDesc] = useState(txn.description);
  const m = useMutation({ mutationFn: () => post(`/v1/bank-transactions/${txn.bank_txn_id}/book`, { accountId, description: desc }), onSuccess: () => { toast.ok('Booked and reconciled'); onClose(); onDone(); } });
  return (
    <Modal open onClose={onClose} title="Book bank line to an account" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!accountId || m.isPending} onClick={() => m.mutate()}>Book & reconcile</button></>}>
      <div className="space-y-3">
        <div className="text-sm"><b className="num">{money(txn.amount)}</b> on {date(txn.txn_date)} — {txn.description}</div>
        {txn.suggestion && <SuggestionChips top={txn.suggestion.top_k} selected={accountId} onPick={setAccountId} />}
        <Field label="Account"><AccountSelect value={accountId} onChange={setAccountId} /></Field>
        <Field label="Description"><input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <Note>Your choice is recorded as feedback on the AI suggestion (accepted or corrected) and becomes a training label.</Note>
        <ErrorBox error={m.error} />
      </div>
    </Modal>
  );
}

function ManualModal({ txn, onClose, onDone }: { txn: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const c = useQuery({ queryKey: ['candidates', txn.bank_txn_id], queryFn: () => get<any[]>(`/v1/bank-transactions/${txn.bank_txn_id}/candidates`) });
  const m = useMutation({ mutationFn: (entryId: number) => post('/v1/reconciliation/manual', { bankTxnId: txn.bank_txn_id, entryId }), onSuccess: () => { toast.ok('Matched'); onClose(); onDone(); } });
  return (
    <Modal open onClose={onClose} wide title="Match manually">
      <div className="mb-3 text-sm"><b className="num">{money(txn.amount)}</b> · {date(txn.txn_date)} · {txn.description}</div>
      {c.isLoading ? <Spinner /> : !c.data?.length ? <Empty>No unmatched ledger entries with a similar amount.</Empty> : (
        <table className="w-full"><thead><tr><th className="th">Date</th><th className="th">Entry</th><th className="th text-right">Amount</th><th className="th" /></tr></thead>
          <tbody>{c.data.map((e) => <tr key={e.id}><td className="td">{date(e.date)}</td><td className="td">{e.description}</td><td className="td num text-right">{num(e.amount)}</td>
            <td className="td text-right"><button className="btn-teal btn-sm" disabled={m.isPending} onClick={() => m.mutate(e.id)}>Match</button></td></tr>)}</tbody></table>
      )}
      <div className="mt-3"><ErrorBox error={m.error} /></div>
    </Modal>
  );
}

function ImportModal({ bank, onClose, onDone }: { bank: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [file, setFile] = useState<File | null>(null);
  const m = useMutation({ mutationFn: () => upload(`/v1/bank-accounts/${bank.bank_account_id}/statements`, file!),
    onSuccess: (r: any) => { toast.ok(`${r.format.toUpperCase()}: ${r.imported} imported, ${r.skipped} duplicates skipped${r.matching?.proposals !== undefined ? `; ${r.matching.proposals} matches proposed` : ''}`); onClose(); onDone(); } });
  return (
    <Modal open onClose={onClose} title={`Import statement — ${bank.bank_name}`} footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!file || m.isPending} onClick={() => m.mutate()}>Import</button></>}>
      <div className="space-y-3">
        <input type="file" accept=".csv,.ofx,.xml,.txt" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
        <Note>Formats: CSV (Date, Description, Amount or Debit/Credit), OFX, ISO 20022 camt.053. Re-importing the same lines is safe — duplicates are detected by fingerprint. Sample files are in <code>system/samples/</code>.</Note>
        <ErrorBox error={m.error} />
      </div>
    </Modal>
  );
}

function Statement({ bank }: { bank: any }) {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['bank-txns', bank.bank_account_id, status, search, page], queryFn: () => get(`/v1/bank-accounts/${bank.bank_account_id}/transactions${qs({ status, search, page, pageSize: 100 })}`) });
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <select className="input max-w-40" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{['unmatched', 'proposed', 'reconciled', 'excluded'].map((s) => <option key={s} value={s}>{s}</option>)}</select>
        <input className="input max-w-xs" placeholder="Search description…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      </div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : (
          <>
            <table className="w-full min-w-[760px]">
              <thead><tr><th className="th">Date</th><th className="th">Description</th><th className="th">Reference</th><th className="th text-right">Amount</th><th className="th">Status</th><th className="th">Matched to</th></tr></thead>
              <tbody>{q.data.rows.map((t: any) => (
                <tr key={t.bank_txn_id}>
                  <td className="td whitespace-nowrap">{date(t.txn_date)}</td><td className="td">{t.description}</td><td className="td text-ink-3">{t.reference}</td>
                  <td className={cx('td num text-right', Number(t.amount) > 0 && 'text-green')}>{num(t.amount)}</td>
                  <td className="td"><StatusBadge status={t.status} /></td>
                  <td className="td">{t.entry_id && <Link className="text-navy hover:underline" href={`/ledger/journals/${t.entry_id}`}>{t.entry_no}</Link>}{t.method && <span className="ml-1 text-[11px] text-ink-3">{t.method}</span>}</td>
                </tr>))}
              </tbody>
            </table>
            <Pager page={page} pageSize={100} total={q.data.total} onPage={setPage} />
          </>
        )}
      </div>
    </>
  );
}
