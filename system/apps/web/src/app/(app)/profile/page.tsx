'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, KeyRound, ShieldCheck, Smartphone } from 'lucide-react';
import QRCode from 'qrcode';
import { useState } from 'react';
import { Badge, Card, ErrorBox, Field, Note, PageHeader, Spinner, useToast } from '@/components/ui';
import { del, get, post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateTime, money } from '@/lib/format';

export default function ProfilePage() {
  const { me, refresh } = useAuth();
  if (!me) return <Spinner />;
  return (
    <>
      <PageHeader title="Your profile" subtitle={`${me.fullName} · ${me.email} · ${me.org.name}`} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card title="Your access">
          <div className="flex flex-wrap gap-1">{me.roles.map((r) => <Badge key={r.id} tone="blue">{r.displayName}</Badge>)}</div>
          {Object.keys(me.limits).length > 0 && <div className="mt-3 text-sm"><div className="mb-1 text-xs font-medium text-ink-2">Amount limits (ABAC)</div>{Object.entries(me.limits).map(([k, v]) => <div key={k} className="flex justify-between text-xs"><code>{k}</code><span>{v === null ? 'unlimited' : money(v)}</span></div>)}</div>}
          <details className="mt-3 text-xs"><summary className="cursor-pointer text-navy">{me.permissions.length} permissions</summary><div className="mt-2 flex flex-wrap gap-1">{me.permissions.map((p) => <code key={p} className="rounded bg-canvas px-1.5 py-0.5">{p}</code>)}</div></details>
        </Card>
        <Mfa enabled={me.mfaEnabled} onChange={refresh} />
        <Password />
        <Sessions />
        <Card title="Your personal data (FR-24)">
          <p className="text-sm text-ink-2">Download everything the system holds about you: profile, roles, sessions, expense claims and your activity in the audit log.</p>
          <a className="btn-ghost mt-3" href="/api/v1/auth/export"><Download size={14} /> Export my data (JSON)</a>
          <div className="mt-3"><Note>Erasure requests are handled by an administrator (Administration → Users → Anonymise): personal data is pseudonymised while accounting records keep the user reference, as required for statutory retention.</Note></div>
        </Card>
      </div>
    </>
  );
}

function Mfa({ enabled, onChange }: { enabled: boolean; onChange: () => void }) {
  const toast = useToast();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const start = useMutation({ mutationFn: () => post('/v1/auth/mfa/setup'), onSuccess: async (r: any) => setSetup({ secret: r.secret, qr: await QRCode.toDataURL(r.otpauthUri, { margin: 1, width: 168 }) }), onError: toast.err });
  const enable = useMutation({ mutationFn: () => post('/v1/auth/mfa/enable', { code }), onSuccess: () => { toast.ok('Two-factor authentication enabled'); setSetup(null); setCode(''); onChange(); } });
  const disable = useMutation({ mutationFn: () => post('/v1/auth/mfa/disable', { code }), onSuccess: () => { toast.ok('Two-factor authentication disabled'); setCode(''); onChange(); } });
  return (
    <Card title={<span className="flex items-center gap-1.5"><Smartphone size={15} /> Two-factor authentication</span>}>
      {enabled ? (
        <div className="space-y-3">
          <div className="flex items-center gap-1.5 text-sm text-green"><ShieldCheck size={16} /> Enabled — a code is required at every sign-in.</div>
          <div className="flex gap-2"><input className="input max-w-36" placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} maxLength={6} /><button className="btn-ghost" disabled={code.length !== 6} onClick={() => disable.mutate()}>Disable</button></div>
          <ErrorBox error={disable.error} />
        </div>
      ) : setup ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-2">Scan with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…), then enter the code it shows.</p>
          <div className="flex items-start gap-4"><img src={setup.qr} alt="TOTP enrolment QR code" className="rounded border border-line" /><div className="text-xs text-ink-3">Or enter manually:<br /><code className="break-all text-ink">{setup.secret}</code></div></div>
          <div className="flex gap-2"><input className="input max-w-36" placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} maxLength={6} /><button className="btn-primary" disabled={code.length !== 6} onClick={() => enable.mutate()}>Verify & enable</button></div>
          <ErrorBox error={enable.error} />
        </div>
      ) : (
        <div className="space-y-2"><p className="text-sm text-ink-2">Protect approvals and payments with a time-based one-time code (thesis Table 5.5, spoofing).</p><button className="btn-primary" onClick={() => start.mutate()}>Set up</button></div>
      )}
    </Card>
  );
}

function Password() {
  const toast = useToast();
  const [f, setF] = useState({ current: '', next: '' });
  const m = useMutation({ mutationFn: () => post('/v1/auth/password', f), onSuccess: () => { toast.ok('Password changed; other sessions were signed out'); setF({ current: '', next: '' }); } });
  return (
    <Card title={<span className="flex items-center gap-1.5"><KeyRound size={15} /> Password</span>}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Current password"><input type="password" className="input" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} /></Field>
        <Field label="New password" hint="10+ characters with upper, lower and a digit"><input type="password" className="input" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
      </div>
      <button className="btn-ghost mt-3" disabled={!f.current || f.next.length < 10 || m.isPending} onClick={() => m.mutate()}>Change password</button>
      <div className="mt-2"><ErrorBox error={m.error} /></div>
    </Card>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => get<any[]>('/v1/auth/sessions') });
  const rm = useMutation({ mutationFn: (id: string) => del(`/v1/auth/sessions/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['sessions'] }) });
  return (
    <Card title="Active sessions">
      {q.isLoading ? <Spinner /> : (
        <ul className="divide-y divide-line-2 text-sm">{q.data!.map((s) => (
          <li key={s.session_id} className="flex items-center justify-between gap-2 py-2">
            <div className="min-w-0"><div className="truncate text-xs">{s.user_agent || 'Unknown device'}</div><div className="text-[11px] text-ink-3">{s.ip} · last seen {dateTime(s.last_seen_at)}</div></div>
            {s.current ? <Badge tone="green">This device</Badge> : <button className="btn-ghost btn-sm" onClick={() => rm.mutate(s.session_id)}>Sign out</button>}
          </li>))}
        </ul>
      )}
    </Card>
  );
}
