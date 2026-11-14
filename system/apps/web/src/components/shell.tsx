'use client';
import {
  BarChart3, Banknote, Bot, BookOpen, Brain, Building2, ClipboardCheck, Database, FileText, Landmark, LayoutDashboard, LineChart, LogOut, Menu,
  Receipt, Settings, ShieldCheck, Users, Wallet, X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { post } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cx, Spinner } from './ui';

type Item = { href: string; label: string; icon: ReactNode; perms?: string[] };
const NAV: { section: string; items: Item[] }[] = [
  { section: 'Overview', items: [{ href: '/', label: 'Dashboard', icon: <LayoutDashboard size={17} /> }] },
  { section: 'Accounting', items: [
    { href: '/ledger', label: 'General ledger', icon: <BookOpen size={17} />, perms: ['gl.account.read', 'gl.journal.read'] },
    { href: '/payables', label: 'Payables (bills)', icon: <FileText size={17} />, perms: ['ap.bill.read'] },
    { href: '/receivables', label: 'Receivables (invoices)', icon: <Receipt size={17} />, perms: ['ar.invoice.read'] },
    { href: '/contacts', label: 'Contacts', icon: <Building2 size={17} />, perms: ['contact.read', 'contact.manage'] },
    { href: '/banking', label: 'Banking', icon: <Landmark size={17} />, perms: ['bank.read', 'recon.manage'] },
    { href: '/expenses', label: 'Expense claims', icon: <Wallet size={17} />, perms: ['expense.create', 'expense.read.all', 'expense.approve'] },
    { href: '/tax', label: 'Tax & e-invoicing', icon: <Banknote size={17} />, perms: ['tax.read', 'einvoice.submit'] },
  ] },
  { section: 'Planning & insight', items: [
    { href: '/reports', label: 'Reports', icon: <BarChart3 size={17} />, perms: ['report.read'] },
    { href: '/budgets', label: 'Budgets', icon: <ClipboardCheck size={17} />, perms: ['budget.read'] },
    { href: '/forecast', label: 'Cash forecast', icon: <LineChart size={17} />, perms: ['forecast.read'] },
  ] },
  { section: 'Intelligence', items: [
    { href: '/ai', label: 'AI centre', icon: <Brain size={17} />, perms: ['ai.review', 'ai.decision.read', 'ai.model.read'] },
    { href: '/assistant', label: 'Finance assistant', icon: <Bot size={17} />, perms: ['assistant.use'] },
  ] },
  { section: 'Governance', items: [
    { href: '/audit', label: 'Audit trail', icon: <ShieldCheck size={17} />, perms: ['audit.read'] },
    { href: '/database', label: 'Database', icon: <Database size={17} />, perms: ['db.explorer.read'] },
    { href: '/admin', label: 'Administration', icon: <Users size={17} />, perms: ['user.read', 'user.manage', 'role.manage', 'org.manage'] },
  ] },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { me, loading, can } = useAuth();
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=${encodeURIComponent(path)}`);
    if (me?.mfaPending) router.replace('/login?mfa=1');
  }, [loading, me, path, router]);
  if (loading || !me || me.mfaPending) return <div className="flex h-screen items-center justify-center"><Spinner /></div>;

  const active = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  const nav = (
    <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-4">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.perms || can(...i.perms));
        if (!items.length) return null;
        return (
          <div key={g.section}>
            <div className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wider text-white/40">{g.section}</div>
            {items.map((i) => (
              <Link key={i.href} href={i.href}
                className={cx('flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px]', active(i.href) ? 'bg-white/12 text-white' : 'text-white/70 hover:bg-white/6 hover:text-white')}>
                {i.icon}{i.label}
              </Link>
            ))}
          </div>
        );
      })}
    </nav>
  );
  const logout = async () => { await post('/v1/auth/logout').catch(() => {}); window.location.href = '/login'; };
  const sidebar = (
    <div className="flex h-full w-64 flex-col bg-navy text-white">
      <div className="flex items-center gap-2 border-b border-white/10 px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal text-sm font-bold">F</div>
        <div className="min-w-0">
          <div className="text-sm font-semibold leading-tight">FMS</div>
          <div className="truncate text-[11px] text-white/60">{me.org.name}</div>
        </div>
      </div>
      {nav}
      <div className="border-t border-white/10 p-3">
        <Link href="/profile" className="block rounded-lg px-2 py-1.5 hover:bg-white/6">
          <div className="truncate text-[13px] font-medium">{me.fullName}</div>
          <div className="truncate text-[11px] text-white/55">{me.roles.map((r) => r.displayName).join(', ') || 'No role'}</div>
        </Link>
        <div className="mt-1 flex gap-1">
          <Link href="/profile" className="flex flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-white/70 hover:bg-white/6"><Settings size={14} /> Profile</Link>
          <button onClick={logout} className="flex flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] text-white/70 hover:bg-white/6"><LogOut size={14} /> Sign out</button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen shrink-0 lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="h-full">{sidebar}</div>
          <button className="flex-1 bg-ink/40" aria-label="Close menu" onClick={() => setOpen(false)} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-12 items-center gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur lg:hidden">
          <button onClick={() => setOpen(true)} aria-label="Open menu">{open ? <X size={20} /> : <Menu size={20} />}</button>
          <span className="text-sm font-semibold">FMS · {me.org.name}</span>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 px-4 py-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}

/** Wraps page content that requires a permission; renders a friendly denial otherwise (the API enforces it regardless). */
export function Guard({ perms, children }: { perms: string[]; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(...perms)) {
    return (
      <div className="card mx-auto mt-10 max-w-md p-6 text-center">
        <ShieldCheck className="mx-auto mb-2 text-amber" />
        <div className="font-semibold">You don&apos;t have access to this page</div>
        <p className="mt-1 text-sm text-ink-2">It requires one of: <code className="text-xs">{perms.join(', ')}</code>. Ask an administrator if you need it.</p>
      </div>
    );
  }
  return <>{children}</>;
}
