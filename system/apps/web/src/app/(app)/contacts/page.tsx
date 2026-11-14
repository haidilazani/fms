'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { AccountSelect, TaxSelect } from '@/components/pickers';
import { Guard } from '@/components/shell';
import { Badge, ErrorBox, Field, Modal, PageHeader, Spinner, useToast } from '@/components/ui';
import { get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { money, titleCase } from '@/lib/format';

const blank = { type: 'vendor', name: '', taxId: '', brn: '', sstNo: '', email: '', phone: '', currency: 'MYR', paymentTermsDays: 30, defaultAccountId: null as number | null, defaultTaxCodeId: null as number | null, isActive: true };

export default function ContactsPage() {
  const { can } = useAuth();
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<any>(null);
  const q = useQuery({ queryKey: ['contacts-page', type, search], queryFn: () => get<any[]>(`/v1/contacts?${new URLSearchParams({ ...(type ? { type } : {}), ...(search ? { search } : {}) })}`) });
  return (
    <Guard perms={['contact.read', 'contact.manage']}>
      <PageHeader title="Contacts" subtitle="Customers and suppliers (vendor master). Changes are audited; vendor master and payments are segregated (SOD-S2)."
        actions={can('contact.manage') && <button className="btn-primary" onClick={() => setEdit({ ...blank })}><Plus size={15} /> New contact</button>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <select className="input max-w-40" value={type} onChange={(e) => setType(e.target.value)}><option value="">All</option><option value="customer">Customers</option><option value="vendor">Suppliers</option></select>
        <input className="input max-w-xs" placeholder="Search name…" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : (
          <table className="w-full min-w-[820px]">
            <thead><tr><th className="th">Name</th><th className="th">Type</th><th className="th">TIN</th><th className="th">Terms</th><th className="th">Default account</th><th className="th text-right">Receivable</th><th className="th text-right">Payable</th></tr></thead>
            <tbody>{q.data!.map((c) => (
              <tr key={c.contact_id} className={can('contact.manage') ? 'cursor-pointer hover:bg-canvas/60' : ''} onClick={() => can('contact.manage') && setEdit({
                id: c.contact_id, type: c.type, name: c.name, taxId: c.tax_id ?? '', brn: c.brn ?? '', sstNo: c.sst_no ?? '', email: c.email ?? '', phone: c.phone ?? '', currency: c.currency,
                paymentTermsDays: c.payment_terms_days, defaultAccountId: c.default_account_id, defaultTaxCodeId: c.default_tax_code_id, isActive: c.is_active })}>
                <td className="td font-medium">{c.name}{!c.is_active && <Badge>Inactive</Badge>}<div className="text-[11px] font-normal text-ink-3">{c.email}</div></td>
                <td className="td">{titleCase(c.type)}</td><td className="td text-ink-2">{c.tax_id}</td><td className="td">{c.payment_terms_days} days</td>
                <td className="td text-ink-2">{c.default_account_code ? `${c.default_account_code} ${c.default_account_name}` : ''}</td>
                <td className="td num text-right">{Number(c.receivable) ? money(c.receivable) : ''}</td><td className="td num text-right">{Number(c.payable) ? money(c.payable) : ''}</td>
              </tr>))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <ContactModal value={edit} onClose={() => setEdit(null)} />}
    </Guard>
  );
}

function ContactModal({ value, onClose }: { value: any; onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [f, setF] = useState(value);
  const m = useMutation({
    mutationFn: () => { const { id, ...b } = f; return id ? put(`/v1/contacts/${id}`, b) : post('/v1/contacts', b); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['contacts-page'] }); qc.invalidateQueries({ queryKey: ['contacts'] }); toast.ok('Contact saved'); onClose(); },
  });
  const s = (k: string, v: any) => setF({ ...f, [k]: v });
  return (
    <Modal open onClose={onClose} wide title={f.id ? 'Edit contact' : 'New contact'} footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={m.isPending || !f.name} onClick={() => m.mutate()}>Save</button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2"><input className="input" value={f.name} onChange={(e) => s('name', e.target.value)} /></Field>
        <Field label="Type"><select className="input" value={f.type} onChange={(e) => s('type', e.target.value)}><option value="vendor">Supplier</option><option value="customer">Customer</option><option value="both">Both</option></select></Field>
        <Field label="TIN (LHDN)"><input className="input" value={f.taxId} onChange={(e) => s('taxId', e.target.value)} placeholder="C2584563201" /></Field>
        <Field label="Business reg. no."><input className="input" value={f.brn} onChange={(e) => s('brn', e.target.value)} /></Field>
        <Field label="SST no."><input className="input" value={f.sstNo} onChange={(e) => s('sstNo', e.target.value)} /></Field>
        <Field label="E-mail"><input className="input" value={f.email} onChange={(e) => s('email', e.target.value)} /></Field>
        <Field label="Phone"><input className="input" value={f.phone} onChange={(e) => s('phone', e.target.value)} /></Field>
        <Field label="Currency"><select className="input" value={f.currency} onChange={(e) => s('currency', e.target.value)}>{['MYR', 'USD', 'SGD'].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Payment terms (days)"><input type="number" className="input" value={f.paymentTermsDays} onChange={(e) => s('paymentTermsDays', Number(e.target.value))} /></Field>
        <Field label="Default account"><AccountSelect value={f.defaultAccountId} onChange={(v) => s('defaultAccountId', v)} /></Field>
        <Field label="Default tax code"><TaxSelect value={f.defaultTaxCodeId} onChange={(v) => s('defaultTaxCodeId', v)} appliesTo={f.type === 'customer' ? 'sales' : 'purchases'} /></Field>
        {f.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => s('isActive', e.target.checked)} /> Active</label>}
      </div>
      <div className="mt-3"><ErrorBox error={m.error} /></div>
    </Modal>
  );
}
