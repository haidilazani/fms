'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Database, Eye, Lock, Play, ShieldCheck, Table2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Guard } from '@/components/shell';
import { Badge, Card, cx, Empty, ErrorBox, Note, PageHeader, Pager, Spinner, Tabs } from '@/components/ui';
import { get, post, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';

const EXAMPLES = [
  ['Trial balance', `select account_code, account_name, sum(base_debit) as debit, sum(base_credit) as credit\nfrom v_ledger_lines group by 1, 2 order by 1`],
  ['Verify audit chain', `select * from audit_verify()`],
  ['Entries per source', `select source_type, status, count(*), sum(total) from journal_entry group by 1, 2 order by 1`],
  ['Open receivables', `select number, contact_name, due_date, balance_due, days_overdue from v_open_items\nwhere direction = 'AR' order by days_overdue desc`],
  ['AI decisions by outcome', `select kind, outcome, count(*) from ai_prediction group by 1, 2 order by 1, 2`],
  ['Who am I to the database?', `select current_user, fms_ctx_org() as tenant, current_setting('transaction_read_only') as read_only`],
  ['Try to read password hashes', `select email, password_hash from app_user`],
  ['Try to switch tenant', `select set_config('app.org_id', '2', true), (select count(*) from contact) as contacts_still_visible`],
];

function cell(v: unknown) {
  if (v === null || v === undefined) return <span className="text-ink-3">null</span>;
  if (typeof v === 'object') return <span className="font-mono text-[11px]">{JSON.stringify(v).slice(0, 120)}</span>;
  const s = String(v);
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
}

export default function DatabasePage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'browse' | 'sql' | 'connect'>('browse');
  return (
    <Guard perms={['db.explorer.read']}>
      <PageHeader title="Database" subtitle="Live PostgreSQL schema and data, viewed through the read-only role fms_readonly inside your tenant (row-level security applies)" />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'browse', label: 'Tables & schema' }, { key: 'sql', label: 'SQL console', hidden: !can('db.explorer.query') }, { key: 'connect', label: 'Connect a DB tool' }]} />
      {tab === 'browse' && <Browse />}
      {tab === 'sql' && <Sql />}
      {tab === 'connect' && <Connect />}
    </Guard>
  );
}

function Browse() {
  const q = useQuery({ queryKey: ['db-tables'], queryFn: () => get('/v1/db/tables') });
  const [sel, setSel] = useState<string>('journal_entry');
  const [view, setView] = useState<'data' | 'schema'>('data');
  if (q.isLoading) return <Spinner label="Counting rows in every table…" />;
  if (q.error) return <ErrorBox error={q.error} />;
  const tables = q.data.tables as any[];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
      <div className="card max-h-[75vh] overflow-y-auto p-2">
        {q.data.groups.map((g: string) => {
          const ts = tables.filter((t) => t.group === g);
          if (!ts.length) return null;
          return (
            <div key={g} className="mb-2">
              <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-3">{g}</div>
              {ts.map((t) => (
                <button key={t.name} onClick={() => setSel(t.name)} className={cx('flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[13px]', sel === t.name ? 'bg-navy text-white' : 'hover:bg-canvas')}>
                  <span className="flex min-w-0 items-center gap-1.5 truncate">{t.kind === 'view' ? <Eye size={12} /> : <Table2 size={12} />}{t.name}{!t.readable && !t.some_columns_readable && <Lock size={11} />}</span>
                  <span className={cx('num shrink-0 text-[11px]', sel === t.name ? 'text-white/70' : 'text-ink-3')}>{t.rows ?? '—'}</span>
                </button>
              ))}
            </div>
          );
        })}
        <div className="px-2 pt-1 text-[11px] text-ink-3">Row counts are for your tenant only.</div>
      </div>
      <div className="min-w-0">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="font-mono text-sm font-semibold">{sel}</h2>
          {(() => { const t = tables.find((x) => x.name === sel); return t && <>{t.rls && <Badge tone="teal" icon={<ShieldCheck size={10} />}>RLS{t.rls_forced ? ' (forced)' : ''}</Badge>}{t.erdEntity && <Badge tone="blue">thesis ERD entity</Badge>}<span className="text-xs text-ink-3">{t.comment}</span></>; })()}
          <div className="ml-auto flex rounded-lg border border-line p-0.5">
            {(['data', 'schema'] as const).map((v) => <button key={v} onClick={() => setView(v)} className={cx('rounded-md px-3 py-1 text-xs', view === v ? 'bg-navy text-white' : 'text-ink-2')}>{v === 'data' ? 'Data' : 'Structure'}</button>)}
          </div>
        </div>
        {view === 'data' ? <Rows key={sel} name={sel} /> : <Schema key={sel} name={sel} />}
      </div>
    </div>
  );
}

function Rows({ name }: { name: string }) {
  const [p, setP] = useState({ page: 1, sort: '', dir: 'desc', col: '', val: '' });
  const [val, setVal] = useState('');
  const q = useQuery({ queryKey: ['db-rows', name, p], queryFn: () => get(`/v1/db/tables/${name}/rows${qs({ ...p, pageSize: 50 })}`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data;
  if (d.note) return <Card><Empty icon={<Lock className="text-amber" />}>{d.note}</Empty></Card>;
  return (
    <>
      <div className="mb-2 flex flex-wrap gap-2">
        <select className="input max-w-48" value={p.col} onChange={(e) => setP({ ...p, col: e.target.value, page: 1 })}><option value="">Filter column…</option>{d.columns.map((c: any) => <option key={c.name}>{c.name}</option>)}</select>
        <input className="input max-w-56" placeholder="contains…" value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setP({ ...p, val, page: 1 })} />
        {d.hidden.length > 0 && <Badge tone="amber" icon={<Lock size={10} />}>hidden from this role: {d.hidden.join(', ')}</Badge>}
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr>{d.columns.map((c: any) => (
            <th key={c.name} className="th cursor-pointer select-none hover:text-ink" title={c.type} onClick={() => setP({ ...p, sort: c.name, dir: d.sort === c.name && d.dir === 'desc' ? 'asc' : 'desc' })}>
              {c.name}{d.sort === c.name ? (d.dir === 'desc' ? ' ↓' : ' ↑') : ''}<div className="font-normal normal-case text-ink-3">{c.type}</div>
            </th>))}</tr></thead>
          <tbody>{d.rows.map((r: any, i: number) => <tr key={i} className="hover:bg-canvas/50">{d.columns.map((c: any) => <td key={c.name} className="td whitespace-nowrap text-xs">{cell(r[c.name])}</td>)}</tr>)}</tbody>
        </table>
        {!d.rows.length && <Empty>No rows visible in your tenant.</Empty>}
        <Pager page={p.page} pageSize={50} total={d.total} onPage={(page) => setP({ ...p, page })} />
      </div>
    </>
  );
}

function Schema({ name }: { name: string }) {
  const q = useQuery({ queryKey: ['db-table', name], queryFn: () => get(`/v1/db/tables/${name}`) });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const t = q.data;
  return (
    <div className="space-y-4">
      <Card title="Columns" pad={false}>
        <table className="w-full text-xs"><thead><tr><th className="th">Column</th><th className="th">Type</th><th className="th">Null</th><th className="th">Default / generated</th><th className="th">Explorer access</th></tr></thead>
          <tbody>{t.columns.map((c: any) => <tr key={c.name}><td className="td font-mono">{c.name}</td><td className="td">{c.type}</td><td className="td">{c.nullable ? 'yes' : 'NOT NULL'}</td>
            <td className="td font-mono text-[11px] text-ink-2">{c.identity ? 'identity' : c.default ?? ''}{c.generated ? ' (generated)' : ''}</td><td className="td">{c.readable ? <Badge tone="green">readable</Badge> : <Badge tone="amber" icon={<Lock size={10} />}>hidden</Badge>}</td></tr>)}</tbody></table>
      </Card>
      {t.definition && <Card title="View definition"><pre className="overflow-auto text-xs">{t.definition}</pre></Card>}
      {[['Constraints', t.constraints.map((c: any) => [c.type, c.name, c.definition])], ['Indexes', t.indexes.map((i: any) => ['INDEX', i.name, i.definition])],
        ['Triggers (database-enforced rules)', t.triggers.map((g: any) => [g.constraint_trigger ? 'CONSTRAINT TRIGGER' : 'TRIGGER', g.name, g.definition])],
        ['Row-level security policies', t.policies.map((p: any) => ['POLICY', p.name, `${p.cmd} USING (${p.using})${p.with_check ? ` WITH CHECK (${p.with_check})` : ''}`])],
        ['Grants', t.privileges.map((g: any) => ['GRANT', g.grantee, g.privileges])],
        ['Referenced by', t.referencedBy.map((r: any) => ['FK', r.table, r.definition])],
      ].map(([title, rows]: any) => rows.length > 0 && (
        <Card key={title} title={title} pad={false}>
          <table className="w-full text-xs"><tbody>{rows.map((r: string[], i: number) => <tr key={i}><td className="td w-40 text-ink-3">{r[0]}</td><td className="td w-56 font-mono">{r[1]}</td><td className="td font-mono text-[11px] text-ink-2">{r[2]}</td></tr>)}</tbody></table>
        </Card>
      ))}
    </div>
  );
}

function Sql() {
  const [sql, setSql] = useState(EXAMPLES[0][1]);
  const run = useMutation({ mutationFn: () => post('/v1/db/query', { sql }) });
  useEffect(() => { run.mutate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const r = run.data;
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_260px]">
      <div className="min-w-0 space-y-3">
        <textarea className="input h-40 py-2 font-mono text-xs" value={sql} onChange={(e) => setSql(e.target.value)} spellCheck={false}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') run.mutate(); }} />
        <div className="flex items-center gap-2">
          <button className="btn-primary" disabled={run.isPending} onClick={() => run.mutate()}><Play size={14} /> Run (⌘↵)</button>
          {r && <span className="text-xs text-ink-3">{r.ms} ms · {r.executedAs}</span>}
        </div>
        <ErrorBox error={run.error} />
        {r?.error && <div className="rounded-lg border border-red/25 bg-red-soft px-3 py-2 font-mono text-xs text-red">{r.error}</div>}
        {r?.rows && (
          <div className="card overflow-x-auto">
            <table className="w-full text-xs"><thead><tr>{r.columns.map((c: string) => <th key={c} className="th">{c}</th>)}</tr></thead>
              <tbody>{r.rows.map((row: any, i: number) => <tr key={i}>{r.columns.map((c: string) => <td key={c} className="td whitespace-nowrap text-xs">{cell(row[c])}</td>)}</tr>)}</tbody></table>
            <div className="px-3 py-2 text-xs text-ink-3">{r.rows.length} row(s){r.truncated && ' — truncated at 500'}</div>
          </div>
        )}
      </div>
      <div className="space-y-3">
        <Card title="Examples">
          <div className="flex flex-col items-start gap-1">{EXAMPLES.map(([l, s]) => <button key={l} className="text-left text-sm text-navy hover:underline" onClick={() => setSql(s)}>{l}</button>)}</div>
        </Card>
        <Note>Read-only by construction: SELECT-only role, read-only transaction (rolled back), one statement, 5 s timeout, 500 rows. The tenant context is HMAC-signed, so <code>set_config()</code> cannot switch tenants. Every query is audited.</Note>
      </div>
    </div>
  );
}

function Connect() {
  const q = useQuery({ queryKey: ['db-info'], queryFn: () => get('/v1/db/info') });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card title={<span className="flex items-center gap-1.5"><Database size={15} /> Server</span>}>
        <dl className="grid grid-cols-[110px_1fr] gap-y-1.5 text-sm">
          <dt className="text-ink-3">Engine</dt><dd className="text-xs">{d.engine}</dd>
          <dt className="text-ink-3">Host</dt><dd className="font-mono">{d.host}</dd>
          <dt className="text-ink-3">Port</dt><dd className="font-mono">{d.port}</dd>
          <dt className="text-ink-3">Database</dt><dd className="font-mono">{d.database}</dd>
          <dt className="text-ink-3">Size</dt><dd>{d.size}</dd>
          <dt className="text-ink-3">URL</dt><dd className="break-all font-mono text-xs">{d.connectionString}</dd>
        </dl>
        <div className="mt-3 text-xs text-ink-2">Works with: {d.tools.join(' · ')}</div>
      </Card>
      <Card title="Database roles">
        <ul className="space-y-2 text-sm">{d.roles.map((r: any) => <li key={r.name}><code className="font-semibold">{r.name}</code> — <span className="text-ink-2">{r.use}</span></li>)}</ul>
        <div className="mt-3"><Note>Passwords are in <code>system/.env</code> and are never shown in the app. Connect as <code>postgres</code> for the full DBA view of every tenant; the <code>fms_*</code> roles only see rows inside a signed tenant context, so a GUI connected as them shows empty tables by design. Run <code>npm run db:info</code> for these details in a terminal.</Note></div>
      </Card>
    </div>
  );
}
