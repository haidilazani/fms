'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BudgetChart } from '@/components/charts';
import { Guard } from '@/components/shell';
import { Card, cx, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { money, num, pct } from '@/lib/format';

const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export default function BudgetsPage() {
  const { can } = useAuth();
  const list = useQuery({ queryKey: ['budgets'], queryFn: () => get<any[]>('/v1/budgets') });
  const [id, setId] = useState<number | null>(null);
  const [create, setCreate] = useState(false);
  const [tab, setTab] = useState<'vs' | 'edit'>('vs');
  useEffect(() => { if (!id && list.data?.length) setId(list.data[0].budget_id); }, [list.data, id]);
  const b = list.data?.find((x) => x.budget_id === id);
  return (
    <Guard perms={['budget.read']}>
      <PageHeader title="Budgets" subtitle="Budget vs actual by account and month (FR-15)"
        actions={<>
          {list.data?.length ? <select className="input w-64" value={id ?? ''} onChange={(e) => setId(Number(e.target.value))}>{list.data.map((x) => <option key={x.budget_id} value={x.budget_id}>{x.name} ({x.status})</option>)}</select> : null}
          {can('budget.manage') && <button className="btn-primary" onClick={() => setCreate(true)}><Plus size={15} /> New budget</button>}
        </>} />
      {list.isLoading ? <Spinner /> : !b ? <Empty>No budgets yet.</Empty> : (
        <>
          <Tabs value={tab} onChange={setTab} tabs={[{ key: 'vs', label: 'Budget vs actual' }, { key: 'edit', label: b.status === 'draft' ? 'Edit lines' : 'Lines', hidden: !can('budget.manage') && b.status !== 'draft' }]} />
          {tab === 'vs' ? <VsActual id={b.budget_id} /> : <EditLines budget={b} />}
        </>
      )}
      {create && <NewBudget onClose={() => setCreate(false)} onCreated={setId} />}
    </Guard>
  );
}

function VsActual({ id }: { id: number }) {
  const q = useQuery({ queryKey: ['bva', id], queryFn: () => get(`/v1/budgets/${id}/vs-actual`) });
  const [measure, setMeasure] = useState<'expense' | 'revenue'>('expense');
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  const chart = r.monthly.map((m: any) => ({ period: m.period, budget: measure === 'expense' ? m.expenseBudget : m.revenueBudget, actual: measure === 'expense' ? m.expenseActual : m.revenueActual }));
  return (
    <div className="space-y-4">
      <Card title={`Monthly ${measure} — fiscal year ${r.budget.fiscal_year}`} actions={<select className="input h-8 w-36 text-xs" value={measure} onChange={(e) => setMeasure(e.target.value as any)}><option value="expense">Expenses</option><option value="revenue">Revenue</option></select>}>
        <BudgetChart data={chart} label={measure === 'expense' ? 'Expenses' : 'Revenue'} />
      </Card>
      <Card title={`By account — year to date through ${M[r.through - 1]}`} pad={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead><tr><th className="th">Account</th><th className="th text-right">Budget YTD</th><th className="th text-right">Actual YTD</th><th className="th text-right">Variance</th><th className="th text-right">%</th><th className="th text-right">Full-year budget</th></tr></thead>
            <tbody>{r.accounts.map((a: any) => {
              const bad = a.type === 'X' ? a.variance > 0 : a.variance < 0;
              return (
                <tr key={a.accountId}>
                  <td className="td">{a.code} · {a.name}</td><td className="td num text-right">{num(a.budgetYtd, 0)}</td><td className="td num text-right">{num(a.actualYtd, 0)}</td>
                  <td className={cx('td num text-right', Math.abs(a.variance) > 1 && (bad ? 'text-red' : 'text-green'))}>{num(a.variance, 0)}</td>
                  <td className={cx('td num text-right text-xs', a.variancePct !== null && Math.abs(a.variancePct) > 0.1 && (bad ? 'text-red' : 'text-green'))}>{a.variancePct === null ? '—' : pct(a.variancePct, 1)}</td>
                  <td className="td num text-right text-ink-3">{num(a.budgetYear, 0)}</td>
                </tr>);
            })}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function EditLines({ budget }: { budget: any }) {
  const qc = useQueryClient(); const toast = useToast(); const { can } = useAuth();
  const q = useQuery({ queryKey: ['budget', budget.budget_id], queryFn: () => get(`/v1/budgets/${budget.budget_id}`) });
  const [edits, setEdits] = useState<Record<string, string>>({});
  const editable = budget.status === 'draft' && can('budget.manage');
  const save = useMutation({ mutationFn: () => put(`/v1/budgets/${budget.budget_id}/lines`, { lines: Object.entries(edits).map(([k, v]) => { const [a, p] = k.split(':'); return { accountId: Number(a), period: Number(p), amount: v || '0' }; }) }),
    onSuccess: () => { setEdits({}); qc.invalidateQueries({ queryKey: ['budget'] }); qc.invalidateQueries({ queryKey: ['bva'] }); toast.ok('Budget saved'); }, onError: toast.err });
  const publish = useMutation({ mutationFn: () => post(`/v1/budgets/${budget.budget_id}/publish`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['budgets'] }); toast.ok('Published — the budget is now locked'); }, onError: toast.err });
  if (q.isLoading) return <Spinner />;
  const rows = new Map<number, any>();
  for (const l of q.data.lines) { const r = rows.get(l.account_id) ?? { code: l.code, name: l.name, p: {} }; r.p[l.period] = l.amount; rows.set(l.account_id, r); }
  return (
    <Card title={<span className="flex items-center gap-2">{budget.name} <StatusBadge status={budget.status} /></span>} pad={false}
      actions={editable && <><button className="btn-ghost btn-sm" disabled={!Object.keys(edits).length || save.isPending} onClick={() => save.mutate()}>Save changes</button><button className="btn-primary btn-sm" onClick={() => confirm('Publish and lock this budget?') && publish.mutate()}>Publish</button></>}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1100px]">
          <thead><tr><th className="th">Account</th>{M.map((m) => <th key={m} className="th text-right">{m}</th>)}<th className="th text-right">Total</th></tr></thead>
          <tbody>{[...rows.entries()].map(([aid, r]) => {
            const total = M.reduce((s, _, i) => s + Number(edits[`${aid}:${i + 1}`] ?? r.p[i + 1] ?? 0), 0);
            return (
              <tr key={aid}>
                <td className="td whitespace-nowrap">{r.code} · {r.name}</td>
                {M.map((_, i) => {
                  const k = `${aid}:${i + 1}`;
                  return <td key={k} className="td p-1">{editable ? <input className="input h-7 w-24 px-1.5 text-right text-xs num" value={edits[k] ?? Number(r.p[i + 1] ?? 0)} onChange={(e) => setEdits({ ...edits, [k]: e.target.value })} /> : <div className="num text-right text-xs">{num(r.p[i + 1] ?? 0, 0)}</div>}</td>;
                })}
                <td className="td num text-right font-medium">{money(total, 'MYR', { dp: 0 })}</td>
              </tr>);
          })}</tbody>
        </table>
      </div>
    </Card>
  );
}

function NewBudget({ onClose, onCreated }: { onClose: () => void; onCreated: (id: number) => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const y = new Date().getFullYear();
  const [f, setF] = useState({ name: `Operating budget FY${y + 1}`, fiscalYear: y + 1, basedOnYear: y, upliftPct: 8 });
  const m = useMutation({ mutationFn: () => post('/v1/budgets', f), onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['budgets'] }); toast.ok(`Budget created with ${r.lines} lines`); onCreated(r.budgetId); onClose(); } });
  return (
    <Modal open onClose={onClose} title="New budget" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>Create draft</button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name" className="col-span-2"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Fiscal year"><input type="number" className="input" value={f.fiscalYear} onChange={(e) => setF({ ...f, fiscalYear: Number(e.target.value) })} /></Field>
        <Field label="Start from actuals of"><input type="number" className="input" value={f.basedOnYear} onChange={(e) => setF({ ...f, basedOnYear: Number(e.target.value) })} /></Field>
        <Field label="Uplift %" hint="applied to every line"><input type="number" className="input" value={f.upliftPct} onChange={(e) => setF({ ...f, upliftPct: Number(e.target.value) })} /></Field>
      </div>
      <div className="mt-3"><ErrorBox error={m.error} /></div>
    </Modal>
  );
}
