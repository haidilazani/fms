'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, FileUp, Paperclip, Plus, Sparkles, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { del, get, post, put, qs, upload } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, dateTime, money, num, titleCase, today } from '@/lib/format';
import { Reasons, SuggestionChips } from './ai-bits';
import { AccountSelect, TaxSelect, useBankAccounts, useContacts, useTaxCodes } from './pickers';
import { ActionButton, Badge, Card, cx, Empty, ErrorBox, Field, Modal, Note, PageHeader, Pager, RiskBadge, Spinner, StatusBadge, useToast } from './ui';

export type Dir = 'AP' | 'AR';
const CFG = {
  AP: { base: '/payables', api: '/v1/bills', noun: 'bill', Noun: 'Bill', title: 'Payables', contact: 'vendor', create: 'ap.bill.create', accountTypes: ['X', 'A'], tax: 'purchases' as const },
  AR: { base: '/receivables', api: '/v1/invoices', noun: 'invoice', Noun: 'Invoice', title: 'Receivables', contact: 'customer', create: 'ar.invoice.create', accountTypes: ['R'], tax: 'sales' as const },
};
const STATUSES = ['', 'draft', 'pending_approval', 'approved', 'posted', 'paid', 'rejected', 'void'];

// ================================================================================ list
export function DocList({ dir }: { dir: Dir }) {
  const c = CFG[dir];
  const { can } = useAuth();
  const sp = useSearchParams();
  const router = useRouter();
  const status = sp.get('status') ?? '';
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['docs', dir, status, search, page], queryFn: () => get(`${c.api}${qs({ status, search, page, pageSize: 50 })}`) });
  const counts = q.data?.counts ?? {};
  return (
    <>
      <PageHeader title={c.title} subtitle={dir === 'AP' ? 'Supplier bills: capture → approval → posting → payment (thesis Figure 5.4)' : 'Customer invoices, credit notes and e-invoicing'}
        actions={can(c.create) && <Link href={`${c.base}/new`} className="btn-primary"><Plus size={15} /> New {c.noun}</Link>} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1">
          {STATUSES.map((s) => (
            <button key={s || 'all'} onClick={() => { setPage(1); router.replace(`${c.base}${s ? `?status=${s}` : ''}`); }}
              className={cx('rounded-full border px-3 py-1 text-xs', status === s ? 'border-navy bg-navy text-white' : 'border-line bg-surface text-ink-2 hover:bg-canvas')}>
              {s ? titleCase(s) : 'All'}{s && counts[s] ? <span className="ml-1 opacity-70">{counts[s]}</span> : null}
            </button>
          ))}
        </div>
        <input className="input ml-auto max-w-xs" placeholder={`Search number, reference, ${c.contact}…`} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
      </div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : (
          <>
            <table className="w-full min-w-[860px]">
              <thead><tr>
                <th className="th">Number</th><th className="th">{titleCase(c.contact)}</th><th className="th">Issued</th><th className="th">Due</th>
                <th className="th text-right">Total</th><th className="th text-right">Balance</th><th className="th">Status</th><th className="th">{dir === 'AP' ? 'AI risk' : 'e-Invoice'}</th>
              </tr></thead>
              <tbody>
                {q.data.rows.map((r: any) => (
                  <tr key={r.invoice_id} className="cursor-pointer hover:bg-canvas/60" onClick={() => router.push(`${c.base}/${r.invoice_id}`)}>
                    <td className="td font-medium text-navy">{r.number}{r.kind === 'credit_note' && <Badge tone="blue">Credit note</Badge>}<div className="text-[11px] font-normal text-ink-3">{r.reference}</div></td>
                    <td className="td">{r.contact_name}</td>
                    <td className="td whitespace-nowrap">{date(r.issue_date)}</td>
                    <td className="td whitespace-nowrap">{date(r.due_date)}{r.days_overdue > 0 && <div className="text-[11px] text-red">{r.days_overdue} days overdue</div>}</td>
                    <td className="td num text-right whitespace-nowrap">{money(r.total, r.currency)}</td>
                    <td className="td num text-right whitespace-nowrap">{['posted', 'paid'].includes(r.status) ? money(r.balance_due, r.currency) : '—'}</td>
                    <td className="td"><StatusBadge status={r.status} /></td>
                    <td className="td">{dir === 'AP' ? (r.anomaly ? <RiskBadge risk={r.anomaly.risk} /> : null) : r.einvoice_status ? <StatusBadge status={r.einvoice_status} /> : ['posted', 'paid'].includes(r.status) ? <span className="text-[11px] text-ink-3">Not submitted</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!q.data.rows.length && <Empty>No {c.noun}s match.</Empty>}
            <Pager page={page} pageSize={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </div>
    </>
  );
}

// ================================================================================ form
interface Line { description: string; accountId: number | null; taxCodeId: number | null; qty: string; unitPrice: string; suggestion?: any }

export function DocForm({ dir, id }: { dir: Dir; id?: number }) {
  const c = CFG[dir];
  const router = useRouter();
  const toast = useToast();
  const qc = useQueryClient();
  const { data: contacts = [] } = useContacts(c.contact);
  const { data: taxCodes = [] } = useTaxCodes();
  const existing = useQuery({ queryKey: ['doc', dir, id], queryFn: () => get(`${c.api}/${id}`), enabled: !!id });
  const [h, setH] = useState({ contactId: 0, issueDate: today(), dueDate: '', reference: '', currency: 'MYR', notes: '' });
  const [lines, setLines] = useState<Line[]>([{ description: '', accountId: null, taxCodeId: null, qty: '1', unitPrice: '' }]);
  const [documentId, setDocumentId] = useState<number | null>(null);
  const [extraction, setExtraction] = useState<any>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = existing.data;
    if (!d) return;
    setH({ contactId: d.contact_id, issueDate: d.issue_date, dueDate: d.due_date, reference: d.reference ?? '', currency: d.currency, notes: d.notes ?? '' });
    setLines(d.lines.map((l: any) => ({ description: l.description, accountId: l.account_id, taxCodeId: l.tax_code_id, qty: String(Number(l.qty)), unitPrice: String(Number(l.unit_price)) })));
  }, [existing.data]);

  const contact = contacts.find((x: any) => x.contact_id === h.contactId);
  const onContact = (cid: number) => {
    const ct = contacts.find((x: any) => x.contact_id === cid);
    setH((s) => ({ ...s, contactId: cid, currency: ct?.currency ?? s.currency }));
    if (ct) setLines((ls) => ls.map((l) => ({ ...l, accountId: l.accountId ?? ct.default_account_id, taxCodeId: l.taxCodeId ?? ct.default_tax_code_id })));
  };
  const totals = useMemo(() => {
    let sub = 0, tax = 0;
    for (const l of lines) {
      const amt = Math.round(Number(l.qty || 0) * Number(l.unitPrice || 0) * 100) / 100;
      const rate = Number(taxCodes.find((t: any) => t.tax_code_id === l.taxCodeId)?.rate ?? 0);
      sub += amt; tax += Math.round(amt * rate) / 100;
    }
    return { sub, tax, total: sub + tax };
  }, [lines, taxCodes]);
  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));

  const suggest = async () => {
    const items = lines.map((l, i) => ({ id: i, text: `${contact?.name ?? ''} ${l.description}`.trim() })).filter((x) => x.text.length > 2);
    if (!items.length) return;
    try {
      const r = await post('/v1/ai/suggest', { items });
      if (!r.available) { toast.err(r.reason); return; }
      setLines((ls) => ls.map((l, i) => {
        const p = r.predictions.find((x: any) => x.targetId === i);
        return p ? { ...l, suggestion: p } : l;
      }));
    } catch (e) { toast.err(e); }
  };

  const onUpload = async (file: File) => {
    setBusy(true); setError(null);
    try {
      const r = await upload('/v1/documents', file);
      setDocumentId(r.docId); setExtraction(r);
      const f = r.extraction?.fields ?? {};
      if (r.contact) onContact(r.contact.contact_id);
      setH((s) => ({ ...s, reference: f.invoice_number?.value ?? s.reference, issueDate: f.issue_date?.value ?? s.issueDate, dueDate: f.due_date?.value ?? s.dueDate, currency: f.currency?.value ?? s.currency }));
      if (r.lines?.length) {
        setLines(r.lines.map((l: any, i: number) => {
          const p = r.suggestions?.predictions?.find((x: any) => x.targetId === r.docId * 1000 + i);
          return { description: l.description, qty: String(l.qty ?? 1), unitPrice: String(l.unit_price ?? l.amount ?? ''), accountId: p?.top?.[0]?.accountId ?? r.contact?.default_account_id ?? null,
                   taxCodeId: r.contact?.default_tax_code_id ?? null, suggestion: p };
        }));
      }
      toast.ok(r.extraction?.status === 'done' ? 'Fields extracted — please review the highlighted values' : 'Document stored; enter the fields manually');
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true); setError(null);
    try {
      const body = { contactId: h.contactId, issueDate: h.issueDate, dueDate: h.dueDate || null, reference: h.reference || null, currency: h.currency, notes: h.notes || null,
        documentId, lines: lines.filter((l) => l.description).map((l) => ({ description: l.description, accountId: l.accountId, taxCodeId: l.taxCodeId, qty: l.qty || '1', unitPrice: l.unitPrice || '0' })) };
      const r = id ? await put(`${c.api}/${id}`, body) : await post(`${c.api}`, body);
      await qc.invalidateQueries({ queryKey: ['docs', dir] });
      await qc.invalidateQueries({ queryKey: ['doc', dir] });
      toast.ok(`${c.Noun} saved as draft`);
      router.push(`${c.base}/${id ?? r.invoiceId}`);
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  const f = extraction?.extraction?.fields ?? {};
  const conf = (k: string) => f[k] && f[k].confidence < 0.8 ? 'border-amber bg-amber-soft/40' : '';

  return (
    <>
      <PageHeader back={c.base} title={id ? `Edit ${existing.data?.number ?? c.noun}` : `New ${c.noun}`}
        actions={<><button className="btn-ghost" onClick={() => router.back()}>Cancel</button><button className="btn-primary" disabled={busy || !h.contactId} onClick={save}>Save draft</button></>} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-4">
          <Card title="Details">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label={titleCase(c.contact)} className="lg:col-span-2">
                <select className={cx('input', conf('supplier_name'))} value={h.contactId || ''} onChange={(e) => onContact(Number(e.target.value))}>
                  <option value="">Select…</option>
                  {contacts.filter((x: any) => x.is_active).map((x: any) => <option key={x.contact_id} value={x.contact_id}>{x.name}</option>)}
                </select>
              </Field>
              <Field label={dir === 'AP' ? "Supplier's invoice no." : 'Customer PO / reference'}><input className={cx('input', conf('invoice_number'))} value={h.reference} onChange={(e) => setH({ ...h, reference: e.target.value })} /></Field>
              <Field label="Issue date"><input type="date" className={cx('input', conf('issue_date'))} value={h.issueDate} onChange={(e) => setH({ ...h, issueDate: e.target.value })} /></Field>
              <Field label="Due date" hint={contact ? `Default: ${contact.payment_terms_days} days` : undefined}><input type="date" className={cx('input', conf('due_date'))} value={h.dueDate} onChange={(e) => setH({ ...h, dueDate: e.target.value })} /></Field>
              <Field label="Currency"><select className="input" value={h.currency} onChange={(e) => setH({ ...h, currency: e.target.value })}>{['MYR', 'USD', 'SGD'].map((x) => <option key={x}>{x}</option>)}</select></Field>
            </div>
          </Card>
          <Card title="Lines" pad={false} actions={dir === 'AP' && <button className="btn-ghost btn-sm" onClick={suggest}><Sparkles size={13} /> Suggest accounts</button>}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] table-fixed">
                <thead><tr><th className="th">Description</th><th className="th w-60">Account</th><th className="th w-36">Tax</th><th className="th w-20">Qty</th><th className="th w-32">Unit price</th><th className="th w-28 text-right">Amount</th><th className="th w-8" /></tr></thead>
                <tbody>
                  {lines.map((l, i) => (
                    <Fragment key={i}>
                      <tr>
                        <td className={cx('td', l.suggestion && 'border-b-0')}><input className="input" value={l.description} onChange={(e) => setLine(i, { description: e.target.value, suggestion: undefined })} placeholder="What was bought / sold" /></td>
                        <td className={cx('td', l.suggestion && 'border-b-0')}><AccountSelect value={l.accountId} onChange={(v) => setLine(i, { accountId: v })} types={c.accountTypes} /></td>
                        <td className={cx('td', l.suggestion && 'border-b-0')}><TaxSelect value={l.taxCodeId} onChange={(v) => setLine(i, { taxCodeId: v })} appliesTo={c.tax} /></td>
                        <td className={cx('td', l.suggestion && 'border-b-0')}><input className="input num" inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></td>
                        <td className={cx('td', l.suggestion && 'border-b-0')}><input className={cx('input num', conf('subtotal'))} inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} /></td>
                        <td className={cx('td num text-right pt-4', l.suggestion && 'border-b-0')}>{num(Number(l.qty || 0) * Number(l.unitPrice || 0))}</td>
                        <td className={cx('td pt-3', l.suggestion && 'border-b-0')}><button className="text-ink-3 hover:text-red" aria-label="Remove line" onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))} disabled={lines.length === 1}><Trash2 size={15} /></button></td>
                      </tr>
                      {l.suggestion && (
                        <tr><td className="td pt-0" colSpan={7}>
                          <div className="flex flex-wrap items-start gap-x-4 gap-y-1 rounded-lg bg-teal-soft/50 px-2 py-1.5">
                            <SuggestionChips top={l.suggestion.top} selected={l.accountId} onPick={(a) => setLine(i, { accountId: a })} />
                            <Reasons reasons={l.suggestion.reasons} />
                          </div>
                        </td></tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-start justify-between gap-4 p-4">
              <button className="btn-ghost btn-sm" onClick={() => setLines((ls) => [...ls, { description: '', accountId: contact?.default_account_id ?? null, taxCodeId: contact?.default_tax_code_id ?? null, qty: '1', unitPrice: '' }])}><Plus size={13} /> Add line</button>
              <dl className="num grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
                <dt className="text-ink-2">Subtotal</dt><dd className="text-right">{money(totals.sub, h.currency)}</dd>
                <dt className="text-ink-2">Tax</dt><dd className="text-right">{money(totals.tax, h.currency)}</dd>
                <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{money(totals.total, h.currency)}</dd>
              </dl>
            </div>
          </Card>
          <Field label="Notes"><textarea className="input h-20 py-2" value={h.notes} onChange={(e) => setH({ ...h, notes: e.target.value })} /></Field>
          <ErrorBox error={error} />
        </div>
        <div className="space-y-4">
          {dir === 'AP' && !id && (
            <Card title="Capture from document">
              <label className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed border-line px-3 py-6 text-center text-sm text-ink-2 hover:bg-canvas">
                <FileUp size={22} className="text-teal" />
                <span>Upload the supplier&apos;s PDF invoice</span>
                <span className="text-[11px] text-ink-3">Fields are extracted with a confidence score; low-confidence fields are highlighted for review.</span>
                <input type="file" accept="application/pdf,text/plain,image/png,image/jpeg" className="hidden" onChange={(e) => e.target.files?.[0] && onUpload(e.target.files[0])} />
              </label>
              {extraction && (
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center gap-1.5 font-medium"><Paperclip size={13} /> {extraction.filename}</div>
                  {extraction.extraction?.status !== 'done' ? <Note tone="warn">{extraction.extraction?.reason ?? 'No fields extracted'}</Note> : (
                    <>
                      <table className="w-full">
                        <tbody>{Object.entries(f).map(([k, v]: any) => (
                          <tr key={k}><td className="py-0.5 pr-2 text-ink-3">{titleCase(k)}</td><td className="py-0.5">{v.value ?? '—'}</td>
                            <td className="py-0.5 text-right"><Badge tone={v.confidence >= 0.8 ? 'green' : v.confidence > 0 ? 'amber' : 'neutral'}>{Math.round(v.confidence * 100)}%</Badge></td></tr>))}
                        </tbody>
                      </table>
                      {extraction.extraction.checks?.map((ch: any, i: number) => <div key={i} className={ch.ok ? 'text-green' : 'text-red'}>{ch.ok ? '✓' : '✗'} {ch.check} ({ch.detail})</div>)}
                      {extraction.contact ? <div className="text-ink-2">Supplier matched by {extraction.contact.matched_by}: <b>{extraction.contact.name}</b></div> : <div className="text-amber">Supplier not found in contacts — select or create it.</div>}
                    </>
                  )}
                </div>
              )}
            </Card>
          )}
          <Note>Saving creates a <b>draft</b>. Nothing reaches the ledger until the {c.noun} is submitted, approved by someone else (segregation of duties) and posted.</Note>
        </div>
      </div>
    </>
  );
}

// ================================================================================ detail
export function DocDetail({ dir, id }: { dir: Dir; id: number }) {
  const c = CFG[dir];
  const router = useRouter();
  const toast = useToast();
  const qc = useQueryClient();
  const { can, me } = useAuth();
  const q = useQuery({ queryKey: ['doc', dir, id], queryFn: () => get(`${c.api}/${id}`) });
  const [modal, setModal] = useState<null | 'reject' | 'pay' | 'void' | 'approve' | 'post'>(null);
  const [error, setError] = useState<unknown>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['doc', dir, id] }); qc.invalidateQueries({ queryKey: ['docs', dir] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); };
  const act = useMutation({
    mutationFn: ({ path, body, method }: { path: string; body?: any; method?: string }) => (method === 'DELETE' ? del(`${c.api}/${id}`) : post(`${c.api}/${id}/${path}`, body ?? {})),
    onSuccess: (r: any, v) => {
      setModal(null); setError(null);
      if (v.method === 'DELETE') { toast.ok('Draft deleted'); router.push(c.base); return; }
      if (v.path === 'submit' && r?.anomaly?.alert) toast.err(`Submitted — the anomaly detector flagged this ${c.noun} (risk ${Math.round(r.anomaly.risk * 100)}%)`);
      else toast.ok(`${titleCase(v.path)} done`);
      refresh();
    },
    onError: (e: any) => {
      if (e?.body?.code === 'RISK_ACK_REQUIRED') { setModal('approve'); return; }
      setError(e); toast.err(e);
    },
  });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data, A = d.actions ?? {};
  const busy = act.isPending;

  return (
    <>
      <PageHeader back={c.base}
        title={<span className="flex flex-wrap items-center gap-2">{d.kind === 'credit_note' ? 'Credit note' : c.Noun} {d.number} <StatusBadge status={d.status} />{d.einvoice_status && <Badge tone="green">e-Invoice {d.einvoice_status}</Badge>}</span>}
        subtitle={<>{d.contact_name}{d.reference && ` · ref ${d.reference}`} · issued {date(d.issue_date)} · due {date(d.due_date)}</>}
        actions={<>
          {A.edit?.allowed && <Link className="btn-ghost" href={`${c.base}/${id}/edit`}>Edit</Link>}
          {d.status === 'draft' && A.edit?.allowed && <button className="btn-ghost" onClick={() => confirm('Delete this draft?') && act.mutate({ path: 'delete', method: 'DELETE' })}>Delete</button>}
          {dir === 'AP' && ['draft', 'rejected'].includes(d.status) && can('ap.bill.create', 'ai.review') && <button className="btn-ghost" disabled={busy} onClick={() => act.mutate({ path: 'suggest' })}><Sparkles size={14} /> Suggest accounts</button>}
          <ActionButton action={A.submit} busy={busy} onClick={() => act.mutate({ path: 'submit' })}>Submit for approval</ActionButton>
          {d.status === 'pending_approval' && [d.submitted_by, d.created_by].includes(me?.userId) && <button className="btn-ghost" disabled={busy} onClick={() => act.mutate({ path: 'recall' })}>Recall</button>}
          <ActionButton action={A.reject} variant="btn-danger" onClick={() => setModal('reject')}>Reject</ActionButton>
          <ActionButton action={A.approve} busy={busy} variant="btn-teal" onClick={() => (d.anomaly?.outcome === 'pending' ? setModal('approve') : act.mutate({ path: 'approve' }))}>Approve</ActionButton>
          <ActionButton action={A.post} busy={busy} onClick={() => setModal('post')}>Post to ledger</ActionButton>
          <ActionButton action={A.pay} variant="btn-teal" onClick={() => setModal('pay')}>{dir === 'AP' ? 'Record payment' : 'Record receipt'}</ActionButton>
          <ActionButton action={A.void} variant="btn-danger" onClick={() => setModal('void')}>Void</ActionButton>
        </>} />
      <ErrorBox error={error} />

      {d.anomaly && d.anomaly.label === 'anomaly' && (
        <div className={cx('mb-4 rounded-xl border p-4', d.anomaly.outcome === 'pending' ? 'border-red/30 bg-red-soft' : 'border-line bg-surface')}>
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-red"><AlertTriangle size={16} /> Anomaly detector flagged this bill <RiskBadge risk={d.anomaly.score} />
            <span className="text-xs font-normal text-ink-3">model v{d.anomaly.explanation?.model?.version} · {d.anomaly.explanation?.stage} stage · {d.anomaly.outcome === 'pending' ? 'awaiting review' : `${d.anomaly.outcome} by ${d.anomaly.reviewed_by_name ?? 'reviewer'}`}</span></div>
          <Reasons reasons={d.anomaly.explanation?.reasons} />
          <p className="mt-2 text-[11px] text-ink-3">AI output is advisory: approving requires an explicit acknowledgement, which is logged as reviewer feedback.</p>
        </div>
      )}
      {d.status === 'rejected' && <div className="mb-4"><Note tone="warn">Rejected: {d.reject_reason}</Note></div>}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-4">
          <Card title="Lines" pad={false}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead><tr><th className="th">Description</th><th className="th">Account</th><th className="th">Tax</th><th className="th text-right">Qty</th><th className="th text-right">Unit price</th><th className="th text-right">Amount</th></tr></thead>
                <tbody>
                  {d.lines.map((l: any) => (
                    <tr key={l.line_id}>
                      <td className="td">{l.description}
                        {l.suggestion && l.suggestion.outcome !== 'superseded' && (
                          <div className="mt-1">
                            <SuggestionChips top={l.suggestion.top_k} selected={l.account_id} onPick={['draft', 'rejected'].includes(d.status) && can('ai.review') ? (a) => {
                              post(`/v1/ai/predictions/${l.suggestion.pred_id}/feedback`, a === Number(l.suggestion.top_k[0].accountId) ? { action: 'accept' } : { action: 'correct', label: String(a) })
                                .then(() => { toast.ok('Account applied; feedback recorded for retraining'); refresh(); }).catch(toast.err);
                            } : undefined} />
                            <div className="text-[10px] text-ink-3">AI suggestion · {titleCase(l.suggestion.outcome)}</div>
                          </div>
                        )}
                      </td>
                      <td className="td">{l.account_code ? `${l.account_code} · ${l.account_name}` : <span className="text-amber">Not set</span>}</td>
                      <td className="td">{l.tax_code ?? '—'}</td>
                      <td className="td num text-right">{Number(l.qty)}</td>
                      <td className="td num text-right">{num(l.unit_price)}</td>
                      <td className="td num text-right">{num(l.amount)}{Number(l.tax_amount) > 0 && <div className="text-[11px] text-ink-3">+ tax {num(l.tax_amount)}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex justify-end p-4">
              <dl className="num grid grid-cols-2 gap-x-8 gap-y-1 text-sm">
                <dt className="text-ink-2">Subtotal</dt><dd className="text-right">{money(d.subtotal, d.currency)}</dd>
                <dt className="text-ink-2">Tax</dt><dd className="text-right">{money(d.tax_total, d.currency)}</dd>
                <dt className="font-semibold">Total</dt><dd className="text-right font-semibold">{money(d.total, d.currency)}</dd>
                {d.currency !== 'MYR' && <><dt className="text-ink-3">In MYR @ {Number(d.fx_rate)}</dt><dd className="text-right text-ink-3">{money(d.total_base)}</dd></>}
                {Number(d.amount_paid) > 0 && <><dt className="text-ink-2">Paid</dt><dd className="text-right">{money(d.amount_paid, d.currency)}</dd><dt className="font-semibold">Balance</dt><dd className="text-right font-semibold">{money(Number(d.total) - Number(d.amount_paid), d.currency)}</dd></>}
              </dl>
            </div>
          </Card>
          {d.payments.length > 0 && (
            <Card title="Payments" pad={false}>
              <table className="w-full"><thead><tr><th className="th">Date</th><th className="th">Bank</th><th className="th">Method</th><th className="th">Journal</th><th className="th">By</th><th className="th text-right">Amount</th></tr></thead>
                <tbody>{d.payments.map((p: any) => (
                  <tr key={p.payment_id}><td className="td">{date(p.paid_date)}</td><td className="td">{p.bank_name}</td><td className="td">{titleCase(p.method)}</td>
                    <td className="td"><Link className="text-navy hover:underline" href={`/ledger/journals/${p.entry_id}`}>{p.entry_no}</Link></td><td className="td">{p.created_by_name}</td>
                    <td className="td num text-right">{money(p.amount, d.currency)}{p.bank_txn_id && <div className="text-[11px] text-green">reconciled</div>}</td></tr>))}
                </tbody>
              </table>
            </Card>
          )}
          {dir === 'AR' && ['posted', 'paid'].includes(d.status) && <EInvoicePanel invoice={d} onDone={refresh} />}
        </div>
        <div className="space-y-4">
          <Card title="Ledger">
            {d.entry_id ? (
              <div className="space-y-1 text-sm">
                <div>Posted as <Link className="font-medium text-navy hover:underline" href={`/ledger/journals/${d.entry_id}`}>{d.entry_no}</Link></div>
                {d.void_entry_no && <div>Reversed by <Link className="font-medium text-navy hover:underline" href={`/ledger/journals/${d.void_entry_id}`}>{d.void_entry_no}</Link></div>}
              </div>
            ) : <div className="text-sm text-ink-3">Not posted yet.</div>}
          </Card>
          {d.documents.length > 0 && (
            <Card title="Documents">
              {d.documents.map((doc: any) => <a key={doc.doc_id} className="flex items-center gap-1.5 text-sm text-navy hover:underline" href={`/api/v1/documents/${doc.doc_id}/file`} target="_blank" rel="noreferrer"><Paperclip size={13} /> {doc.filename}</a>)}
            </Card>
          )}
          <Card title="Workflow and audit trail">
            <ol className="relative space-y-3 border-l border-line pl-4">
              {d.audit.map((a: any) => (
                <li key={a.seq} className="text-xs">
                  <span className="absolute -left-[5px] mt-1 h-2.5 w-2.5 rounded-full border-2 border-surface bg-teal" />
                  <div className="font-medium text-ink">{titleCase(a.action.split('.').at(-1))}</div>
                  <div className="text-ink-3">{a.full_name ?? 'System'} · {dateTime(a.created_at)} · #{a.seq}</div>
                  {a.after?.reason && <div className="text-ink-2">“{a.after.reason}”</div>}
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      <RejectModal open={modal === 'reject'} onClose={() => setModal(null)} busy={busy} onSubmit={(reason) => act.mutate({ path: 'reject', body: { reason } })} />
      <ApproveRiskModal open={modal === 'approve'} doc={d} onClose={() => setModal(null)} busy={busy} onSubmit={(note) => act.mutate({ path: 'approve', body: { acknowledgeRisk: true, note } })} />
      <PostModal open={modal === 'post'} onClose={() => setModal(null)} busy={busy} canOverride={can('gl.period.override')} onSubmit={(periodOverride) => act.mutate({ path: 'post', body: { periodOverride } })} />
      <PayModal open={modal === 'pay'} doc={d} dir={dir} onClose={() => setModal(null)} busy={busy} onSubmit={(body) => act.mutate({ path: 'payments', body })} />
      <VoidModal open={modal === 'void'} onClose={() => setModal(null)} busy={busy} onSubmit={(reason) => act.mutate({ path: 'void', body: { reason } })} />
    </>
  );
}

function RejectModal({ open, onClose, onSubmit, busy }: { open: boolean; onClose: () => void; onSubmit: (r: string) => void; busy: boolean }) {
  const [r, setR] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Reject" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-danger" disabled={busy || r.length < 3} onClick={() => onSubmit(r)}>Reject</button></>}>
      <Field label="Reason (sent back to the submitter)"><textarea className="input h-24 py-2" value={r} onChange={(e) => setR(e.target.value)} /></Field>
    </Modal>
  );
}

function ApproveRiskModal({ open, onClose, onSubmit, busy, doc }: { open: boolean; onClose: () => void; onSubmit: (note: string) => void; busy: boolean; doc: any }) {
  const [note, setNote] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Approve a flagged document"
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-teal" disabled={busy || note.length < 3} onClick={() => onSubmit(note)}>I have reviewed it — approve</button></>}>
      <div className="space-y-3 text-sm">
        <div className="flex items-center gap-2"><RiskBadge risk={doc.anomaly?.score} /> <span className="text-ink-2">Reasons given by the detector:</span></div>
        <Reasons reasons={doc.anomaly?.explanation?.reasons} />
        <Field label="Why is it legitimate? (recorded as reviewer feedback and in the audit log)"><textarea className="input h-20 py-2" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

function PostModal({ open, onClose, onSubmit, busy, canOverride }: { open: boolean; onClose: () => void; onSubmit: (o: boolean) => void; busy: boolean; canOverride: boolean }) {
  const [o, setO] = useState(false);
  return (
    <Modal open={open} onClose={onClose} title="Post to the general ledger" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={() => onSubmit(o)}>Post</button></>}>
      <p className="text-sm text-ink-2">A balanced journal entry is created by the database posting engine. Posted entries are immutable; corrections are made by voiding (reversal entry).</p>
      {canOverride && <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={o} onChange={(e) => setO(e.target.checked)} /> Post into a soft-closed period (period override)</label>}
    </Modal>
  );
}

function PayModal({ open, onClose, onSubmit, busy, doc, dir }: { open: boolean; onClose: () => void; onSubmit: (b: any) => void; busy: boolean; doc: any; dir: Dir }) {
  const { data: banks = [] } = useBankAccounts();
  const [f, setF] = useState({ date: today(), bankAccountId: 0, amount: '', method: 'bank_transfer', reference: '' });
  const outstanding = Number(doc.total) - Number(doc.amount_paid);
  useEffect(() => { if (banks.length && !f.bankAccountId) setF((s) => ({ ...s, bankAccountId: banks[0].bank_account_id })); }, [banks, f.bankAccountId]);
  return (
    <Modal open={open} onClose={onClose} title={dir === 'AP' ? 'Record payment' : 'Record receipt'}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-teal" disabled={busy || !f.bankAccountId} onClick={() => onSubmit({ ...f, amount: f.amount || undefined, reference: f.reference || null })}>Record</button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date"><input type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Bank account"><select className="input" value={f.bankAccountId} onChange={(e) => setF({ ...f, bankAccountId: Number(e.target.value) })}>{banks.map((b: any) => <option key={b.bank_account_id} value={b.bank_account_id}>{b.bank_name} ••{b.account_no_last4}</option>)}</select></Field>
        <Field label={`Amount (${doc.currency})`} hint={`Outstanding ${num(outstanding)}`}><input className="input num" placeholder={num(outstanding)} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Method"><select className="input" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{['bank_transfer', 'duitnow', 'fpx', 'giro', 'cheque', 'cash'].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}</select></Field>
        <Field label="Reference" className="col-span-2"><input className="input" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
      </div>
      {doc.currency !== 'MYR' && <div className="mt-3"><Note>Paid at the exchange rate of the payment date; the difference to the booking rate is posted as realised FX gain/loss.</Note></div>}
    </Modal>
  );
}

function VoidModal({ open, onClose, onSubmit, busy }: { open: boolean; onClose: () => void; onSubmit: (r: string) => void; busy: boolean }) {
  const [r, setR] = useState('');
  return (
    <Modal open={open} onClose={onClose} title="Void (reversal entry)" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-danger" disabled={busy || r.length < 3} onClick={() => onSubmit(r)}>Void</button></>}>
      <p className="mb-3 text-sm text-ink-2">The posted journal is not edited or deleted: a mirror (reversal) entry is posted and both remain in the ledger.</p>
      <Field label="Reason"><textarea className="input h-20 py-2" value={r} onChange={(e) => setR(e.target.value)} /></Field>
    </Modal>
  );
}

function EInvoicePanel({ invoice, onDone }: { invoice: any; onDone: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const [v, setV] = useState<any>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const latest = invoice.einvoice?.find((s: any) => s.status === 'valid');
  const link = latest ? `https://preprod.myinvois.hasil.gov.my/${latest.document_uuid}/share/${latest.long_id}` : invoice.einvoice_uuid ? `https://preprod.myinvois.hasil.gov.my/${invoice.einvoice_uuid}/share/${invoice.einvoice_long_id}` : null;
  useEffect(() => { if (link && invoice.einvoice_status === 'Valid') QRCode.toDataURL(link, { margin: 1, width: 132 }).then(setQr); }, [link, invoice.einvoice_status]);
  const validate = async () => { setBusy(true); try { setV(await post(`/v1/invoices/${invoice.invoice_id}/einvoice/validate`)); } catch (e) { toast.err(e); } finally { setBusy(false); } };
  const submit = async () => {
    setBusy(true);
    try { await post(`/v1/invoices/${invoice.invoice_id}/einvoice/submit`); toast.ok('E-invoice validated (sandbox simulator)'); onDone(); }
    catch (e: any) { if (e.body?.validation) setV(e.body.validation); toast.err(e); } finally { setBusy(false); }
  };
  return (
    <Card title="MyInvois e-invoice" actions={<Badge tone="amber">Sandbox simulator — nothing is sent to LHDN</Badge>}>
      {invoice.einvoice_status === 'Valid' ? (
        <div className="flex flex-wrap items-start gap-4">
          {qr && <img src={qr} alt="Validation QR code" className="h-[132px] w-[132px] rounded border border-line" />}
          <div className="space-y-1 text-sm">
            <div><span className="text-ink-3">UUID</span> <code className="text-xs">{invoice.einvoice_uuid}</code></div>
            <div><span className="text-ink-3">Validated</span> {dateTime(invoice.einvoice_validated_at)}</div>
            {link && <div className="break-all text-xs text-ink-3">{link}</div>}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-ink-2">Build the UBL 2.1 JSON payload and check it against the versioned MyInvois rule set before submitting.</p>
          <div className="flex gap-2">
            <button className="btn-ghost" disabled={busy} onClick={validate}>Validate</button>
            {can('einvoice.submit') && <button className="btn-teal" disabled={busy} onClick={submit}>Submit</button>}
          </div>
          {v && (
            <div className="space-y-2 text-xs">
              <div className="text-ink-3">{v.ruleSet} · {v.rulesChecked} rules</div>
              {v.errors?.map((e: any) => <div key={e.id} className="text-red">✗ {e.id}: {e.message}</div>)}
              {v.warnings?.map((e: any) => <div key={e.id} className="text-amber">! {e.id}: {e.message}</div>)}
              {!v.errors?.length && <div className="text-green">✓ No blocking errors</div>}
              {v.payload && <button className="text-navy hover:underline" onClick={() => setShowPayload(!showPayload)}>{showPayload ? 'Hide' : 'Show'} payload</button>}
              {showPayload && <pre className="max-h-72 overflow-auto rounded-lg bg-canvas p-2 text-[11px]">{JSON.stringify(v.payload, null, 2)}</pre>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
