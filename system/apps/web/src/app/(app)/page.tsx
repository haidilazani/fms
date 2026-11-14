'use client';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { HBarList, RevenueExpenseChart } from '@/components/charts';
import { Card, Empty, ErrorBox, PageHeader, RiskBadge, Spinner, Stat } from '@/components/ui';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { money } from '@/lib/format';

export default function Dashboard() {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['dashboard'], queryFn: () => get('/v1/dashboard') });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data;
  const cash = d.cash?.reduce((s: number, c: any) => s + c.balance, 0);
  const m = d.monthly ?? [];
  const thisMonth = m.at(-1), lastMonth = m.at(-2);
  const tasks = (d.tasks ?? []) as { key: string; label: string; href: string; count: number }[];

  return (
    <>
      <PageHeader title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${me?.fullName.split(' ')[0]}`}
        subtitle={`${me?.org.name} · ${d.roles.join(', ')}`} />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {d.cash && <Stat label="Cash at bank" value={money(cash, 'MYR', { dp: 0 })} hint={`${d.cash.reduce((s: number, c: any) => s + c.unreconciled, 0)} bank lines to reconcile`} />}
        {d.receivables && <Stat label="Receivables outstanding" value={money(d.receivables.outstanding, 'MYR', { dp: 0 })} hint={`${money(d.receivables.overdue, 'MYR', { dp: 0 })} overdue (${d.receivables.overdue_count} invoices)`} tone={d.receivables.overdue > 0 ? 'warn' : undefined} />}
        {d.payables && <Stat label="Payables outstanding" value={money(d.payables.outstanding, 'MYR', { dp: 0 })} hint={`${money(d.payables.due_7d, 'MYR', { dp: 0 })} due within 7 days`} />}
        {thisMonth && <Stat label="Profit this month" value={money(thisMonth.revenue - thisMonth.expenses, 'MYR', { dp: 0 })}
          hint={lastMonth ? `Last month ${money(lastMonth.revenue - lastMonth.expenses, 'MYR', { dp: 0 })}` : undefined} tone={thisMonth.revenue - thisMonth.expenses < 0 ? 'bad' : 'good'} />}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card title="Your tasks" className="xl:col-span-1">
          {tasks.length === 0 ? <Empty>No tasks for your role.</Empty> : (
            <ul className="-my-1 divide-y divide-line-2">
              {tasks.map((t) => (
                <li key={t.key}>
                  <Link href={t.href} className="flex items-center justify-between gap-2 py-2.5 text-sm hover:text-navy">
                    <span className="flex items-center gap-2">{t.count === 0 ? <CheckCircle2 size={15} className="text-green" /> : <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-soft px-1.5 text-[11px] font-semibold text-amber">{t.count}</span>}{t.label}</span>
                    <ArrowRight size={14} className="text-ink-3" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {d.monthly && (
          <Card title="Revenue and expenses — last 12 months" className="xl:col-span-2">
            <RevenueExpenseChart data={m} />
          </Card>
        )}
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-3">
        {d.alerts && (
          <Card title={<span className="flex items-center gap-1.5"><AlertTriangle size={15} className="text-red" /> Anomaly alerts awaiting review</span>} className="xl:col-span-2" pad={false}
            actions={<Link href="/ai" className="text-xs text-navy hover:underline">Open AI centre</Link>}>
            {d.alerts.length === 0 ? <Empty>No open alerts.</Empty> : (
              <table className="w-full">
                <thead><tr><th className="th">Bill</th><th className="th">Supplier</th><th className="th">Main reason</th><th className="th text-right">Amount</th><th className="th">Risk</th></tr></thead>
                <tbody>{d.alerts.map((a: any) => (
                  <tr key={a.pred_id} className="hover:bg-canvas/60">
                    <td className="td whitespace-nowrap"><Link className="font-medium text-navy hover:underline" href={`/payables/${a.invoice_id}`}>{a.number}</Link></td>
                    <td className="td">{a.supplier}</td><td className="td text-ink-2">{a.reason}</td>
                    <td className="td num text-right">{money(a.total)}</td><td className="td"><RiskBadge risk={a.risk} /></td>
                  </tr>))}
                </tbody>
              </table>
            )}
          </Card>
        )}
        {d.expenseMix && (
          <Card title="Expense mix — last 3 months">
            <HBarList data={d.expenseMix} />
          </Card>
        )}
        {d.audit && (
          <Card title={<span className="flex items-center gap-1.5"><ShieldCheck size={15} className="text-teal" /> Audit trail</span>}>
            <div className="text-sm text-ink-2">{d.audit.records.toLocaleString()} hash-chained records; head #{d.audit.head_seq}.</div>
            <Link href="/audit" className="btn-ghost btn-sm mt-3">Verify chain</Link>
          </Card>
        )}
      </div>
    </>
  );
}
