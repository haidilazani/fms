'use client';
import { Bot, Send, User } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { Guard } from '@/components/shell';
import { Badge, Card, Note, PageHeader } from '@/components/ui';
import { post } from '@/lib/api';

const EXAMPLES = ['What is our cash balance?', 'Which invoices are overdue?', 'How much did we spend on travel last quarter versus budget?', 'Top suppliers this year', 'Revenue last month', 'Unreconciled bank lines', 'Any suspicious bills?', 'Bills due to suppliers'];
const HREF: Record<string, (id: any) => string> = { invoice: (id) => `/receivables/${id}`, bill: (id) => `/payables/${id}`, account: (id) => `/ledger?account=${id}`, bank_transaction: () => '/banking', contact: () => '/contacts' };

type Msg = { role: 'user' | 'bot'; text: string; res?: any };

export default function AssistantPage() {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const ask = async (question: string) => {
    if (!question.trim()) return;
    setMsgs((m) => [...m, { role: 'user', text: question }]); setText(''); setBusy(true);
    try {
      const res = await post('/v1/assistant/query', { question });
      setMsgs((m) => [...m, { role: 'bot', text: res.answer, res }]);
    } catch (e: any) { setMsgs((m) => [...m, { role: 'bot', text: e.message }]); } finally {
      setBusy(false); setTimeout(() => end.current?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
  };
  return (
    <Guard perms={['assistant.use']}>
      <PageHeader title="Finance assistant" subtitle="Questions in plain language, answered only through whitelisted, permission-checked queries with cited records (FR-18)" />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_300px]">
        <Card pad={false}>
          <div className="flex h-[60vh] flex-col">
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {!msgs.length && <div className="pt-10 text-center text-sm text-ink-3"><Bot className="mx-auto mb-2 text-teal" />Ask about cash, receivables, payables, spend, revenue, reconciliation or anomalies.</div>}
              {msgs.map((m, i) => (
                <div key={i} className={m.role === 'user' ? 'flex justify-end' : 'flex gap-2'}>
                  {m.role === 'bot' && <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-teal-soft text-teal"><Bot size={15} /></div>}
                  <div className={m.role === 'user' ? 'max-w-[80%] rounded-2xl rounded-br-sm bg-navy px-3 py-2 text-sm text-white' : 'max-w-[90%] space-y-2'}>
                    {m.role === 'user' ? <span className="flex items-center gap-1.5"><User size={13} />{m.text}</span> : (
                      <>
                        <div className="rounded-2xl rounded-tl-sm border border-line bg-surface px-3 py-2 text-sm">{m.text}</div>
                        {m.res?.table?.rows?.length > 0 && (
                          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                            <table className="w-full text-xs"><thead><tr>{m.res.table.columns.map((c: string) => <th key={c} className="th">{c}</th>)}</tr></thead>
                              <tbody>{m.res.table.rows.map((r: any[], k: number) => <tr key={k}>{r.map((v, j) => <td key={j} className="td text-xs">{v}</td>)}</tr>)}</tbody></table>
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-1 text-[11px] text-ink-3">
                          {m.res && <Badge tone="blue">tool: {m.res.tool}</Badge>}
                          {m.res?.period && <Badge>{m.res.period.from} → {m.res.period.to}</Badge>}
                          {m.res?.citations?.length > 0 && <>Sources: {m.res.citations.slice(0, 8).map((c: any) => <Link key={`${c.type}${c.id}`} href={HREF[c.type]?.(c.id) ?? '#'} className="rounded border border-line px-1.5 py-0.5 text-navy hover:bg-canvas">{c.label}</Link>)}</>}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {busy && <div className="text-xs text-ink-3">Running governed query…</div>}
              <div ref={end} />
            </div>
            <form className="flex gap-2 border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
              <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask a question…" maxLength={300} />
              <button className="btn-primary" disabled={busy || !text.trim()} aria-label="Send"><Send size={15} /></button>
            </form>
          </div>
        </Card>
        <div className="space-y-4">
          <Card title="Try">
            <div className="flex flex-col items-start gap-1.5">{EXAMPLES.map((e) => <button key={e} className="text-left text-sm text-navy hover:underline" onClick={() => ask(e)}>{e}</button>)}</div>
          </Card>
          <Note>No free-form SQL is generated and no data leaves the system: the question is routed to one of eight parameterised read-only tools, each checking your permissions. Every question is written to the audit log.</Note>
        </div>
      </div>
    </Guard>
  );
}
