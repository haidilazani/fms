import { Body, Controller, Post } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { AuthUser, Ctx, has, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService, Q } from '../../common/db.service';
import { fmtMoney } from '../../common/money';
import { ZodPipe } from '../../common/http';

/**
 * Natural-language finance assistant (FR-18, thesis §6.6).
 * It never generates SQL: the question is routed to one of a whitelist of parameterised,
 * read-only query tools; each tool checks the asker's permissions and every answer cites the
 * records it used. Answers without citations are not produced. No external LLM is called, so no
 * tenant data leaves the system; an LLM router can replace `route()` without changing the tools.
 */
const Body_ = z.object({ question: z.string().min(3).max(300) });

interface Period { from: string; to: string; label: string }
interface Answer { tool: string; answer: string; table?: { columns: string[]; rows: (string | number)[][] }; citations: { type: string; id: number | string; label: string }[]; period?: Period }

const iso = (d: Date) => d.toISOString().slice(0, 10);

function parsePeriod(text: string, today = new Date()): Period {
  const t = text.toLowerCase();
  const y = today.getUTCFullYear(), m = today.getUTCMonth();
  const mk = (a: Date, b: Date, label: string) => ({ from: iso(a), to: iso(b), label });
  const qStart = Math.floor(m / 3) * 3;
  if (t.includes('last quarter')) return mk(new Date(Date.UTC(y, qStart - 3, 1)), new Date(Date.UTC(y, qStart, 0)), 'last quarter');
  if (t.includes('this quarter')) return mk(new Date(Date.UTC(y, qStart, 1)), today, 'this quarter');
  if (t.includes('last month')) return mk(new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 0)), 'last month');
  if (t.includes('last year')) return mk(new Date(Date.UTC(y - 1, 0, 1)), new Date(Date.UTC(y - 1, 11, 31)), `${y - 1}`);
  if (t.includes('this year') || t.includes('ytd') || t.includes('year to date')) return mk(new Date(Date.UTC(y, 0, 1)), today, `${y} to date`);
  const yr = t.match(/\b(20\d{2})\b/);
  if (yr) return mk(new Date(Date.UTC(+yr[1], 0, 1)), new Date(Date.UTC(+yr[1], 11, 31)), yr[1]);
  return mk(new Date(Date.UTC(y, m, 1)), today, 'this month');
}

@Controller('v1/assistant')
export class AssistantController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @RequirePerm('assistant.use')
  @Post('query')
  async query(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(Body_)) b: z.infer<typeof Body_>) {
    return this.db.tx(ctx, async (q) => {
      const res = await this.route(q, ctx.user, b.question);
      await this.audit.log(q, ctx, 'assistant.query', 'assistant', null, { question: b.question, tool: res.tool, citations: res.citations.length });
      return res;
    });
  }

  private deny(perm: string): Answer {
    return { tool: 'access_check', answer: `You do not have access to that information (requires ${perm}).`, citations: [] };
  }

  private async route(q: Q, user: AuthUser, question: string): Promise<Answer> {
    const t = question.toLowerCase();
    const period = parsePeriod(t);
    if (/\b(cash|bank balance|how much money)\b/.test(t)) return has(user, 'bank.read') || has(user, 'report.read') ? this.cash(q, user) : this.deny('bank.read');
    if (/overdue|owe us|receivable|unpaid invoice|debtor/.test(t)) return has(user, 'ar.invoice.read') ? this.overdue(q, user, 'AR') : this.deny('ar.invoice.read');
    if (/payable|we owe|bills due|unpaid bill|creditor/.test(t)) return has(user, 'ap.bill.read') ? this.overdue(q, user, 'AP') : this.deny('ap.bill.read');
    if (/top (suppliers|vendors)|biggest (suppliers|vendors)|spend by supplier/.test(t)) return has(user, 'ap.bill.read') ? this.topVendors(q, user, period) : this.deny('ap.bill.read');
    if (/unreconciled|unmatched|reconcil/.test(t)) return has(user, 'bank.read') ? this.unreconciled(q, user) : this.deny('bank.read');
    if (/revenue|sales|income|profit|loss|p&l/.test(t)) return has(user, 'report.read') ? this.pnl(q, user, period) : this.deny('report.read');
    if (/anomal|suspicious|fraud|duplicate/.test(t)) return has(user, 'ai.review') || has(user, 'ai.decision.read') ? this.alerts(q) : this.deny('ai.review');
    if (/spend|spent|expense|cost/.test(t)) return has(user, 'report.read') ? this.spend(q, user, t, period) : this.deny('report.read');
    return {
      tool: 'help', citations: [],
      answer: 'I answer questions from a fixed set of governed queries. Try: "What is our cash balance?", "Which invoices are overdue?", "How much did we spend on travel last quarter versus budget?", "Top suppliers this year", "Revenue last month", "Unreconciled bank lines", "Any suspicious bills?"',
    };
  }

  private async cash(q: Q, user: AuthUser): Promise<Answer> {
    const rows = await q.many(`SELECT b.bank_account_id, b.bank_name, b.account_name, a.account_id, a.code, v.balance
                                 FROM bank_account b JOIN account a ON a.account_id = b.gl_account_id JOIN v_account_balances v ON v.account_id = a.account_id WHERE b.is_active`);
    const total = rows.reduce((s, r) => s + Number(r.balance), 0);
    return {
      tool: 'cash_position', answer: `Cash at bank per the ledger is ${fmtMoney(total, user.baseCurrency)} across ${rows.length} account(s).`,
      table: { columns: ['Account', 'GL', 'Balance'], rows: rows.map((r) => [`${r.bank_name} – ${r.account_name}`, r.code, fmtMoney(r.balance, user.baseCurrency)]) },
      citations: rows.map((r) => ({ type: 'account', id: r.account_id, label: `${r.code} ${r.bank_name}` })),
    };
  }

  private async overdue(q: Q, user: AuthUser, dir: 'AP' | 'AR'): Promise<Answer> {
    const rows = await q.many(`SELECT invoice_id, number, contact_name, due_date, balance_due, days_overdue FROM v_open_items
                                WHERE direction = $1 AND days_overdue > 0 ORDER BY days_overdue DESC LIMIT 15`, [dir]);
    const all = await q.one(`SELECT coalesce(sum(balance_due), 0) AS t, count(*)::int AS n FROM v_open_items WHERE direction = $1 AND days_overdue > 0`, [dir]);
    const noun = dir === 'AR' ? 'customer invoices' : 'supplier bills';
    return {
      tool: dir === 'AR' ? 'overdue_receivables' : 'overdue_payables',
      answer: all.n ? `${all.n} ${noun} are overdue, totalling ${fmtMoney(all.t, user.baseCurrency)}. The oldest is ${rows[0].number} (${rows[0].contact_name}), ${rows[0].days_overdue} days past due.` : `No ${noun} are overdue.`,
      table: { columns: ['Document', 'Contact', 'Due', 'Days overdue', 'Balance'], rows: rows.map((r) => [r.number, r.contact_name, r.due_date, r.days_overdue, fmtMoney(r.balance_due, user.baseCurrency)]) },
      citations: rows.map((r) => ({ type: dir === 'AR' ? 'invoice' : 'bill', id: r.invoice_id, label: r.number })),
    };
  }

  private async topVendors(q: Q, user: AuthUser, p: Period): Promise<Answer> {
    const rows = await q.many(`SELECT c.contact_id, c.name, count(*)::int AS bills, sum(round(i.total * i.fx_rate, 2)) AS total FROM invoice i JOIN contact c USING (contact_id)
                                WHERE i.direction = 'AP' AND i.status IN ('posted', 'paid') AND i.issue_date BETWEEN $1 AND $2 GROUP BY c.contact_id ORDER BY total DESC LIMIT 10`, [p.from, p.to]);
    return {
      tool: 'top_suppliers', period: p,
      answer: rows.length ? `Largest supplier for ${p.label} is ${rows[0].name} with ${fmtMoney(rows[0].total, user.baseCurrency)} across ${rows[0].bills} bill(s).` : `No posted bills for ${p.label}.`,
      table: { columns: ['Supplier', 'Bills', 'Total'], rows: rows.map((r) => [r.name, r.bills, fmtMoney(r.total, user.baseCurrency)]) },
      citations: rows.map((r) => ({ type: 'contact', id: r.contact_id, label: r.name })),
    };
  }

  private async unreconciled(q: Q, user: AuthUser): Promise<Answer> {
    const rows = await q.many(`SELECT bank_txn_id, txn_date, description, amount, status FROM bank_transaction WHERE status IN ('unmatched', 'proposed') ORDER BY txn_date LIMIT 20`);
    const n = await q.one(`SELECT count(*)::int AS n, coalesce(sum(amount), 0) AS t FROM bank_transaction WHERE status IN ('unmatched', 'proposed')`);
    return {
      tool: 'unreconciled_bank_lines', answer: `${n.n} bank line(s) are not yet reconciled (net ${fmtMoney(n.t, user.baseCurrency)}).`,
      table: { columns: ['Date', 'Description', 'Amount', 'Status'], rows: rows.map((r) => [r.txn_date, r.description, fmtMoney(r.amount, user.baseCurrency), r.status]) },
      citations: rows.map((r) => ({ type: 'bank_transaction', id: r.bank_txn_id, label: `${r.txn_date} ${r.description}` })),
    };
  }

  private async pnl(q: Q, user: AuthUser, p: Period): Promise<Answer> {
    const r = await q.one(`SELECT coalesce(sum(base_credit - base_debit) FILTER (WHERE account_type = 'R'), 0) AS revenue,
                                  coalesce(sum(base_debit - base_credit) FILTER (WHERE account_type = 'X'), 0) AS expenses
                             FROM v_ledger_lines WHERE entry_date BETWEEN $1 AND $2`, [p.from, p.to]);
    const top = await q.many(`SELECT account_id, account_code, account_name, sum(base_credit - base_debit) AS v FROM v_ledger_lines
                               WHERE account_type = 'R' AND entry_date BETWEEN $1 AND $2 GROUP BY 1, 2, 3 ORDER BY v DESC`, [p.from, p.to]);
    const profit = Number(r.revenue) - Number(r.expenses);
    return {
      tool: 'profit_and_loss', period: p,
      answer: `For ${p.label} (${p.from} to ${p.to}) revenue was ${fmtMoney(r.revenue, user.baseCurrency)}, expenses ${fmtMoney(r.expenses, user.baseCurrency)}, giving a ${profit >= 0 ? 'profit' : 'loss'} of ${fmtMoney(Math.abs(profit), user.baseCurrency)}.`,
      table: { columns: ['Revenue account', 'Amount'], rows: top.map((x) => [`${x.account_code} ${x.account_name}`, fmtMoney(x.v, user.baseCurrency)]) },
      citations: top.map((x) => ({ type: 'account', id: x.account_id, label: `${x.account_code} ${x.account_name}` })),
    };
  }

  private async spend(q: Q, user: AuthUser, t: string, p: Period): Promise<Answer> {
    const accounts = await q.many(`SELECT account_id, code, name FROM account WHERE type = 'X' AND is_postable`);
    const words = t.replace(/[^a-z ]/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !['spend', 'spent', 'much', 'what', 'versus', 'budget', 'last', 'this', 'quarter', 'month', 'year', 'with', 'compared', 'expense', 'expenses', 'cost', 'costs'].includes(w));
    const match = accounts.filter((a) => words.some((w) => a.name.toLowerCase().includes(w.replace(/s$/, ''))));
    const ids = match.length ? match.map((a) => a.account_id) : accounts.map((a) => a.account_id);
    const rows = await q.many(`SELECT account_id, account_code, account_name, sum(base_debit - base_credit) AS v FROM v_ledger_lines
                                WHERE account_id = ANY($1) AND entry_date BETWEEN $2 AND $3 GROUP BY 1, 2, 3 ORDER BY v DESC LIMIT 12`, [ids, p.from, p.to]);
    const total = rows.reduce((s, r) => s + Number(r.v), 0);
    let budgetText = '';
    if (/budget/.test(t) && has(user, 'budget.read')) {
      const bud = await q.one(`SELECT coalesce(sum(bl.amount), 0) AS b FROM budget_line bl JOIN budget bg USING (budget_id) CROSS JOIN organization o
                                WHERE bg.status = 'published' AND bl.account_id = ANY($1)
                                  AND make_date(bg.fiscal_year, 1, 1) + ((bl.period - 1) * interval '1 month') BETWEEN date_trunc('month', $2::date) AND $3::date`, [ids, p.from, p.to]);
      const diff = total - Number(bud.b);
      budgetText = Number(bud.b) ? ` Budget for the same months was ${fmtMoney(bud.b, user.baseCurrency)}, so spend is ${fmtMoney(Math.abs(diff), user.baseCurrency)} ${diff > 0 ? 'over' : 'under'} budget (${((diff / Number(bud.b)) * 100).toFixed(1)}%).` : ' No published budget covers that period.';
    }
    const subject = match.length ? match.map((a) => a.name.toLowerCase()).join(', ') : 'all operating expenses';
    return {
      tool: 'spend_by_account', period: p,
      answer: `Spend on ${subject} for ${p.label} (${p.from} to ${p.to}) was ${fmtMoney(total, user.baseCurrency)}.${budgetText}`,
      table: { columns: ['Account', 'Amount'], rows: rows.map((r) => [`${r.account_code} ${r.account_name}`, fmtMoney(r.v, user.baseCurrency)]) },
      citations: rows.map((r) => ({ type: 'account', id: r.account_id, label: `${r.account_code} ${r.account_name}` })),
    };
  }

  private async alerts(q: Q): Promise<Answer> {
    const rows = await q.many(`SELECT p.pred_id, p.score, i.invoice_id, i.number, c.name, p.explanation->'reasons'->0->>'text' AS reason FROM ai_prediction p
                                JOIN invoice i ON i.invoice_id = p.target_id JOIN contact c USING (contact_id)
                               WHERE p.kind = 'anomaly' AND p.outcome = 'pending' ORDER BY p.score DESC LIMIT 10`);
    return {
      tool: 'anomaly_alerts', answer: rows.length ? `${rows.length} bill(s) are flagged for review. Highest risk: ${rows[0].number} from ${rows[0].name} — ${rows[0].reason}.` : 'No open anomaly alerts.',
      table: { columns: ['Bill', 'Supplier', 'Risk', 'Main reason'], rows: rows.map((r) => [r.number, r.name, `${Math.round(Number(r.score) * 100)}%`, r.reason ?? '']) },
      citations: rows.map((r) => ({ type: 'bill', id: r.invoice_id, label: r.number })),
    };
  }
}
