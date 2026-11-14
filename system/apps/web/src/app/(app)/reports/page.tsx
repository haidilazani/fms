'use client';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Download, XCircle } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useState } from 'react';
import { Guard } from '@/components/shell';
import { Card, cx, ErrorBox, PageHeader, Spinner, Tabs } from '@/components/ui';
import { get, qs } from '@/lib/api';
import { date, money, num, today } from '@/lib/format';

type Tab = 'pl' | 'bs' | 'tb' | 'cf' | 'ar' | 'ap';
const yearStart = () => `${today().slice(0, 4)}-01-01`;

function downloadCsv(name: string, rows: (string | number)[][]) {
  const esc = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const blob = new Blob([rows.map((r) => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
}

function Check({ ok, label }: { ok: boolean; label: string }) {
  return <span className={cx('inline-flex items-center gap-1 text-xs', ok ? 'text-green' : 'text-red')}>{ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}{label}</span>;
}

export default function ReportsPage() {
  const [tab, setTab] = useState<Tab>('pl');
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(today());
  const range = ['pl', 'cf'].includes(tab);
  return (
    <Guard perms={['report.read']}>
      <PageHeader title="Financial reports" subtitle="Generated live from posted journal lines (base currency). Click an account to drill down to the entries and source documents." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'pl', label: 'Profit & loss' }, { key: 'bs', label: 'Balance sheet' }, { key: 'tb', label: 'Trial balance' }, { key: 'cf', label: 'Cash flow' }, { key: 'ar', label: 'AR ageing' }, { key: 'ap', label: 'AP ageing' }]} />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        {range && <label><span className="label">From</span><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        <label><span className="label">{range ? 'To' : 'As of'}</span><input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {tab === 'pl' && <ProfitLoss from={from} to={to} />}
      {tab === 'bs' && <BalanceSheet asOf={to} />}
      {tab === 'tb' && <TrialBalance asOf={to} />}
      {tab === 'cf' && <CashFlow from={from} to={to} />}
      {(tab === 'ar' || tab === 'ap') && <Ageing type={tab === 'ar' ? 'AR' : 'AP'} asOf={to} />}
    </Guard>
  );
}

const AccountLink = ({ id, children }: { id: number | null; children: React.ReactNode }) => id ? <Link className="hover:text-navy hover:underline" href={`/ledger?account=${id}`}>{children}</Link> : <>{children}</>;

function ProfitLoss({ from, to }: { from: string; to: string }) {
  const q = useQuery({ queryKey: ['pl', from, to], queryFn: () => get(`/v1/reports/profit-loss${qs({ from, to })}`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  const csv = () => downloadCsv(`profit-loss-${from}-${to}.csv`, [['Section', 'Code', 'Account', 'Current', 'Previous'],
    ...r.sections.flatMap((s: any) => s.lines.map((l: any) => [s.label, l.code, l.name, l.amount.toFixed(2), l.previous.toFixed(2)])), ['', '', 'Net profit', r.netProfit.toFixed(2), r.netProfitPrevious.toFixed(2)]]);
  const Row = ({ label, a, b, strong, indent }: { label: React.ReactNode; a: number; b: number; strong?: boolean; indent?: boolean }) => (
    <tr className={cx(strong && 'font-semibold')}><td className={cx('td', indent && 'pl-8')}>{label}</td><td className="td num text-right">{num(a)}</td><td className="td num text-right text-ink-3">{num(b)}</td>
      <td className="td num text-right text-xs">{b ? <span className={a - b >= 0 ? 'text-green' : 'text-red'}>{(((a - b) / Math.abs(b)) * 100).toFixed(1)}%</span> : ''}</td></tr>);
  return (
    <Card title={`Profit and loss · ${date(r.from)} – ${date(r.to)}`} pad={false} actions={<button className="btn-ghost btn-sm" onClick={csv}><Download size={13} /> CSV</button>}>
      <table className="w-full">
        <thead><tr><th className="th">Account</th><th className="th text-right">Current (MYR)</th><th className="th text-right">Prior period</th><th className="th text-right">Change</th></tr></thead>
        <tbody>
          {r.sections.map((s: any, i: number) => (
            <Fragment key={s.key}>
              <tr><td className="td bg-canvas/50 text-xs font-semibold uppercase tracking-wide text-ink-2" colSpan={4}>{s.label}</td></tr>
              {s.lines.map((l: any) => <Row key={l.account_id} indent label={<AccountLink id={l.account_id}>{l.code} · {l.name}</AccountLink>} a={l.amount} b={l.previous} />)}
              <Row strong label={`Total ${s.label.toLowerCase()}`} a={s.total} b={s.previous} />
              {i === 1 && <Row strong label="Gross profit" a={r.grossProfit} b={r.grossProfitPrevious} />}
            </Fragment>
          ))}
          <tr className="text-base font-bold"><td className="td">Net profit</td><td className="td num text-right">{num(r.netProfit)}</td><td className="td num text-right text-ink-3">{num(r.netProfitPrevious)}</td><td className="td" /></tr>
        </tbody>
      </table>
      <div className="px-4 py-2 text-[11px] text-ink-3">Prior period: {date(r.previousFrom)} – {date(r.previousTo)} (same length)</div>
    </Card>
  );
}

function BalanceSheet({ asOf }: { asOf: string }) {
  const q = useQuery({ queryKey: ['bs', asOf], queryFn: () => get(`/v1/reports/balance-sheet${qs({ asOf })}`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  const Section = ({ title, rows, total }: { title: string; rows: any[]; total: number }) => (
    <>
      <tr><td className="td bg-canvas/50 text-xs font-semibold uppercase tracking-wide text-ink-2" colSpan={2}>{title}</td></tr>
      {rows.map((l, i) => <tr key={i}><td className="td pl-8"><AccountLink id={l.account_id}>{l.code ? `${l.code} · ` : ''}{l.name}</AccountLink></td><td className="td num text-right">{num(l.amount)}</td></tr>)}
      <tr className="font-semibold"><td className="td">Total {title.toLowerCase()}</td><td className="td num text-right">{num(total)}</td></tr>
    </>
  );
  return (
    <Card title={`Balance sheet as at ${date(r.asOf)}`} pad={false} actions={<Check ok={r.balanced} label={r.balanced ? 'Assets = Liabilities + Equity' : 'Does not balance'} />}>
      <table className="w-full"><tbody>
        <Section title="Assets" rows={r.assets} total={r.totals.assets} />
        <Section title="Liabilities" rows={r.liabilities} total={r.totals.liabilities} />
        <Section title="Equity" rows={r.equity} total={r.totals.equity} />
        <tr className="text-base font-bold"><td className="td">Liabilities and equity</td><td className="td num text-right">{num(r.totals.liabilitiesAndEquity)}</td></tr>
      </tbody></table>
    </Card>
  );
}

function TrialBalance({ asOf }: { asOf: string }) {
  const q = useQuery({ queryKey: ['tb', asOf], queryFn: () => get(`/v1/reports/trial-balance${qs({ asOf })}`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  const csv = () => downloadCsv(`trial-balance-${asOf}.csv`, [['Code', 'Account', 'Debit', 'Credit'], ...r.lines.map((l: any) => [l.code, l.name, l.balanceDebit.toFixed(2), l.balanceCredit.toFixed(2)])]);
  return (
    <Card title={`Trial balance as at ${date(r.asOf)}`} pad={false} actions={<><Check ok={r.balanced} label={r.balanced ? 'Debits = credits' : 'Out of balance'} /><button className="btn-ghost btn-sm" onClick={csv}><Download size={13} /> CSV</button></>}>
      <table className="w-full">
        <thead><tr><th className="th">Code</th><th className="th">Account</th><th className="th text-right">Debit</th><th className="th text-right">Credit</th></tr></thead>
        <tbody>{r.lines.map((l: any) => <tr key={l.account_id}><td className="td num">{l.code}</td><td className="td">{l.name}</td><td className="td num text-right">{l.balanceDebit ? num(l.balanceDebit) : ''}</td><td className="td num text-right">{l.balanceCredit ? num(l.balanceCredit) : ''}</td></tr>)}
          <tr className="font-bold"><td className="td" colSpan={2}>Total</td><td className="td num text-right">{num(r.totals.debit)}</td><td className="td num text-right">{num(r.totals.credit)}</td></tr></tbody>
      </table>
    </Card>
  );
}

function CashFlow({ from, to }: { from: string; to: string }) {
  const q = useQuery({ queryKey: ['cf', from, to], queryFn: () => get(`/v1/reports/cash-flow${qs({ from, to })}`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  return (
    <Card title={`Cash-flow statement (direct method) · ${date(r.from)} – ${date(r.to)}`} pad={false} actions={<Check ok={r.reconciles} label={r.reconciles ? 'Reconciles to bank balances' : 'Does not reconcile'} />}>
      <table className="w-full"><tbody>
        <tr><td className="td">Opening cash</td><td className="td num text-right">{num(r.opening)}</td></tr>
        {r.categories.map((c: any) => (
          <Fragment key={c.category}>
            <tr><td className="td bg-canvas/50 text-xs font-semibold uppercase tracking-wide text-ink-2" colSpan={2}>{c.category} activities</td></tr>
            {c.lines.map((l: any) => <tr key={l.line}><td className="td pl-8">{l.line}</td><td className="td num text-right">{num(l.amount)}</td></tr>)}
            <tr className="font-semibold"><td className="td">Net cash from {c.category} activities</td><td className="td num text-right">{num(c.total)}</td></tr>
          </Fragment>
        ))}
        <tr className="font-semibold"><td className="td">Net change in cash</td><td className="td num text-right">{num(r.netChange)}</td></tr>
        <tr className="text-base font-bold"><td className="td">Closing cash</td><td className="td num text-right">{num(r.closing)}</td></tr>
      </tbody></table>
    </Card>
  );
}

function Ageing({ type, asOf }: { type: 'AR' | 'AP'; asOf: string }) {
  const q = useQuery({ queryKey: ['ageing', type, asOf], queryFn: () => get(`/v1/reports/ageing${qs({ type, asOf })}`) });
  const [open, setOpen] = useState<number | null>(null);
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  const B = [['current', 'Current'], ['d1_30', '1–30'], ['d31_60', '31–60'], ['d61_90', '61–90'], ['d90_plus', '> 90']];
  return (
    <Card title={`${type === 'AR' ? 'Receivables' : 'Payables'} ageing as at ${date(r.asOf)} (days overdue)`} pad={false}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px]">
          <thead><tr><th className="th">{type === 'AR' ? 'Customer' : 'Supplier'}</th>{B.map(([, l]) => <th key={l} className="th text-right">{l}</th>)}<th className="th text-right">Total</th></tr></thead>
          <tbody>
            {r.contacts.map((c: any) => (
              <Fragment key={c.contactId}>
                <tr className="cursor-pointer hover:bg-canvas/60" onClick={() => setOpen(open === c.contactId ? null : c.contactId)}>
                  <td className="td font-medium">{c.name} <span className="text-[11px] text-ink-3">({c.documents.length})</span></td>
                  {B.map(([k]) => <td key={k} className={cx('td num text-right', k === 'd90_plus' && c[k] > 0 && 'text-red')}>{c[k] ? num(c[k]) : ''}</td>)}
                  <td className="td num text-right font-semibold">{num(c.total)}</td>
                </tr>
                {open === c.contactId && c.documents.map((d: any) => (
                  <tr key={d.invoice_id} className="bg-canvas/40 text-xs"><td className="td pl-8"><Link className="text-navy hover:underline" href={`/${type === 'AR' ? 'receivables' : 'payables'}/${d.invoice_id}`}>{d.number}</Link> · due {date(d.due_date)}</td>
                    {B.map(([k]) => <td key={k} className="td num text-right">{d.bucket === k ? num(d.balance) : ''}</td>)}<td className="td" /></tr>
                ))}
              </Fragment>
            ))}
            <tr className="font-bold"><td className="td">Total</td>{B.map(([k]) => <td key={k} className="td num text-right">{num(r.totals[k])}</td>)}<td className="td num text-right">{money(r.totals.total)}</td></tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}
