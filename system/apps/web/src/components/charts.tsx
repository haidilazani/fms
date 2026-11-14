'use client';
import { Area, Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine } from 'recharts';
import { compact, date, money, monthLabel } from '@/lib/format';

// Validated categorical slots (dataviz skill, light surface): series-1 blue, series-2 orange, series-3 aqua.
export const S1 = '#2a78d6', S2 = '#eb6834', S3 = '#1baf7a';
const AXIS = { fontSize: 11, fill: '#7a8494' };
const GRID = '#eef1f5';

function TipBox({ title, rows }: { title: string; rows: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-md">
      <div className="mb-1 font-medium text-ink">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center justify-between gap-4">
          <span className="flex items-center gap-1.5 text-ink-2">{r.color && <span className="inline-block h-2 w-2 rounded-sm" style={{ background: r.color }} />}{r.label}</span>
          <span className="num font-medium text-ink">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

/** Revenue vs expenses by month: grouped thin bars, 2px gap, rounded data-ends, legend + tooltip. */
export function RevenueExpenseChart({ data }: { data: { month: string; revenue: number; expenses: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="28%">
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="month" tickFormatter={monthLabel} tick={AXIS} axisLine={false} tickLine={false} />
        <YAxis tickFormatter={compact} tick={AXIS} axisLine={false} tickLine={false} width={44} domain={[0, 'auto']} allowDataOverflow />
        <Tooltip cursor={{ fill: '#1f3a5f0d' }} content={({ active, payload, label }) => active && payload?.length ? (
          <TipBox title={monthLabel(String(label))} rows={[
            { label: 'Revenue', value: money(payload[0]?.payload.revenue), color: S1 },
            { label: 'Expenses', value: money(payload[0]?.payload.expenses), color: S2 },
            { label: 'Profit', value: money(payload[0]?.payload.revenue - payload[0]?.payload.expenses) },
          ]} />) : null} />
        <Legend iconType="square" iconSize={9} wrapperStyle={{ fontSize: 12, color: '#4a5568' }} />
        <Bar dataKey="revenue" name="Revenue" fill={S1} radius={[4, 4, 0, 0]} maxBarSize={18} />
        <Bar dataKey="expenses" name="Expenses" fill={S2} radius={[4, 4, 0, 0]} maxBarSize={18} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Projected cash balance: p50 line inside the empirical p10–p90 band, plus the last 13 weeks of actual balance. */
export function ForecastChart({ history, weeks }: { history: { week: string; balance: number }[]; weeks: { week: string; balance: { p10: number; p50: number; p90: number } }[] }) {
  const data = [
    ...history.map((h) => ({ week: h.week, actual: h.balance })),
    ...weeks.map((w) => ({ week: w.week, p50: w.balance.p50, band: [w.balance.p10, w.balance.p90] as [number, number] })),
  ];
  if (history.length && weeks.length) Object.assign(data[history.length - 1], { p50: history.at(-1)!.balance, band: [history.at(-1)!.balance, history.at(-1)!.balance] });
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="week" tickFormatter={(w) => date(w).slice(0, 6)} tick={AXIS} axisLine={false} tickLine={false} minTickGap={24} />
        <YAxis tickFormatter={compact} tick={AXIS} axisLine={false} tickLine={false} width={48} domain={['auto', 'auto']} />
        <Tooltip content={({ active, payload, label }) => {
          if (!active || !payload?.length) return null;
          const p = payload[0].payload;
          return <TipBox title={`Week of ${date(label)}`} rows={p.actual !== undefined && p.band === undefined
            ? [{ label: 'Actual balance', value: money(p.actual), color: '#4a5568' }]
            : [{ label: 'Forecast (p50)', value: money(p.p50), color: S1 }, { label: 'Range p10 – p90', value: `${compact(p.band?.[0])} – ${compact(p.band?.[1])}` }]} />;
        }} />
        <Legend iconSize={9} wrapperStyle={{ fontSize: 12, color: '#4a5568' }} />
        <Area dataKey="band" name="80% interval (p10–p90)" stroke="none" fill={S1} fillOpacity={0.14} isAnimationActive={false} />
        <Line dataKey="actual" name="Actual balance" stroke="#4a5568" strokeWidth={2} dot={false} isAnimationActive={false} />
        <Line dataKey="p50" name="Forecast (median)" stroke={S1} strokeWidth={2} strokeDasharray="5 3" dot={false} isAnimationActive={false} />
        {history.length > 0 && <ReferenceLine x={history.at(-1)!.week} stroke="#c8ced8" strokeDasharray="3 3" />}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Weekly inflow vs outflow forecast (two series, one axis). */
export function FlowChart({ weeks }: { weeks: { week: string; inflow: { p50: number }; outflow: { p50: number } }[] }) {
  const data = weeks.map((w) => ({ week: w.week, inflow: w.inflow.p50, outflow: w.outflow.p50 }));
  return (
    <ResponsiveContainer width="100%" height={220}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="week" tickFormatter={(w) => date(w).slice(0, 6)} tick={AXIS} axisLine={false} tickLine={false} />
        <YAxis tickFormatter={compact} tick={AXIS} axisLine={false} tickLine={false} width={44} />
        <Tooltip cursor={{ fill: '#1f3a5f0d' }} content={({ active, payload, label }) => active && payload?.length ? (
          <TipBox title={`Week of ${date(label)}`} rows={[{ label: 'Inflow', value: money(payload[0].payload.inflow), color: S3 }, { label: 'Outflow', value: money(payload[0].payload.outflow), color: S2 }]} />) : null} />
        <Legend iconType="square" iconSize={9} wrapperStyle={{ fontSize: 12, color: '#4a5568' }} />
        <Bar dataKey="inflow" name="Expected inflow" fill={S3} radius={[4, 4, 0, 0]} maxBarSize={16} />
        <Bar dataKey="outflow" name="Expected outflow" fill={S2} radius={[4, 4, 0, 0]} maxBarSize={16} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Budget vs actual by month for one measure: budget as a line, actual as bars. */
export function BudgetChart({ data, label }: { data: { period: number; budget: number; actual: number | null }[]; label: string }) {
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const rows = data.map((d) => ({ ...d, m: M[d.period - 1] }));
  return (
    <ResponsiveContainer width="100%" height={240}>
      <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} stroke={GRID} />
        <XAxis dataKey="m" tick={AXIS} axisLine={false} tickLine={false} />
        <YAxis tickFormatter={compact} tick={AXIS} axisLine={false} tickLine={false} width={44} />
        <Tooltip cursor={{ fill: '#1f3a5f0d' }} content={({ active, payload, label: l }) => active && payload?.length ? (
          <TipBox title={`${label} · ${l}`} rows={[{ label: 'Actual', value: payload[0].payload.actual === null ? '—' : money(payload[0].payload.actual), color: S1 },
            { label: 'Budget', value: money(payload[0].payload.budget), color: S2 }]} />) : null} />
        <Legend iconSize={9} wrapperStyle={{ fontSize: 12, color: '#4a5568' }} />
        <Bar dataKey="actual" name="Actual" fill={S1} radius={[4, 4, 0, 0]} maxBarSize={22} />
        <Line dataKey="budget" name="Budget" stroke={S2} strokeWidth={2} dot={{ r: 4, fill: S2, stroke: '#fff', strokeWidth: 2 }} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Horizontal bars for a single series (expense mix) — no legend needed, title names it. */
export function HBarList({ data }: { data: { name: string; amount: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.amount));
  return (
    <div className="space-y-2">
      {data.map((d) => (
        <div key={d.name} className="group" title={`${d.name}: ${money(d.amount)}`}>
          <div className="flex justify-between text-xs"><span className="truncate text-ink-2">{d.name}</span><span className="num text-ink">{money(d.amount, 'MYR', { dp: 0 })}</span></div>
          <div className="mt-1 h-2 rounded-full bg-line-2"><div className="h-2 rounded-full transition-[width]" style={{ width: `${(d.amount / max) * 100}%`, background: S1 }} /></div>
        </div>
      ))}
    </div>
  );
}
