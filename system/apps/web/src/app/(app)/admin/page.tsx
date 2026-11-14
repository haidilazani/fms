'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plus, ShieldCheck } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { Guard } from '@/components/shell';
import { Badge, Card, cx, ErrorBox, Field, Modal, Note, PageHeader, Spinner, StatusBadge, Tabs, useToast } from '@/components/ui';
import { ApiError, del, get, patch, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateTime, money } from '@/lib/format';

type Tab = 'users' | 'roles' | 'sod' | 'org' | 'webhooks';

export default function AdminPage() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>(can('user.read', 'user.manage') ? 'users' : can('role.manage') ? 'roles' : 'org');
  return (
    <Guard perms={['user.read', 'user.manage', 'role.manage', 'org.manage']}>
      <PageHeader title="Administration" subtitle="Users, role-based permissions, attribute-based limits and segregation-of-duties rules (FR-21, Table 4.1)" />
      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'users', label: 'Users', hidden: !can('user.read', 'user.manage') }, { key: 'roles', label: 'Roles & permissions', hidden: !can('user.read', 'user.manage', 'role.manage') },
        { key: 'sod', label: 'Segregation of duties' }, { key: 'org', label: 'Organisation & policies', hidden: !can('org.manage') }, { key: 'webhooks', label: 'Webhooks', hidden: !can('webhook.manage') },
      ]} />
      {tab === 'users' && <Users />}
      {tab === 'roles' && <Roles />}
      {tab === 'sod' && <Sod />}
      {tab === 'org' && <Org />}
      {tab === 'webhooks' && <Webhooks />}
    </Guard>
  );
}

function useRoles() { return useQuery({ queryKey: ['roles'], queryFn: () => get<any[]>('/v1/admin/roles') }); }

function Users() {
  const { can, me } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['users'], queryFn: () => get<any[]>('/v1/admin/users') });
  const [edit, setEdit] = useState<any>(null);
  const [create, setCreate] = useState(false);
  const act = useMutation({ mutationFn: ({ id, path, body, method }: any) => (method === 'PATCH' ? patch(`/v1/admin/users/${id}`, body) : post(`/v1/admin/users/${id}/${path}`)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); toast.ok('Updated'); }, onError: toast.err });
  if (q.isLoading) return <Spinner />;
  const manage = can('user.manage');
  return (
    <>
      {manage && <div className="mb-3 flex justify-end"><button className="btn-primary" onClick={() => setCreate(true)}><Plus size={15} /> New user</button></div>}
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[900px]">
          <thead><tr><th className="th">User</th><th className="th">Roles</th><th className="th">MFA</th><th className="th">Last sign-in</th><th className="th">Status</th><th className="th" /></tr></thead>
          <tbody>{q.data!.map((u) => (
            <tr key={u.user_id}>
              <td className="td"><div className="font-medium">{u.full_name}{u.user_id === me?.userId && <span className="ml-1 text-xs text-ink-3">(you)</span>}</div><div className="text-xs text-ink-3">{u.email}</div></td>
              <td className="td"><div className="flex flex-wrap gap-1">{u.roles.map((r: any) => <Badge key={r.id} tone="blue">{r.displayName}</Badge>)}</div>
                {u.sodConflicts.map((c: any) => <div key={c.code} className="mt-1 flex items-center gap-1 text-[11px] text-amber"><AlertTriangle size={11} /> {c.code} {c.name}{u.roles.find((r: any) => r.overrideReason) && ` — override: “${u.roles.find((r: any) => r.overrideReason).overrideReason}”`}</div>)}</td>
              <td className="td">{u.mfa_enabled ? <Badge tone="green">On</Badge> : <Badge>Off</Badge>}</td>
              <td className="td text-xs">{u.last_login_at ? dateTime(u.last_login_at) : '—'}{u.locked_until && new Date(u.locked_until) > new Date() && <div className="text-red">locked</div>}</td>
              <td className="td"><StatusBadge status={u.status} /></td>
              <td className="td text-right">{manage && u.status !== 'anonymised' && (
                <div className="flex flex-wrap justify-end gap-1">
                  <button className="btn-ghost btn-sm" disabled={u.user_id === me?.userId} title={u.user_id === me?.userId ? 'You cannot change your own roles' : undefined} onClick={() => setEdit(u)}>Roles</button>
                  <button className="btn-ghost btn-sm" disabled={u.user_id === me?.userId} onClick={() => act.mutate({ id: u.user_id, method: 'PATCH', body: { status: u.status === 'active' ? 'disabled' : 'active' } })}>{u.status === 'active' ? 'Disable' : 'Enable'}</button>
                  {u.mfa_enabled && <button className="btn-ghost btn-sm" onClick={() => act.mutate({ id: u.user_id, path: 'reset-mfa' })}>Reset MFA</button>}
                  <button className="btn-ghost btn-sm" disabled={u.user_id === me?.userId} onClick={() => confirm(`Anonymise ${u.full_name}? Personal data is replaced; accounting records keep the user id.`) && act.mutate({ id: u.user_id, path: 'anonymise' })}>Anonymise</button>
                </div>)}</td>
            </tr>))}
          </tbody>
        </table>
      </div>
      {edit && <RolesModal user={edit} onClose={() => setEdit(null)} />}
      {create && <CreateUser onClose={() => setCreate(false)} />}
    </>
  );
}

function RolePicker({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  const { data: roles = [] } = useRoles();
  return (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      {roles.map((r) => (
        <label key={r.role_id} className={cx('flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-sm', value.includes(r.role_id) ? 'border-navy bg-blue-soft' : 'border-line')}>
          <input type="checkbox" className="mt-1" checked={value.includes(r.role_id)} onChange={(e) => onChange(e.target.checked ? [...value, r.role_id] : value.filter((x) => x !== r.role_id))} />
          <span><span className="font-medium">{r.display_name}</span><span className="block text-[11px] text-ink-3">{r.description}</span></span>
        </label>
      ))}
    </div>
  );
}

function ConflictBox({ error }: { error: unknown }) {
  const e = error as ApiError;
  if (e?.body?.code !== 'SOD_CONFLICT') return <ErrorBox error={error} />;
  return (
    <div className="rounded-lg border border-amber/30 bg-amber-soft p-3 text-sm text-amber">
      <div className="flex items-center gap-1.5 font-semibold"><AlertTriangle size={15} /> Segregation-of-duties conflict</div>
      {e.body.conflicts.map((c: any) => <div key={c.code} className="mt-1 text-xs">{c.code} {c.name}: {c.description} ({c.conflicts.join(' + ')})</div>)}
      <div className="mt-1 text-xs">Enter an override reason to proceed — it is stored with the assignment and in the audit log.</div>
    </div>
  );
}

function RolesModal({ user, onClose }: { user: any; onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [ids, setIds] = useState<number[]>(user.roles.map((r: any) => r.id));
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => put(`/v1/admin/users/${user.user_id}/roles`, { roleIds: ids, sodOverrideReason: reason || undefined }),
    onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['users'] }); toast.ok(r.conflicts?.length ? 'Roles saved with SoD override' : 'Roles saved'); onClose(); } });
  const conflict = (m.error as ApiError)?.body?.code === 'SOD_CONFLICT';
  return (
    <Modal open onClose={onClose} wide title={`Roles — ${user.full_name}`} footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={m.isPending || (conflict && reason.length < 5)} onClick={() => m.mutate()}>Save</button></>}>
      <RolePicker value={ids} onChange={setIds} />
      <div className="mt-3 space-y-2">
        {m.error && <ConflictBox error={m.error} />}
        {conflict && <Field label="Override reason"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Temporary cover during annual leave, until 30 Nov" /></Field>}
      </div>
    </Modal>
  );
}

function CreateUser({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(); const toast = useToast();
  const [f, setF] = useState({ email: '', fullName: '', password: '', roleIds: [] as number[], sodOverrideReason: '' });
  const m = useMutation({ mutationFn: () => post('/v1/admin/users', { ...f, sodOverrideReason: f.sodOverrideReason || undefined }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); toast.ok('User created'); onClose(); } });
  return (
    <Modal open onClose={onClose} wide title="New user" footer={<><button className="btn-ghost" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>Create</button></>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label="Full name"><input className="input" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
        <Field label="E-mail"><input className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Initial password" hint="10+ chars, upper, lower, digit"><input className="input" type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
      </div>
      <div className="mt-3"><RolePicker value={f.roleIds} onChange={(roleIds) => setF({ ...f, roleIds })} /></div>
      <div className="mt-3 space-y-2">{m.error && <ConflictBox error={m.error} />}{(m.error as ApiError)?.body?.code === 'SOD_CONFLICT' && <Field label="Override reason"><input className="input" value={f.sodOverrideReason} onChange={(e) => setF({ ...f, sodOverrideReason: e.target.value })} /></Field>}</div>
    </Modal>
  );
}

function Roles() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const roles = useRoles();
  const cat = useQuery({ queryKey: ['permissions'], queryFn: () => get('/v1/admin/permissions') });
  const [edit, setEdit] = useState<any>(null);
  const save = useMutation({
    mutationFn: () => (edit.role_id ? put(`/v1/admin/roles/${edit.role_id}`, edit.body) : post('/v1/admin/roles', edit.body)),
    onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['roles'] }); toast.ok(r?.systemRolePermissionsLocked ? 'Limits saved (permissions of system roles are fixed — clone to customise)' : 'Role saved'); setEdit(null); }, onError: toast.err,
  });
  const remove = useMutation({ mutationFn: (id: number) => del(`/v1/admin/roles/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['roles'] }); toast.ok('Role deleted'); }, onError: toast.err });
  if (roles.isLoading || cat.isLoading) return <Spinner />;
  const perms = cat.data.permissions as any[];
  const modules = cat.data.modules as string[];
  const R = roles.data!;
  const manage = can('role.manage');
  const open = (r: any, clone = false) => setEdit({
    role_id: clone ? null : r?.role_id, is_system: !clone && r?.is_system,
    body: { name: clone ? `${r.name}_custom` : r?.name ?? '', displayName: clone ? `${r.display_name} (custom)` : r?.display_name ?? '', description: r?.description ?? '', permissions: [...(r?.permissions ?? [])], limits: { ...(r?.limits ?? {}) } },
  });
  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-2">
        <Note>Matrix of the {perms.length} permissions × {R.length} roles. <b>Amounts</b> are ABAC limits (max base-currency value the role may approve/post/pay). Permission checks are enforced by the API on every request (deny by default).</Note>
        {manage && <button className="btn-primary shrink-0" onClick={() => open(null)}><Plus size={15} /> New role</button>}
      </div>
      <div className="card overflow-auto">
        <table className="w-full min-w-[980px] text-xs">
          <thead className="sticky top-0 z-10"><tr><th className="th sticky left-0 z-20 bg-canvas">Permission</th>{R.map((r) => (
            <th key={r.role_id} className="th text-center normal-case">
              <div className="text-[11px] font-semibold text-ink">{r.display_name}</div><div className="font-normal text-ink-3">{r.users} user(s)</div>
              {manage && <div className="mt-1 flex justify-center gap-1"><button className="text-navy hover:underline" onClick={() => open(r)}>edit</button>{r.is_system ? <button className="text-navy hover:underline" onClick={() => open(r, true)}>clone</button> : <button className="text-red hover:underline" onClick={() => confirm('Delete role?') && remove.mutate(r.role_id)}>delete</button>}</div>}
              {r.sodConflicts?.length > 0 && <div className="mt-1 text-[10px] text-amber">{r.sodConflicts.map((c: any) => c.code).join(', ')}</div>}
            </th>))}</tr></thead>
          <tbody>{modules.map((mod) => (
            <Fragment key={mod}>
              <tr><td colSpan={R.length + 1} className="td sticky left-0 bg-canvas/70 font-semibold text-ink-2">{mod}</td></tr>
              {perms.filter((p) => p.module === mod).map((p) => (
                <tr key={p.key} className="hover:bg-canvas/40">
                  <td className="td sticky left-0 bg-surface"><div className="font-mono text-[11px]">{p.key}</div><div className="text-[11px] text-ink-3">{p.label}</div></td>
                  {R.map((r) => {
                    const has = r.permissions.includes(p.key);
                    const lim = r.limits?.[p.key];
                    return <td key={r.role_id} className="td text-center">{has ? (lim ? <span className="font-medium text-teal">≤ {money(lim, 'MYR', { dp: 0 })}</span> : <span className="text-teal">●</span>) : <span className="text-line">·</span>}</td>;
                  })}
                </tr>))}
            </Fragment>))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal open onClose={() => setEdit(null)} wide title={edit.role_id ? `Edit role — ${edit.body.displayName}` : 'New role'}
          footer={<><button className="btn-ghost" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button></>}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {!edit.role_id && <Field label="Key"><input className="input font-mono" value={edit.body.name} onChange={(e) => setEdit({ ...edit, body: { ...edit.body, name: e.target.value } })} /></Field>}
            <Field label="Display name"><input className="input" value={edit.body.displayName} onChange={(e) => setEdit({ ...edit, body: { ...edit.body, displayName: e.target.value } })} /></Field>
            <Field label="Description" className="sm:col-span-2"><input className="input" value={edit.body.description} onChange={(e) => setEdit({ ...edit, body: { ...edit.body, description: e.target.value } })} /></Field>
          </div>
          {edit.is_system && <div className="mt-3"><Note tone="warn">System role: permissions are fixed (thesis actor table); only ABAC limits can be changed here. Clone it to create a custom variant.</Note></div>}
          <div className="mt-3 space-y-3">
            {modules.map((mod) => (
              <div key={mod}>
                <div className="mb-1 text-xs font-semibold text-ink-2">{mod}</div>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {perms.filter((p) => p.module === mod).map((p) => {
                    const on = edit.body.permissions.includes(p.key);
                    return (
                      <div key={p.key} className="flex items-center gap-2 text-xs">
                        <label className="flex flex-1 items-center gap-2"><input type="checkbox" disabled={edit.is_system} checked={on} onChange={(e) => setEdit({ ...edit, body: { ...edit.body, permissions: e.target.checked ? [...edit.body.permissions, p.key] : edit.body.permissions.filter((x: string) => x !== p.key) } })} />{p.label}</label>
                        {p.limit && on && <input className="input h-7 w-28 text-xs" placeholder="no limit" value={edit.body.limits[p.key] ?? ''} onChange={(e) => setEdit({ ...edit, body: { ...edit.body, limits: { ...edit.body.limits, [p.key]: e.target.value ? Number(e.target.value) : null } } })} />}
                      </div>);
                  })}
                </div>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

function Sod() {
  const { can } = useAuth(); const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['sod'], queryFn: () => get<any[]>('/v1/admin/sod-rules') });
  const m = useMutation({ mutationFn: ({ id, body }: any) => patch(`/v1/admin/sod-rules/${id}`, body), onSuccess: () => { qc.invalidateQueries({ queryKey: ['sod'] }); toast.ok('Rule updated (audited)'); }, onError: toast.err });
  if (q.isLoading) return <Spinner />;
  const manage = can('org.manage');
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {(['dynamic', 'static'] as const).map((k) => (
        <Card key={k} title={k === 'dynamic' ? 'Dynamic rules — checked on every transaction' : 'Static rules — conflicting permissions checked at role assignment'}>
          <ul className="space-y-3">{q.data!.filter((r) => r.kind === k).map((r) => (
            <li key={r.rule_id} className="flex items-start justify-between gap-3">
              <div><div className="text-sm font-medium"><ShieldCheck size={13} className="mr-1 inline text-teal" />{r.code} · {r.name}</div><div className="text-xs text-ink-2">{r.description}</div>
                {r.config?.conflicts && <div className="mt-0.5 font-mono text-[11px] text-ink-3">{r.config.conflicts.join(' + ')}</div>}
                {r.config?.threshold !== undefined && <div className="mt-1 flex items-center gap-1 text-xs">Threshold RM <input className="input h-7 w-28 text-xs" disabled={!manage} defaultValue={r.config.threshold} onBlur={(e) => Number(e.target.value) !== r.config.threshold && m.mutate({ id: r.rule_id, body: { config: { threshold: Number(e.target.value) } } })} /></div>}
              </div>
              <label className="flex shrink-0 items-center gap-1 text-xs"><input type="checkbox" disabled={!manage} checked={r.enabled} onChange={(e) => m.mutate({ id: r.rule_id, body: { enabled: e.target.checked } })} />{r.enabled ? 'On' : 'Off'}</label>
            </li>))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function Org() {
  const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['org-settings'], queryFn: () => get('/v1/admin/settings') });
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (q.data) setF(q.data); }, [q.data]);
  const m = useMutation({ mutationFn: () => put('/v1/admin/settings', { name: f.name, legal_name: f.legal_name, tax_id: f.tax_id, brn: f.brn, sst_no: f.sst_no, msic_code: f.msic_code, email: f.email, phone: f.phone, settings: f.settings }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['org-settings'] }); toast.ok('Settings saved'); }, onError: toast.err });
  if (!f) return <Spinner />;
  const s = (k: string, v: any) => setF({ ...f, [k]: v });
  const ai = f.settings.ai ?? {}, ep = f.settings.expensePolicy ?? {};
  const setAi = (k: string, v: any) => setF({ ...f, settings: { ...f.settings, ai: { ...ai, [k]: v } } });
  const setEp = (k: string, v: any) => setF({ ...f, settings: { ...f.settings, expensePolicy: { ...ep, [k]: v } } });
  return (
    <div className="space-y-4">
      <Card title="Organisation (used on e-invoices)">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {[['name', 'Trading name'], ['legal_name', 'Legal name'], ['tax_id', 'TIN'], ['brn', 'Business registration no.'], ['sst_no', 'SST registration no.'], ['msic_code', 'MSIC code'], ['email', 'E-mail'], ['phone', 'Phone']].map(([k, l]) => (
            <Field key={k} label={l}><input className="input" value={f[k] ?? ''} onChange={(e) => s(k, e.target.value)} /></Field>))}
          <Field label="Base currency"><input className="input" value={f.base_currency} disabled /></Field>
        </div>
      </Card>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card title="AI thresholds">
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={!!ai.autoApplyEnabled} onChange={(e) => setAi('autoApplyEnabled', e.target.checked)} /> Auto-apply confident account suggestions</label>
            <Field label="Auto-apply threshold"><input type="number" step="0.01" className="input" value={ai.categoriserAutoApplyThreshold ?? 0.9} onChange={(e) => setAi('categoriserAutoApplyThreshold', Number(e.target.value))} /></Field>
            <Field label="Anomaly alert threshold"><input type="number" step="0.01" className="input" value={ai.anomalyAlertThreshold ?? 0.8} onChange={(e) => setAi('anomalyAlertThreshold', Number(e.target.value))} /></Field>
            <Field label="Reconciliation min. score"><input type="number" step="0.01" className="input" value={ai.reconMinScore ?? 0.62} onChange={(e) => setAi('reconMinScore', Number(e.target.value))} /></Field>
          </div>
        </Card>
        <Card title="Expense policy">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Receipt required above (RM)"><input type="number" className="input" value={ep.receiptRequiredAbove ?? 50} onChange={(e) => setEp('receiptRequiredAbove', Number(e.target.value))} /></Field>
            <Field label="Max per claim (RM)"><input type="number" className="input" value={ep.maxPerClaim ?? 2000} onChange={(e) => setEp('maxPerClaim', Number(e.target.value))} /></Field>
            <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={!!ep.flagWeekend} onChange={(e) => setEp('flagWeekend', e.target.checked)} /> Flag weekend expenses</label>
          </div>
        </Card>
      </div>
      <button className="btn-primary" disabled={m.isPending} onClick={() => m.mutate()}>Save settings</button>
    </div>
  );
}

function Webhooks() {
  const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['webhooks'], queryFn: () => get<any[]>('/v1/admin/webhooks') });
  const [f, setF] = useState({ url: '', events: '' });
  const [secret, setSecret] = useState<string | null>(null);
  const add = useMutation({ mutationFn: () => post('/v1/admin/webhooks', { url: f.url, events: f.events.split(',').map((x) => x.trim()).filter(Boolean) }), onSuccess: (r: any) => { setSecret(r.secret); setF({ url: '', events: '' }); qc.invalidateQueries({ queryKey: ['webhooks'] }); }, onError: toast.err });
  const rm = useMutation({ mutationFn: (id: number) => del(`/v1/admin/webhooks/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['webhooks'] }) });
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_360px]">
      <div className="card overflow-x-auto">
        {q.isLoading ? <Spinner /> : (
          <table className="w-full"><thead><tr><th className="th">URL</th><th className="th">Events</th><th className="th">Last delivery</th><th className="th" /></tr></thead>
            <tbody>{q.data!.map((w) => <tr key={w.webhook_id}><td className="td break-all text-xs">{w.url}</td><td className="td text-xs">{w.events.length ? w.events.join(', ') : 'all'}</td><td className="td text-xs">{w.last_status ?? '—'} {w.last_sent_at && dateTime(w.last_sent_at)}</td>
              <td className="td"><button className="btn-ghost btn-sm" onClick={() => rm.mutate(w.webhook_id)}>Remove</button></td></tr>)}</tbody></table>
        )}
      </div>
      <Card title="Add endpoint">
        <div className="space-y-3">
          <Field label="URL"><input className="input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://example.com/fms-events" /></Field>
          <Field label="Events (comma-separated, empty = all)" hint="EntryPosted, BillApproved, PaymentMade, InvoiceIssued, MatchConfirmed, EInvoiceValidated …"><input className="input" value={f.events} onChange={(e) => setF({ ...f, events: e.target.value })} /></Field>
          <button className="btn-primary w-full" disabled={!f.url || add.isPending} onClick={() => add.mutate()}>Add</button>
          {secret && <Note tone="warn">Signing secret (shown once): <code className="break-all">{secret}</code>. Deliveries carry <code>X-FMS-Signature: sha256=HMAC(secret, body)</code>.</Note>}
        </div>
      </Card>
    </div>
  );
}
