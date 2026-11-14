'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Brain, Check, Pencil, X } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { Reasons, SuggestionChips } from '@/components/ai-bits';
import { AccountSelect } from '@/components/pickers';
import { Guard } from '@/components/shell';
import { Badge, Card, cx, Empty, ErrorBox, Field, Note, PageHeader, Pager, RiskBadge, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { get, post, put, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, dateTime, money, pct, titleCase } from '@/lib/format';

type Tab = 'queue' | 'models' | 'monitoring' | 'decisions' | 'settings';

export default function AiPage() {
  const { can } = useAuth();
  const initial: Tab = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'models' ? 'models' : can('ai.review') ? 'queue' : can('ai.model.read') ? 'models' : 'decisions';
  const [tab, setTab] = useState<Tab>(initial);
  return (
    <Guard perms={['ai.review', 'ai.decision.read', 'ai.model.read']}>
      <PageHeader title="AI centre" subtitle="Assist, don't decide: every model output is scored, explained, reviewed by a person and logged (thesis §6.1)" />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'queue', label: 'Review queue', hidden: !can('ai.review', 'ai.decision.read') }, { key: 'models', label: 'Model registry', hidden: !can('ai.model.read') },
        { key: 'monitoring', label: 'Monitoring', hidden: !can('ai.model.read') }, { key: 'decisions', label: 'Decision log', hidden: !can('ai.decision.read') },
        { key: 'settings', label: 'Thresholds', hidden: !can('ai.model.read', 'ai.model.manage') },
      ]} />
      {tab === 'queue' && <Queue />}
      {tab === 'models' && <Models />}
      {tab === 'monitoring' && <Monitoring />}
      {tab === 'decisions' && <Decisions />}
      {tab === 'settings' && <Settings />}
    </Guard>
  );
}

function Queue() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const [kind, setKind] = useState('');
  const q = useQuery({ queryKey: ['ai-queue', kind], queryFn: () => get<any[]>(`/v1/ai/queue${qs({ kind })}`) });
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [label, setLabel] = useState<number | null>(null);
  const fb = useMutation({ mutationFn: ({ id, body }: { id: number; body: any }) => post(`/v1/ai/predictions/${id}/feedback`, body),
    onSuccess: (r: any) => { toast.ok(`Recorded (${r.outcome})${r.applied ? ` — ${r.applied}` : ''}`); setCorrecting(null); qc.invalidateQueries({ queryKey: ['ai-queue'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); }, onError: toast.err });
  const review = can('ai.review');
  return (
    <>
      <div className="mb-3 flex items-center gap-2">
        <select className="input max-w-52" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All suggestions & alerts</option><option value="anomaly">Anomaly alerts</option><option value="categorisation">Account suggestions</option></select>
        {!review && <Badge tone="amber">Read-only: you cannot give feedback (SOD-S3 separates model governance from labelling)</Badge>}
      </div>
      {q.isLoading ? <Spinner /> : q.error ? <ErrorBox error={q.error} /> : !q.data!.length ? <Card><Empty icon={<Brain className="text-teal" />}>The queue is empty.</Empty></Card> : (
        <div className="space-y-3">
          {q.data!.map((p) => (
            <div key={p.pred_id} className={cx('card p-4', p.kind === 'anomaly' && 'border-red/25')}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    {p.kind === 'anomaly' ? <><AlertTriangle size={15} className="text-red" /><span className="font-semibold">Anomaly alert</span><RiskBadge risk={p.score} /></> : <><span className="font-semibold">Account suggestion</span><Badge tone="teal">{pct(p.score)} confidence</Badge></>}
                    <span className="text-xs text-ink-3">model v{p.model_version ?? '—'} · {dateTime(p.created_at)}</span>
                  </div>
                  <Target p={p} />
                  {p.kind === 'categorisation' && <div className="mt-2"><SuggestionChips top={p.top_k} /></div>}
                  <Reasons reasons={p.explanation?.reasons} />
                  {p.explanation?.similar?.length > 0 && (
                    <div className="mt-1 text-[11px] text-ink-3">Similar past items: {p.explanation.similar.map((s: any) => `“${s.text}” → ${s.code}`).join(' · ')}</div>
                  )}
                </div>
                {review && (
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    {p.kind === 'anomaly' ? (
                      <div className="flex gap-1">
                        <button className="btn-danger btn-sm" onClick={() => fb.mutate({ id: p.pred_id, body: { action: 'accept', note: 'confirmed by reviewer' } })}><Check size={13} /> Confirm anomaly</button>
                        <button className="btn-ghost btn-sm" onClick={() => fb.mutate({ id: p.pred_id, body: { action: 'reject', note: 'false positive' } })}><X size={13} /> False positive</button>
                      </div>
                    ) : p.target_type === 'bank_transaction' ? (
                      <Link className="btn-ghost btn-sm" href="/banking">Book in Banking</Link>
                    ) : correcting === p.pred_id ? (
                      <div className="flex w-72 flex-col gap-1">
                        <AccountSelect value={label} onChange={setLabel} />
                        <div className="flex justify-end gap-1"><button className="btn-ghost btn-sm" onClick={() => setCorrecting(null)}>Cancel</button><button className="btn-primary btn-sm" disabled={!label} onClick={() => fb.mutate({ id: p.pred_id, body: { action: 'correct', label: String(label) } })}>Save correction</button></div>
                      </div>
                    ) : (
                      <div className="flex gap-1">
                        <button className="btn-teal btn-sm" onClick={() => fb.mutate({ id: p.pred_id, body: { action: 'accept' } })}><Check size={13} /> Accept</button>
                        <button className="btn-ghost btn-sm" onClick={() => { setCorrecting(p.pred_id); setLabel(null); }}><Pencil size={13} /> Correct</button>
                        <button className="btn-ghost btn-sm" onClick={() => fb.mutate({ id: p.pred_id, body: { action: 'reject' } })}><X size={13} /></button>
                      </div>
                    )}
                    <span className="text-[10px] text-ink-3">Your decision becomes a training label</span>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Target({ p }: { p: any }) {
  const t = p.target;
  if (!t) return null;
  if (p.target_type === 'invoice') return <div className="mt-1 text-sm"><Link className="font-medium text-navy hover:underline" href={`/payables/${t.id}`}>{t.number}</Link> · {t.contact} · {money(t.total, t.currency)} · {titleCase(t.status)}</div>;
  if (p.target_type === 'invoice_line') return <div className="mt-1 text-sm"><Link className="font-medium text-navy hover:underline" href={`/payables/${t.invoice_id}`}>{t.number}</Link> · {t.contact}: “{t.description}” · {money(t.amount)}</div>;
  if (p.target_type === 'bank_transaction') return <div className="mt-1 text-sm">Bank line {date(t.date)}: “{t.description}” · {money(t.amount)}</div>;
  if (p.target_type === 'expense') return <div className="mt-1 text-sm">Claim by {t.claimant}: {t.merchant} · {money(t.amount)}</div>;
  return null;
}

function Models() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['ai-models'], queryFn: () => get<any[]>('/v1/ai/models') });
  const [open, setOpen] = useState<number | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['ai-models'] });
  const train = useMutation({ mutationFn: (name: string) => post(`/v1/ai/models/${name}/train`), onSuccess: (r: any) => { toast.ok(`Candidate v${r.version} trained — review its card, then promote or reject`); refresh(); setOpen(r.modelId); }, onError: toast.err });
  const promote = useMutation({ mutationFn: (id: number) => post(`/v1/ai/models/${id}/promote`), onSuccess: () => { toast.ok('Promoted to production'); refresh(); }, onError: toast.err });
  const reject = useMutation({ mutationFn: (id: number) => post(`/v1/ai/models/${id}/reject`), onSuccess: () => { toast.ok('Candidate rejected'); refresh(); }, onError: toast.err });
  const rescore = useMutation({ mutationFn: () => post('/v1/ai/anomaly/rescore'), onSuccess: (r: any) => { toast.ok(`${r.scored} pending bills re-scored, ${r.alerts} alert(s)`); qc.invalidateQueries({ queryKey: ['ai-queue'] }); }, onError: toast.err });
  if (q.isLoading) return <Spinner />;
  const names = ['categoriser', 'anomaly', 'forecaster', 'matcher'];
  return (
    <div className="space-y-4">
      {can('ai.model.manage') && (
        <div className="flex flex-wrap items-center gap-2">
          {names.map((n) => <button key={n} className="btn-ghost" disabled={train.isPending} onClick={() => train.mutate(n)}>Train {n}</button>)}
          <button className="btn-ghost" disabled={rescore.isPending} onClick={() => rescore.mutate()}>Re-score pending bills</button>
          {train.isPending && <span className="text-xs text-ink-3">Training…</span>}
        </div>
      )}
      <Note>Promotion to production requires an ML steward (thesis §6.8). Models marked <i>bootstrap</i> were trained on seed data at first start and auto-promoted so the demo works; retrain and approve them.</Note>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[900px]">
          <thead><tr><th className="th">Model</th><th className="th">Version</th><th className="th">Algorithm</th><th className="th">Key metric</th><th className="th">Rows</th><th className="th">Trained</th><th className="th">Approved by</th><th className="th">Status</th><th className="th" /></tr></thead>
          <tbody>{q.data!.map((m) => (
            <Fragment key={m.model_id}>
              <tr className="cursor-pointer hover:bg-canvas/60" onClick={() => setOpen(open === m.model_id ? null : m.model_id)}>
                <td className="td font-medium">{m.name}{m.card?.bootstrap && <Badge tone="amber">bootstrap</Badge>}</td><td className="td">v{m.version}</td>
                <td className="td max-w-[260px] text-xs text-ink-2">{m.algorithm}</td><td className="td text-sm">{keyMetric(m)}</td><td className="td num">{m.training_rows}</td>
                <td className="td whitespace-nowrap text-xs">{dateTime(m.trained_at)}</td><td className="td text-xs">{m.approved_by_name ?? (m.status === 'production' ? 'auto (bootstrap)' : '')}</td>
                <td className="td"><StatusBadge status={m.status} /></td>
                <td className="td text-right" onClick={(e) => e.stopPropagation()}>{can('ai.model.manage') && m.status === 'candidate' && <div className="flex justify-end gap-1">
                  <button className="btn-teal btn-sm" onClick={() => promote.mutate(m.model_id)}>Promote</button><button className="btn-ghost btn-sm" onClick={() => reject.mutate(m.model_id)}>Reject</button></div>}</td>
              </tr>
              {open === m.model_id && <tr><td colSpan={9} className="bg-canvas/40 p-4"><ModelCard m={m} /></td></tr>}
            </Fragment>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

function keyMetric(m: any) {
  const x = m.metrics ?? {};
  if (m.name === 'categoriser') return <>accuracy <b>{pct(x.accuracy, 1)}</b> <span className="text-ink-3">(baseline {pct(x.majority_baseline_accuracy, 1)})</span></>;
  if (m.name === 'anomaly') return x.hybrid ? <>hybrid CV PR-AUC <b>{x.hybrid.cv_pr_auc.toFixed(2)}</b></> : <>unsupervised · {x.labels_available} labels</>;
  if (m.name === 'forecaster') return <>net: <b>{x.net?.champion}</b></>;
  if (m.name === 'matcher') return <>correct <b>{pct(x.correct_rate, 1)}</b> · wrong {x.wrong}</>;
  return null;
}

function ModelCard({ m }: { m: any }) {
  const c = m.card ?? {}, x = m.metrics ?? {};
  return (
    <div className="grid grid-cols-1 gap-4 text-sm lg:grid-cols-2">
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Model card</div>
        <div><b>Intended use.</b> {c.intended_use}</div>
        <div><b>Evaluation.</b> {c.evaluation}</div>
        <div><b>Fairness.</b> {c.fairness}</div>
        <div><b>Limitations.</b><ul className="ml-4 list-disc text-ink-2">{(c.limitations ?? []).map((l: string) => <li key={l}>{l}</li>)}</ul></div>
        <div className="text-xs text-ink-3">Artefact: {m.artifact_uri ?? 'none (fitted per request)'} · params {JSON.stringify(m.params)}</div>
      </div>
      <div className="space-y-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Metrics</div>
        {m.name === 'categoriser' && (
          <>
            <div>Hold-out accuracy {pct(x.accuracy, 1)}, top-3 {pct(x.top3_accuracy, 1)}, {x.n_classes} accounts, {x.n_train} train / {x.n_test} test.</div>
            <div className="text-xs text-ink-2">Coverage vs accuracy under confidence routing (choose the auto-apply threshold here):</div>
            <table className="w-full text-xs"><thead><tr><th className="th">Threshold</th><th className="th text-right">Coverage</th><th className="th text-right">Accuracy</th></tr></thead>
              <tbody>{(x.coverage_curve ?? []).filter((_: any, i: number) => i % 2 === 0).map((r: any) => <tr key={r.threshold} className={r.threshold === x.suggested_threshold ? 'font-semibold text-teal' : ''}><td className="td">{r.threshold.toFixed(2)}</td><td className="td num text-right">{pct(r.coverage, 1)}</td><td className="td num text-right">{pct(r.accuracy, 1)}</td></tr>)}</tbody></table>
            {x.suggested_threshold && <div className="text-xs">Lowest threshold reaching ≥ 95% accuracy: <b>{x.suggested_threshold}</b></div>}
          </>
        )}
        {m.name === 'anomaly' && <pre className="overflow-auto rounded bg-surface p-2 text-xs">{JSON.stringify({ stage: x.stage, vendors_profiled: x.vendors_profiled, hybrid: x.hybrid, labels_available: x.labels_available, unsupervised_pr_auc_on_labels: x.unsupervised_pr_auc_on_labels }, null, 2)}</pre>}
        {m.name === 'forecaster' && ['inflow', 'outflow', 'net'].map((s) => x[s] && <div key={s} className="text-xs"><b>{s}</b>: {x[s].backtest.map((b: any) => `${b.model} MAE ${Math.round(b.mae).toLocaleString()}`).join(' · ')}</div>)}
        {m.name === 'matcher' && <div className="text-xs">{x.evaluated_bank_lines} historical bank lines replayed: {x.correct} correct, {x.wrong} wrong, precision {pct(x.precision, 1)}. {x.note}</div>}
        {c.compared_with_production && <div className="text-xs text-ink-3">Compared with production v{c.compared_with_production.version} at training time.</div>}
      </div>
    </div>
  );
}

function Monitoring() {
  const q = useQuery({ queryKey: ['ai-monitoring'], queryFn: () => get('/v1/ai/monitoring') });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const { totals, drift } = q.data;
  const by = (kind: string) => Object.fromEntries(totals.filter((t: any) => t.kind === kind).map((t: any) => [t.outcome, t.n]));
  const cat = by('categorisation'), an = by('anomaly'), rec = by('reconciliation');
  const rate = (a = 0, b = 0) => (a + b ? pct(a / (a + b), 1) : '—');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Card title="Categoriser — live accuracy"><div className="num text-2xl font-semibold">{rate(cat.accepted, (cat.corrected ?? 0) + (cat.rejected ?? 0))}</div><div className="text-xs text-ink-3">accepted {cat.accepted ?? 0} · corrected {cat.corrected ?? 0} · rejected {cat.rejected ?? 0} · auto-applied {cat.auto_applied ?? 0} · pending {cat.pending ?? 0}</div></Card>
        <Card title="Anomaly — alert precision"><div className="num text-2xl font-semibold">{rate(an.accepted, an.rejected)}</div><div className="text-xs text-ink-3">confirmed {an.accepted ?? 0} · false positives {an.rejected ?? 0} · open {an.pending ?? 0}</div></Card>
        <Card title="Matcher — proposal acceptance"><div className="num text-2xl font-semibold">{rate(rec.accepted, rec.rejected)}</div><div className="text-xs text-ink-3">confirmed {rec.accepted ?? 0} · rejected {rec.rejected ?? 0} · open {rec.pending ?? 0}</div></Card>
      </div>
      <Card title={`Data drift — ${drift.feature} (population stability index)`}>
        {drift.psi === null || drift.psi === undefined ? <div className="text-sm text-ink-3">{drift.note ?? 'Not enough data.'}</div> : (
          <div className="flex flex-wrap items-start gap-6">
            <div><div className="num text-3xl font-semibold">{drift.psi}</div><Badge tone={drift.status === 'stable' ? 'green' : drift.status === 'monitor' ? 'amber' : 'red'}>{drift.status}</Badge>
              <div className="mt-1 text-xs text-ink-3">&lt; 0.1 stable · 0.1–0.25 monitor · &gt; 0.25 retrain<br />reference {drift.reference_n} bills · last 90 days {drift.current_n}</div></div>
            <div className="flex h-28 flex-1 items-end gap-1" role="img" aria-label="Share of bills per amount decile: reference vs current">
              {drift.bins.map((b: any, i: number) => (
                <div key={i} className="flex flex-1 items-end justify-center gap-0.5" title={`decile ${i + 1}: reference ${pct(b.expected, 1)}, current ${pct(b.actual, 1)}`}>
                  <div className="w-1/2 rounded-t bg-[#2a78d6]" style={{ height: `${b.expected * 400}%`, maxHeight: '100%' }} />
                  <div className="w-1/2 rounded-t bg-[#eb6834]" style={{ height: `${b.actual * 400}%`, maxHeight: '100%' }} />
                </div>
              ))}
            </div>
            <div className="text-xs text-ink-2"><span className="mr-1 inline-block h-2 w-2 bg-[#2a78d6]" />reference (training window)<br /><span className="mr-1 inline-block h-2 w-2 bg-[#eb6834]" />last 90 days</div>
          </div>
        )}
      </Card>
    </div>
  );
}

function Decisions() {
  const [f, setF] = useState({ kind: '', outcome: '' });
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['ai-decisions', f, page], queryFn: () => get(`/v1/ai/decisions${qs({ ...f, page, pageSize: 50 })}`) });
  return (
    <>
      <div className="mb-3 flex gap-2">
        <select className="input max-w-48" value={f.kind} onChange={(e) => { setF({ ...f, kind: e.target.value }); setPage(1); }}><option value="">All kinds</option>{['categorisation', 'anomaly', 'reconciliation', 'forecast'].map((k) => <option key={k}>{k}</option>)}</select>
        <select className="input max-w-48" value={f.outcome} onChange={(e) => { setF({ ...f, outcome: e.target.value }); setPage(1); }}><option value="">All outcomes</option>{['pending', 'accepted', 'corrected', 'rejected', 'auto_applied', 'info', 'superseded'].map((k) => <option key={k}>{k}</option>)}</select>
      </div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : (
          <>
            <table className="w-full min-w-[900px]"><thead><tr><th className="th">#</th><th className="th">When</th><th className="th">Kind</th><th className="th">Target</th><th className="th">Model</th><th className="th">Predicted</th><th className="th text-right">Score</th><th className="th">Outcome</th><th className="th">Reviewer</th></tr></thead>
              <tbody>{q.data.rows.map((r: any) => (
                <tr key={r.pred_id}><td className="td text-ink-3">{r.pred_id}</td><td className="td whitespace-nowrap text-xs">{dateTime(r.created_at)}</td><td className="td">{r.kind}</td>
                  <td className="td text-xs">{r.target_type} #{r.target_id}</td><td className="td text-xs">{r.model_name ? `${r.model_name} v${r.model_version}` : 'legacy'}</td>
                  <td className="td text-xs">{r.label}{r.final_label && r.final_label !== r.label && <> → <b>{r.final_label}</b></>}</td><td className="td num text-right">{r.score !== null ? Number(r.score).toFixed(2) : ''}</td>
                  <td className="td"><StatusBadge status={r.outcome} /></td><td className="td text-xs">{r.reviewed_by_name ?? ''}</td></tr>))}
              </tbody></table>
            <Pager page={page} pageSize={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </div>
    </>
  );
}

function Settings() {
  const { can } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['ai-settings'], queryFn: () => get('/v1/ai/settings') });
  const [s, setS] = useState<any>(null);
  useEffect(() => { if (q.data) setS(q.data); }, [q.data]);
  const m = useMutation({ mutationFn: () => put('/v1/ai/settings', { categoriserAutoApplyThreshold: Number(s.categoriserAutoApplyThreshold), autoApplyEnabled: s.autoApplyEnabled, anomalyAlertThreshold: Number(s.anomalyAlertThreshold), reconMinScore: Number(s.reconMinScore) }),
    onSuccess: () => { toast.ok('Thresholds saved (audited)'); qc.invalidateQueries({ queryKey: ['ai-settings'] }); }, onError: toast.err });
  if (!s) return <Spinner />;
  const ro = !can('ai.model.manage');
  return (
    <Card title="Confidence routing and alert thresholds (per tenant, NFR-07)">
      <div className="grid max-w-2xl grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="col-span-full flex items-center gap-2 text-sm"><input type="checkbox" disabled={ro} checked={s.autoApplyEnabled} onChange={(e) => setS({ ...s, autoApplyEnabled: e.target.checked })} /> Auto-apply high-confidence account suggestions to drafts (opt-in; still reversible and logged)</label>
        <Field label="Auto-apply threshold" hint="Pick from the coverage–accuracy curve of the categoriser"><input type="number" step="0.01" min="0.5" max="0.999" className="input" disabled={ro} value={s.categoriserAutoApplyThreshold} onChange={(e) => setS({ ...s, categoriserAutoApplyThreshold: e.target.value })} /></Field>
        <Field label="Anomaly alert threshold" hint="Risk at or above this creates a review alert"><input type="number" step="0.01" min="0.5" max="0.999" className="input" disabled={ro} value={s.anomalyAlertThreshold} onChange={(e) => setS({ ...s, anomalyAlertThreshold: e.target.value })} /></Field>
        <Field label="Reconciliation minimum score" hint="Thesis default 0.62"><input type="number" step="0.01" min="0.4" max="0.95" className="input" disabled={ro} value={s.reconMinScore} onChange={(e) => setS({ ...s, reconMinScore: e.target.value })} /></Field>
      </div>
      {!ro && <button className="btn-primary mt-4" disabled={m.isPending} onClick={() => m.mutate()}>Save thresholds</button>}
    </Card>
  );
}
