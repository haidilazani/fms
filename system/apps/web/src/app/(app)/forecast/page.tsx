'use client';
import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { FlowChart, ForecastChart } from '@/components/charts';
import { Guard } from '@/components/shell';
import { Badge, Card, ErrorBox, Note, PageHeader, Spinner, Stat } from '@/components/ui';
import { get } from '@/lib/api';
import { date, money, num } from '@/lib/format';

export default function ForecastPage() {
  const [refresh, setRefresh] = useState(0);
  const q = useQuery({ queryKey: ['forecast', refresh], queryFn: () => get(`/v1/forecast/cash${refresh ? '?refresh=true' : ''}`), staleTime: 300_000 });
  return (
    <Guard perms={['forecast.read']}>
      <PageHeader title="13-week cash forecast" subtitle="Backtest-driven model selection per tenant with empirical prediction intervals (thesis §6.4)"
        actions={<button className="btn-ghost" disabled={q.isFetching} onClick={() => setRefresh((r) => r + 1)}><RefreshCw size={14} className={q.isFetching ? 'animate-spin' : ''} /> Recompute</button>} />
      {q.isLoading ? <Spinner label="Running rolling-origin backtests (5 models × 3 series)…" /> : q.error ? <ErrorBox error={q.error} /> : <Body d={q.data} />}
    </Guard>
  );
}

function Body({ d }: { d: any }) {
  let bal = d.currentBalance;
  const hist: { week: string; balance: number }[] = [];
  const recent = d.history.slice(-13);
  const totalRecent = recent.reduce((s: number, h: any) => s + h.net, 0);
  bal -= totalRecent;
  for (const h of recent) { bal += h.net; hist.push({ week: h.week, balance: bal }); }
  const end = d.weeks.at(-1);
  const low = Math.min(...d.weeks.map((w: any) => w.balance.p10));
  const champ = (s: string) => d.backtest[s][0];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Cash today (ledger)" value={money(d.currentBalance, 'MYR', { dp: 0 })} />
        <Stat label={`Projected in 13 weeks (median)`} value={money(end.balance.p50, 'MYR', { dp: 0 })} hint={`80% interval ${money(end.balance.p10, 'MYR', { dp: 0 })} – ${money(end.balance.p90, 'MYR', { dp: 0 })}`} />
        <Stat label="Lowest p10 in horizon" value={money(low, 'MYR', { dp: 0 })} tone={low < 50000 ? 'warn' : 'good'} hint={low < 50000 ? 'Pessimistic case dips below RM 50k buffer' : 'Pessimistic case stays above RM 50k'} />
        <Stat label="History used" value={`${d.historyWeeks} weeks`} hint={d.cached ? 'cached result' : `computed ${date(d.generatedAt)}`} />
      </div>
      <Card title="Projected cash balance">
        <ForecastChart history={hist} weeks={d.weeks} />
      </Card>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Expected weekly inflows and outflows">
          <FlowChart weeks={d.weeks.map((w: any) => ({ week: w.week, inflow: { p50: w.inflow.p50 }, outflow: { p50: w.outflow.p50 } }))} />
        </Card>
        <Card title="Model selection by backtest" pad={false}>
          <table className="w-full">
            <thead><tr><th className="th">Series</th><th className="th">Model</th><th className="th text-right">MAE</th><th className="th text-right">MAPE</th></tr></thead>
            <tbody>{(['inflow', 'outflow', 'net'] as const).flatMap((s) => d.backtest[s].map((b: any, i: number) => (
              <tr key={`${s}${b.model}`} className={i === 0 ? 'font-medium' : 'text-ink-2'}>
                <td className="td">{i === 0 ? s : ''}</td><td className="td">{b.model} {i === 0 && <Badge tone="green">champion</Badge>}</td>
                <td className="td num text-right">{num(b.mae, 0)}</td><td className="td num text-right">{b.mape !== undefined ? `${b.mape.toFixed(1)}%` : '—'}</td>
              </tr>)))}
            </tbody>
          </table>
          <div className="p-3"><Note>{d.method} Champions: inflow {champ('inflow').model}, outflow {champ('outflow').model}, net {champ('net').model}. MAPE is omitted where weekly values can be zero or negative.</Note></div>
        </Card>
      </div>
      <Card title="Week by week" pad={false}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px]">
            <thead><tr><th className="th">Week of</th><th className="th text-right">Inflow (p50)</th><th className="th text-right">Outflow (p50)</th><th className="th text-right">Balance p10</th><th className="th text-right">Balance p50</th><th className="th text-right">Balance p90</th><th className="th text-right">Invoices due (AR)</th><th className="th text-right">Bills due (AP)</th></tr></thead>
            <tbody>{d.weeks.map((w: any) => (
              <tr key={w.week}><td className="td">{date(w.week)}</td><td className="td num text-right">{num(w.inflow.p50, 0)}</td><td className="td num text-right">{num(w.outflow.p50, 0)}</td>
                <td className="td num text-right text-ink-3">{num(w.balance.p10, 0)}</td><td className="td num text-right font-medium">{num(w.balance.p50, 0)}</td><td className="td num text-right text-ink-3">{num(w.balance.p90, 0)}</td>
                <td className="td num text-right">{w.scheduled.receivables ? num(w.scheduled.receivables, 0) : ''}</td><td className="td num text-right">{w.scheduled.payables ? num(w.scheduled.payables, 0) : ''}</td></tr>))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
