'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, ShieldCheck } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { ErrorBox } from '@/components/ui';
import { post } from '@/lib/api';

const DEMO = [
  ['owner@nusantara.my', 'Business owner / CFO', 'Approves, sees everything financial, manages users'],
  ['accountant@nusantara.my', 'Accountant', 'Posts journals, reconciles, approves ≤ RM 50k'],
  ['clerk@nusantara.my', 'AP/AR clerk', 'Captures bills, posts ≤ RM 5k, no approvals'],
  ['employee@nusantara.my', 'Employee', 'Own expense claims only'],
  ['auditor@nusantara.my', 'External auditor', 'Read-only ledger, audit log, AI log, DB'],
  ['admin@nusantara.my', 'System administrator', 'Users, roles, settings — no posting'],
  ['mlsteward@nusantara.my', 'ML steward', 'Model registry and thresholds'],
  ['owner@teratai.my', 'Owner (2nd tenant)', 'Separate company — isolation demo'],
];

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfa, setMfa] = useState(params.get('mfa') === '1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const next = params.get('next') || '/';
  const [ready, setReady] = useState(false);       // never allow a native (pre-hydration) submit: it would put credentials in the URL
  useEffect(() => setReady(true), []);

  const done = async () => { await qc.invalidateQueries(); router.replace(next.startsWith('/') ? next : '/'); };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (mfa) { await post('/v1/auth/mfa/verify', { code }); await done(); }
      else {
        const r = await post<{ mfaRequired: boolean }>('/v1/auth/login', { email, password });
        if (r.mfaRequired) setMfa(true); else await done();
      }
    } catch (err) { setError(err); } finally { setBusy(false); }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_520px]">
      <div className="hidden flex-col justify-between bg-navy p-10 text-white lg:flex">
        <div className="flex items-center gap-2"><div className="flex h-9 w-9 items-center justify-center rounded-lg bg-teal font-bold">F</div><span className="font-semibold">FMS</span></div>
        <div className="max-w-lg">
          <h1 className="text-3xl font-semibold leading-tight">AI-enabled financial management for SMEs</h1>
          <p className="mt-3 text-white/70">A double-entry ledger whose rules live in the database, a hash-chained audit trail, and AI that suggests, explains and waits for a person to decide.</p>
          <ul className="mt-6 space-y-2 text-sm text-white/80">
            <li>• Balanced, immutable postings enforced by PostgreSQL</li>
            <li>• Role-, attribute- and segregation-of-duties controls</li>
            <li>• Categorisation, anomaly detection, forecasting and reconciliation with reasons</li>
          </ul>
        </div>
        <div className="text-xs text-white/40">Implementation of the thesis proposal “AI-Enabled Financial Management System”. Demo data is synthetic.</div>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <h2 className="text-lg font-semibold">{mfa ? 'Two-factor verification' : 'Sign in'}</h2>
          <p className="mt-1 text-sm text-ink-2">{mfa ? 'Enter the 6-digit code from your authenticator app.' : 'Use your work e-mail and password.'}</p>
          <form method="post" onSubmit={submit} className="mt-5 space-y-3">
            {!mfa ? (
              <>
                <label className="block"><span className="label">E-mail</span><input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
                <label className="block"><span className="label">Password</span><input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
              </>
            ) : (
              <label className="block"><span className="label">Verification code</span><input className="input text-center text-lg tracking-[0.4em]" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /></label>
            )}
            <ErrorBox error={error} />
            <button className="btn-primary w-full" disabled={busy || !ready}>{busy && <Loader2 size={15} className="animate-spin" />}{mfa ? 'Verify' : 'Sign in'}</button>
          </form>
          {!mfa && (
            <div className="mt-8">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-ink-2"><ShieldCheck size={14} /> Demo accounts — password <code className="rounded bg-canvas px-1">Demo@12345</code></div>
              <div className="divide-y divide-line-2 overflow-hidden rounded-lg border border-line">
                {DEMO.map(([e, role, what]) => (
                  <button key={e} type="button" onClick={() => { setEmail(e); setPassword('Demo@12345'); }} className="block w-full px-3 py-2 text-left hover:bg-canvas">
                    <div className="flex items-baseline justify-between gap-2"><span className="text-[13px] font-medium">{role}</span><span className="truncate text-[11px] text-ink-3">{e}</span></div>
                    <div className="text-[11px] text-ink-3">{what}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
