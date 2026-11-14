'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { AccountSelect } from '@/components/pickers';
import { Guard } from '@/components/shell';
import { Badge, Card, Empty, ErrorBox, Field, Modal, Note, PageHeader, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { get, post, put, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, dateTime, money } from '@/lib/format';

export default function TaxPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<'einvoice' | 'codes'>('einvoice');
  return (
    <Guard perms={['tax.read', 'einvoice.submit']}>
      <PageHeader title="Tax & e-invoicing" subtitle="Malaysian SST codes and MyInvois e-invoices, validated by a versioned rule engine" />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'einvoice', label: 'e-Invoices' }, { key: 'codes', label: 'Tax codes' }]} />
      {tab === 'einvoice' ? <EInvoices canSubmit={can('einvoice.submit')} /> : <Codes />}
    </Guard>
  );
}

function EInvoices({ canSubmit }: { canSubmit: boolean }) {
  const subs = useQuery({ queryKey: ['einvoice-subs'], queryFn: () => get<any[]>('/v1/einvoice/submissions') });
  const pending = useQuery({ queryKey: ['einvoice-pending'], queryFn: () => get(`/v1/invoices${qs({ status: 'posted', pageSize: 200 })}`) });
  const rules = useQuery({ queryKey: ['einvoice-rules'], queryFn: () => get('/v1/einvoice/rules') });
  const notSubmitted = (pending.data?.rows ?? []).filter((r: any) => !r.einvoice_status);
  return (
    <div className="space-y-4">
      <Note tone="warn">Submissions go to a built-in <b>MyInvois sandbox simulator</b>: payloads are built and validated for real, but nothing is sent to LHDN. Production use needs LHDN API credentials and a client certificate.</Note>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_340px]">
        <Card title={`Issued invoices without an e-invoice (${notSubmitted.length})`} pad={false}>
          {pending.isLoading ? <Spinner /> : !notSubmitted.length ? <Empty>All issued invoices have validated e-invoices.</Empty> : (
            <table className="w-full"><thead><tr><th className="th">Invoice</th><th className="th">Customer</th><th className="th">Issued</th><th className="th text-right">Total</th><th className="th" /></tr></thead>
              <tbody>{notSubmitted.slice(0, 30).map((r: any) => (
                <tr key={r.invoice_id}><td className="td font-medium">{r.number}</td><td className="td">{r.contact_name}</td><td className="td">{date(r.issue_date)}</td><td className="td num text-right">{money(r.total)}</td>
                  <td className="td text-right"><Link className="btn-ghost btn-sm" href={`/receivables/${r.invoice_id}`}>{canSubmit ? 'Validate & submit' : 'Open'}</Link></td></tr>))}
              </tbody></table>
          )}
        </Card>
        <Card title="Rule set">
          {rules.data && <><div className="mb-2 text-xs text-ink-3">{rules.data.version}</div>
            <div className="flex flex-wrap gap-1">{rules.data.rules.map((r: any) => <Badge key={r.id} tone={r.severity === 'error' ? 'red' : 'amber'}>{r.id}</Badge>)}</div>
            <p className="mt-2 text-xs text-ink-2">Rules are data in a versioned set, so schema changes (gap G5) do not require changes to the invoicing module.</p></>}
        </Card>
      </div>
      <Card title="Submission log" pad={false}>
        {subs.isLoading ? <Spinner /> : !subs.data?.length ? <Empty>No submissions yet.</Empty> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]"><thead><tr><th className="th">When</th><th className="th">Invoice</th><th className="th">Buyer</th><th className="th">Status</th><th className="th">UUID</th><th className="th">Findings</th><th className="th">By</th></tr></thead>
              <tbody>{subs.data.map((s) => (
                <tr key={s.submission_id}><td className="td whitespace-nowrap">{dateTime(s.submitted_at)}</td><td className="td"><Link className="text-navy hover:underline" href={`/receivables/${s.invoice_id}`}>{s.number}</Link></td>
                  <td className="td">{s.buyer}</td><td className="td"><StatusBadge status={s.status} /></td><td className="td font-mono text-[11px]">{s.document_uuid ?? '—'}</td>
                  <td className="td text-xs">{s.errors ? <span className="text-red">{s.errors} errors </span> : null}{s.warnings ? <span className="text-amber">{s.warnings} warnings</span> : null}</td><td className="td">{s.submitted_by_name}</td></tr>))}
              </tbody></table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Codes() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['tax-codes'], queryFn: () => get<any[]>('/v1/tax-codes') });
  const [edit, setEdit] = useState<any>(null);
  const m = useMutation({
    mutationFn: () => { const { id, ...b } = edit; return id ? put(`/v1/tax-codes/${id}`, b) : post('/v1/tax-codes', b); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tax-codes'] }); toast.ok('Tax code saved'); setEdit(null); },
  });
  return (
    <>
      {can('tax.manage') && <div className="mb-3 flex justify-end"><button className="btn-ghost" onClick={() => setEdit({ code: '', name: '', rate: 0, appliesTo: 'sales', einvoiceTaxType: '02', accountId: null, isActive: true })}><Plus size={14} /> New tax code</button></div>}
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : (
          <table className="w-full"><thead><tr><th className="th">Code</th><th className="th">Name</th><th className="th text-right">Rate</th><th className="th">Applies to</th><th className="th">MyInvois type</th><th className="th">GL account</th><th className="th">Status</th></tr></thead>
            <tbody>{q.data!.map((t) => (
              <tr key={t.tax_code_id} className={can('tax.manage') ? 'cursor-pointer hover:bg-canvas/60' : ''} onClick={() => can('tax.manage') && setEdit({ id: t.tax_code_id, code: t.code, name: t.name, rate: Number(t.rate), appliesTo: t.applies_to, einvoiceTaxType: t.einvoice_tax_type, accountId: t.account_id, isActive: t.is_active })}>
                <td className="td font-medium">{t.code}</td><td className="td">{t.name}</td><td className="td num text-right">{Number(t.rate)}%</td><td className="td">{t.applies_to}</td><td className="td">{t.einvoice_tax_type}</td>
                <td className="td text-ink-2">{t.account_code ? `${t.account_code} ${t.account_name}` : 'line account'}</td><td className="td">{t.is_active ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</td></tr>))}
            </tbody></table>
        )}
      </div>
      {edit && (
        <Modal open onClose={() => setEdit(null)} title={edit.id ? 'Edit tax code' : 'New tax code'} footer={<><button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>Save</button></>}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code"><input className="input" value={edit.code} disabled={!!edit.id} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Rate %"><input type="number" className="input" value={edit.rate} onChange={(e) => setEdit({ ...edit, rate: Number(e.target.value) })} /></Field>
            <Field label="Name" className="col-span-2"><input className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
            <Field label="Applies to"><select className="input" value={edit.appliesTo} onChange={(e) => setEdit({ ...edit, appliesTo: e.target.value })}><option value="sales">Sales</option><option value="purchases">Purchases</option><option value="both">Both</option></select></Field>
            <Field label="MyInvois tax type"><select className="input" value={edit.einvoiceTaxType} onChange={(e) => setEdit({ ...edit, einvoiceTaxType: e.target.value })}>{[['01', 'Sales tax'], ['02', 'Service tax'], ['03', 'Tourism tax'], ['04', 'High-value goods'], ['05', 'Low-value goods'], ['06', 'Not applicable'], ['E', 'Exempt']].map(([k, v]) => <option key={k} value={k}>{k} – {v}</option>)}</select></Field>
            <Field label="Tax GL account" className="col-span-2"><AccountSelect value={edit.accountId} onChange={(v) => setEdit({ ...edit, accountId: v })} placeholder="Use the line's account" /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
          </div>
          <div className="mt-3"><ErrorBox error={m.error} /></div>
        </Modal>
      )}
    </>
  );
}
