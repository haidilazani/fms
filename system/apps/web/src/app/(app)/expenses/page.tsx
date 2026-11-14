'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Paperclip, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Reasons, SuggestionChips } from '@/components/ai-bits';
import { AccountSelect, useBankAccounts } from '@/components/pickers';
import { Guard } from '@/components/shell';
import { Badge, Card, Empty, ErrorBox, Field, Modal, Note, PageHeader, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { del, get, post, put, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, money, today } from '@/lib/format';

export default function ExpensesPage() {
  return <Guard perms={['expense.create', 'expense.read.all', 'expense.approve']}><Suspense><Expenses /></Suspense></Guard>;
}

function Expenses() {
  const { can } = useAuth();
  const sp = useSearchParams();
  const approver = can('expense.approve', 'expense.read.all');
  const [tab, setTab] = useState<'mine' | 'all'>(sp.get('scope') === 'all' && approver ? 'all' : can('expense.create') ? 'mine' : 'all');
  const [status, setStatus] = useState(sp.get('status') ?? '');
  const [form, setForm] = useState<any>(null);
  const [reimb, setReimb] = useState(false);
  const q = useQuery({ queryKey: ['expenses', tab, status], queryFn: () => get<any[]>(`/v1/expenses?scope=${tab}${status ? `&status=${status}` : ''}`) });
  return (
    <>
      <PageHeader title="Expense claims" subtitle="Policy-checked claims; nobody approves their own claim (SOD-D2, also a database CHECK)"
        actions={<>
          {can('expense.reimburse') && <button className="btn-ghost" onClick={() => setReimb(true)}>Reimburse approved</button>}
          {can('expense.create') && <button className="btn-primary" onClick={() => setForm({ merchant: '', description: '', date: today(), amount: '', accountId: null })}><Plus size={15} /> New claim</button>}
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'mine', label: 'My claims', hidden: !can('expense.create') }, { key: 'all', label: 'All staff claims', hidden: !approver }]} />
      <div className="mb-3 flex gap-2"><select className="input max-w-44" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['draft', 'submitted', 'approved', 'rejected', 'reimbursed'].map((s) => <option key={s}>{s}</option>)}</select></div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : !q.data!.length ? <Empty>No claims.</Empty> : (
          <table className="w-full min-w-[900px]">
            <thead><tr><th className="th">Date</th>{tab === 'all' && <th className="th">Claimant</th>}<th className="th">Merchant</th><th className="th">Category</th><th className="th text-right">Amount</th><th className="th">Policy</th><th className="th">Status</th><th className="th" /></tr></thead>
            <tbody>{q.data!.map((x) => <ClaimRow key={x.expense_id} x={x} showClaimant={tab === 'all'} onEdit={() => setForm({ id: x.expense_id, merchant: x.merchant, description: x.description ?? '', date: x.expense_date, amount: String(Number(x.amount)), accountId: x.account_id })} />)}</tbody>
          </table>
        )}
      </div>
      {form && <ClaimModal value={form} onClose={() => setForm(null)} />}
      {reimb && <ReimburseModal onClose={() => setReimb(false)} />}
    </>
  );
}

function ClaimRow({ x, showClaimant, onEdit }: { x: any; showClaimant: boolean; onEdit: () => void }) {
  const { me, can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const mine = x.user_id === me?.userId;
  const refresh = () => qc.invalidateQueries({ queryKey: ['expenses'] });
  const act = useMutation({ mutationFn: ({ path, body }: { path: string; body?: any }) => (path === 'delete' ? del(`/v1/expenses/${x.expense_id}`) : post(`/v1/expenses/${x.expense_id}/${path}`, body ?? {})),
    onSuccess: (r: any, v) => { toast.ok(v.path === 'submit' && r.flags?.length ? `Submitted with ${r.flags.length} policy flag(s)` : 'Done'); refresh(); }, onError: toast.err });
  const onReceipt = async (f: File) => { try { await upload(`/v1/expenses/${x.expense_id}/receipt`, f); toast.ok('Receipt attached'); refresh(); } catch (e) { toast.err(e); } };
  const flags = x.policy_flags ?? [];
  return (
    <tr>
      <td className="td whitespace-nowrap">{date(x.expense_date)}</td>
      {showClaimant && <td className="td">{x.claimant}</td>}
      <td className="td">{x.merchant}<div className="text-[11px] text-ink-3">{x.description}</div></td>
      <td className="td">{x.account_code ? `${x.account_code} · ${x.account_name}` : x.suggestion ? (
        <div><SuggestionChips compact top={x.suggestion.top_k} onPick={mine && x.status === 'draft' ? (a) => post(`/v1/ai/predictions/${x.suggestion.pred_id}/feedback`, a === x.suggestion.top_k[0].accountId ? { action: 'accept' } : { action: 'correct', label: String(a) }).then(refresh).catch(toast.err) : undefined} />
          <Reasons reasons={x.suggestion.explanation?.reasons?.slice(0, 1)} /></div>) : <span className="text-amber">Not set</span>}</td>
      <td className="td num whitespace-nowrap text-right">{money(x.amount, x.currency)}</td>
      <td className="td">{flags.map((f: any) => <div key={f.code}><Badge tone="amber" icon={<AlertTriangle size={10} />}>{f.text}</Badge></div>)}{x.receipts > 0 && <Badge tone="teal" icon={<Paperclip size={10} />}>{x.receipts} receipt</Badge>}</td>
      <td className="td"><StatusBadge status={x.status} />{x.reject_reason && <div className="text-[11px] text-red">{x.reject_reason}</div>}</td>
      <td className="td text-right">
        <div className="flex flex-wrap justify-end gap-1">
          {mine && ['draft', 'rejected'].includes(x.status) && <button className="btn-ghost btn-sm" onClick={onEdit}>Edit</button>}
          {mine && x.status === 'draft' && <label className="btn-ghost btn-sm cursor-pointer"><Paperclip size={12} /> Receipt<input type="file" className="hidden" accept="application/pdf,image/png,image/jpeg" onChange={(e) => e.target.files?.[0] && onReceipt(e.target.files[0])} /></label>}
          {mine && x.status === 'draft' && <button className="btn-primary btn-sm" onClick={() => act.mutate({ path: 'submit' })}>Submit</button>}
          {mine && x.status === 'draft' && <button className="btn-ghost btn-sm" onClick={() => confirm('Delete draft?') && act.mutate({ path: 'delete' })}>Delete</button>}
          {!mine && x.status === 'submitted' && can('expense.approve') && <>
            <button className="btn-teal btn-sm" onClick={() => act.mutate({ path: 'approve' })}>Approve</button>
            <button className="btn-danger btn-sm" onClick={() => { const reason = prompt('Reason for rejection'); if (reason) act.mutate({ path: 'reject', body: { reason } }); }}>Reject</button></>}
          {mine && x.status === 'submitted' && <span className="text-[11px] text-ink-3">Awaiting approver</span>}
        </div>
      </td>
    </tr>
  );
}

function ClaimModal({ value, onClose }: { value: any; onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [f, setF] = useState(value);
  const [sugg, setSugg] = useState<any>(null);
  const suggest = async () => {
    if (f.merchant.length < 2) return;
    try { const r = await post('/v1/ai/suggest', { items: [{ id: 0, text: `${f.merchant} ${f.description}` }] }); if (r.available) setSugg(r.predictions[0]); } catch { /* AI optional */ }
  };
  const m = useMutation({
    mutationFn: () => { const { id, ...b } = f; return id ? put(`/v1/expenses/${id}`, b) : post('/v1/expenses', b); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['expenses'] }); toast.ok('Claim saved as draft — attach a receipt and submit'); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={f.id ? 'Edit claim' : 'New expense claim'} footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={m.isPending || !f.merchant || !f.amount} onClick={() => m.mutate()}>Save draft</button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Merchant" className="col-span-2"><input className="input" value={f.merchant} onBlur={suggest} onChange={(e) => setF({ ...f, merchant: e.target.value })} placeholder="e.g. Grab, Petronas, Secret Recipe" /></Field>
        <Field label="Purpose" className="col-span-2"><input className="input" value={f.description} onBlur={suggest} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Date"><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Amount (MYR)"><input className="input num" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Category" className="col-span-2">
          <AccountSelect value={f.accountId} onChange={(v) => setF({ ...f, accountId: v })} types={['X']} />
          {sugg && <div className="mt-1.5"><SuggestionChips top={sugg.top} selected={f.accountId} onPick={(a) => setF({ ...f, accountId: a })} /><Reasons reasons={sugg.reasons} /></div>}
        </Field>
      </div>
      <div className="mt-3 space-y-2"><Note>Leave the category empty and the AI categoriser will suggest one after saving.</Note><ErrorBox error={m.error} /></div>
    </Modal>
  );
}

function ReimburseModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['expenses', 'all', 'approved'], queryFn: () => get<any[]>('/v1/expenses?scope=all&status=approved') });
  const { data: banks = [] } = useBankAccounts();
  const [sel, setSel] = useState<number[]>([]);
  const [bankId, setBankId] = useState<number | null>(null);
  const [d, setD] = useState(today());
  const m = useMutation({ mutationFn: () => post('/v1/expenses/reimburse', { expenseIds: sel, bankAccountId: bankId ?? banks[0]?.bank_account_id, date: d }),
    onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['expenses'] }); toast.ok(`${r.entries.length} reimbursement(s) posted`); onClose(); } });
  const total = (q.data ?? []).filter((x) => sel.includes(x.expense_id)).reduce((s, x) => s + Number(x.amount), 0);
  return (
    <Modal open onClose={onClose} wide title="Reimburse approved claims" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-teal" disabled={!sel.length || m.isPending} onClick={() => m.mutate()}>Pay {money(total)}</button></>}>
      {q.isLoading ? <Spinner /> : !q.data?.length ? <Empty>No approved claims waiting.</Empty> : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3">
            <Field label="Pay from"><select className="input" value={bankId ?? ''} onChange={(e) => setBankId(Number(e.target.value))}>{banks.map((b: any) => <option key={b.bank_account_id} value={b.bank_account_id}>{b.bank_name} ••{b.account_no_last4}</option>)}</select></Field>
            <Field label="Payment date"><input type="date" className="input" value={d} onChange={(e) => setD(e.target.value)} /></Field>
          </div>
          <table className="w-full"><thead><tr><th className="th w-8"><input type="checkbox" checked={sel.length === q.data.length} onChange={(e) => setSel(e.target.checked ? q.data!.map((x) => x.expense_id) : [])} /></th><th className="th">Claimant</th><th className="th">Merchant</th><th className="th">Date</th><th className="th text-right">Amount</th></tr></thead>
            <tbody>{q.data.map((x) => <tr key={x.expense_id}><td className="td"><input type="checkbox" checked={sel.includes(x.expense_id)} onChange={(e) => setSel(e.target.checked ? [...sel, x.expense_id] : sel.filter((i) => i !== x.expense_id))} /></td>
              <td className="td">{x.claimant}</td><td className="td">{x.merchant}</td><td className="td">{date(x.expense_date)}</td><td className="td num text-right">{money(x.amount)}</td></tr>)}</tbody></table>
        </>
      )}
      <div className="mt-3"><ErrorBox error={m.error} /></div>
    </Modal>
  );
}
