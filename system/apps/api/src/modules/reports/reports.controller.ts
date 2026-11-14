import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { Ctx, has, ReqCtx, RequirePerm, Authenticated } from '../../common/auth';
import { DbService, Q } from '../../common/db.service';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const today = () => iso(new Date());
function dateParam(v: string | undefined, fallback: string) {
  if (v === undefined || v === '') return fallback;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new BadRequestException('Dates must be YYYY-MM-DD');
  return v;
}
const n = (v: unknown) => Number(v ?? 0);

/** Financial statements with drill-down (FR-17). All figures in base currency from posted entries. */
@Controller('v1/reports')
export class ReportsController {
  constructor(private readonly db: DbService) {}

  @RequirePerm('report.read')
  @Get('trial-balance')
  trialBalance(@Ctx() ctx: ReqCtx, @Query('asOf') asOf?: string) {
    const d = dateParam(asOf, today());
    return this.db.tx(ctx, async (q) => {
      const rows = await q.many(`
        SELECT a.account_id, a.code, a.name, a.type,
               coalesce(sum(l.base_debit), 0) AS debit, coalesce(sum(l.base_credit), 0) AS credit
          FROM account a LEFT JOIN v_ledger_lines l ON l.account_id = a.account_id AND l.entry_date <= $1
         WHERE a.is_postable GROUP BY a.account_id ORDER BY a.code`, [d]);
      const lines = rows.map((r) => {
        const net = n(r.debit) - n(r.credit);
        return { ...r, balanceDebit: net > 0 ? net : 0, balanceCredit: net < 0 ? -net : 0 };
      }).filter((r) => r.debit !== '0.0000' || r.credit !== '0.0000');
      const totals = lines.reduce((t, r) => ({ debit: t.debit + r.balanceDebit, credit: t.credit + r.balanceCredit }), { debit: 0, credit: 0 });
      return { asOf: d, lines, totals, balanced: Math.abs(totals.debit - totals.credit) < 0.005 };
    });
  }

  private async pnlFor(q: Q, from: string, to: string) {
    return q.many(`
      SELECT a.account_id, a.code, a.name, a.type, p.code AS group_code, p.name AS group_name,
             coalesce(sum(CASE WHEN a.type = 'R' THEN l.base_credit - l.base_debit ELSE l.base_debit - l.base_credit END), 0)::float AS amount
        FROM account a LEFT JOIN account p ON p.account_id = a.parent_id
        LEFT JOIN v_ledger_lines l ON l.account_id = a.account_id AND l.entry_date BETWEEN $1 AND $2
       WHERE a.type IN ('R', 'X') AND a.is_postable GROUP BY a.account_id, p.code, p.name ORDER BY a.code`, [from, to]);
  }

  @RequirePerm('report.read')
  @Get('profit-loss')
  profitLoss(@Ctx() ctx: ReqCtx, @Query('from') fromQ?: string, @Query('to') toQ?: string) {
    const t = new Date();
    const from = dateParam(fromQ, iso(new Date(Date.UTC(t.getUTCFullYear(), 0, 1))));
    const to = dateParam(toQ, today());
    const days = (Date.parse(to) - Date.parse(from)) / 86400000;
    const prevTo = iso(new Date(Date.parse(from) - 86400000));
    const prevFrom = iso(new Date(Date.parse(prevTo) - days * 86400000));
    return this.db.tx(ctx, async (q) => {
      const cur = await this.pnlFor(q, from, to);
      const prev = new Map((await this.pnlFor(q, prevFrom, prevTo)).map((r) => [r.account_id, r.amount]));
      const lines = cur.map((r) => ({ ...r, previous: prev.get(r.account_id) ?? 0 })).filter((r) => r.amount !== 0 || r.previous !== 0);
      const sum = (f: (r: any) => boolean, k: 'amount' | 'previous') => lines.filter(f).reduce((s, r) => s + r[k], 0);
      const sections = [
        { key: 'revenue', label: 'Revenue', filter: (r: any) => r.type === 'R' },
        { key: 'cost_of_sales', label: 'Cost of sales', filter: (r: any) => r.type === 'X' && r.group_code === '5000' },
        { key: 'operating_expenses', label: 'Operating expenses', filter: (r: any) => r.type === 'X' && r.group_code !== '5000' },
      ].map((s) => ({ key: s.key, label: s.label, lines: lines.filter(s.filter), total: sum(s.filter, 'amount'), previous: sum(s.filter, 'previous') }));
      const [rev, cos, opex] = sections;
      return {
        from, to, previousFrom: prevFrom, previousTo: prevTo, sections,
        grossProfit: rev.total - cos.total, grossProfitPrevious: rev.previous - cos.previous,
        netProfit: rev.total - cos.total - opex.total, netProfitPrevious: rev.previous - cos.previous - opex.previous,
      };
    });
  }

  @RequirePerm('report.read')
  @Get('balance-sheet')
  balanceSheet(@Ctx() ctx: ReqCtx, @Query('asOf') asOf?: string) {
    const d = dateParam(asOf, today());
    return this.db.tx(ctx, async (q) => {
      const org = await q.one('SELECT fiscal_year_start FROM organization');
      const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
      const fyStart = iso(new Date(Date.UTC(m >= org.fiscal_year_start ? y : y - 1, org.fiscal_year_start - 1, 1)));
      const rows = await q.many(`
        SELECT a.account_id, a.code, a.name, a.type, a.subtype,
               coalesce(sum(CASE WHEN a.type = 'A' THEN l.base_debit - l.base_credit ELSE l.base_credit - l.base_debit END), 0)::float AS amount
          FROM account a LEFT JOIN v_ledger_lines l ON l.account_id = a.account_id AND l.entry_date <= $1
         WHERE a.type IN ('A', 'L', 'E') AND a.is_postable GROUP BY a.account_id ORDER BY a.code`, [d]);
      const pl = await q.one(`SELECT coalesce(sum(base_credit - base_debit) FILTER (WHERE entry_date >= $2), 0)::float AS current_year,
                                     coalesce(sum(base_credit - base_debit) FILTER (WHERE entry_date < $2), 0)::float AS prior_years
                                FROM v_ledger_lines WHERE account_type IN ('R', 'X') AND entry_date <= $1`, [d, fyStart]);
      const lines = rows.filter((r) => r.amount !== 0);
      const assets = lines.filter((r) => r.type === 'A'), liabilities = lines.filter((r) => r.type === 'L');
      const equity = [...lines.filter((r) => r.type === 'E'),
        { account_id: null, code: '', name: 'Retained profits from prior years (not yet closed)', type: 'E', amount: pl.prior_years },
        { account_id: null, code: '', name: `Current year earnings (from ${fyStart})`, type: 'E', amount: pl.current_year }].filter((r) => r.amount !== 0);
      const total = (xs: any[]) => xs.reduce((s, r) => s + r.amount, 0);
      const A = total(assets), L = total(liabilities), E = total(equity);
      return { asOf: d, assets, liabilities, equity, totals: { assets: A, liabilities: L, equity: E, liabilitiesAndEquity: L + E }, balanced: Math.abs(A - L - E) < 0.01 };
    });
  }

  /** Direct method: every movement on cash/bank accounts classified by the counter-account's cash-flow category. */
  @RequirePerm('report.read')
  @Get('cash-flow')
  cashFlow(@Ctx() ctx: ReqCtx, @Query('from') fromQ?: string, @Query('to') toQ?: string) {
    const t = new Date();
    const from = dateParam(fromQ, iso(new Date(Date.UTC(t.getUTCFullYear(), 0, 1))));
    const to = dateParam(toQ, today());
    return this.db.tx(ctx, async (q) => {
      const rows = await q.many(`
        WITH cash AS (SELECT account_id FROM account WHERE cash_flow_category = 'cash'),
             e AS (SELECT l.entry_id, sum(l.base_debit - l.base_credit) AS cash_move FROM v_ledger_lines l
                    WHERE l.account_id IN (SELECT account_id FROM cash) AND l.entry_date BETWEEN $1 AND $2 GROUP BY l.entry_id HAVING sum(l.base_debit - l.base_credit) <> 0),
             o AS (SELECT l.entry_id, a.cash_flow_category AS cat, a.type, a.subtype, a.name, abs(l.base_debit - l.base_credit) AS w
                     FROM journal_line l JOIN account a USING (account_id) WHERE l.entry_id IN (SELECT entry_id FROM e) AND a.cash_flow_category <> 'cash'),
             tot AS (SELECT entry_id, sum(w) AS w FROM o GROUP BY entry_id)
        SELECT o.cat AS category,
               CASE WHEN o.subtype = 'ar_control' OR o.type = 'R' THEN 'Receipts from customers and other income'
                    WHEN o.subtype IN ('ap_control') THEN 'Payments to suppliers'
                    WHEN o.subtype IN ('statutory') OR o.name ILIKE '%salar%' THEN 'Payments to and for employees'
                    WHEN o.subtype IN ('claims_payable') THEN 'Staff claims reimbursed'
                    WHEN o.subtype IN ('tax_output') THEN 'Taxes paid'
                    WHEN o.type = 'X' THEN 'Other operating payments'
                    ELSE o.name END AS line,
               sum(e.cash_move * o.w / nullif(tot.w, 0))::float AS amount
          FROM e JOIN o USING (entry_id) JOIN tot USING (entry_id)
         GROUP BY 1, 2 ORDER BY 1, 2`, [from, to]);
      const opening = await q.one(`SELECT coalesce(sum(base_debit - base_credit), 0)::float AS v FROM v_ledger_lines WHERE entry_date < $1 AND account_id IN (SELECT account_id FROM account WHERE cash_flow_category = 'cash')`, [from]);
      const closing = await q.one(`SELECT coalesce(sum(base_debit - base_credit), 0)::float AS v FROM v_ledger_lines WHERE entry_date <= $1 AND account_id IN (SELECT account_id FROM account WHERE cash_flow_category = 'cash')`, [to]);
      const cats = ['operating', 'investing', 'financing'].map((c) => ({ category: c, lines: rows.filter((r) => r.category === c), total: rows.filter((r) => r.category === c).reduce((s, r) => s + r.amount, 0) }));
      const net = cats.reduce((s, c) => s + c.total, 0);
      return { from, to, categories: cats, netChange: net, opening: opening.v, closing: closing.v, reconciles: Math.abs(opening.v + net - closing.v) < 0.05 };
    });
  }

  @RequirePerm('report.read', 'ar.invoice.read', 'ap.bill.read')
  @Get('ageing')
  ageing(@Ctx() ctx: ReqCtx, @Query('type') type = 'AR', @Query('asOf') asOf?: string) {
    if (!['AR', 'AP'].includes(type)) throw new BadRequestException('type must be AR or AP');
    if (!has(ctx.user, 'report.read') && !has(ctx.user, type === 'AR' ? 'ar.invoice.read' : 'ap.bill.read')) throw new BadRequestException('Not allowed');
    const d = dateParam(asOf, today());
    return this.db.tx(ctx, async (q) => {
      const rows = await q.many(`
        SELECT i.invoice_id, i.number, i.kind, c.contact_id, c.name AS contact_name, i.issue_date, i.due_date,
               (CASE WHEN i.kind = 'credit_note' THEN -1 ELSE 1 END * round((i.total - i.amount_paid) * i.fx_rate, 2))::float AS balance,
               greatest(0, $2::date - i.due_date) AS days_overdue
          FROM invoice i JOIN contact c USING (contact_id)
         WHERE i.direction = $1 AND i.status = 'posted' AND i.total > i.amount_paid AND i.issue_date <= $2 ORDER BY c.name, i.due_date`, [type, d]);
      const bucket = (dd: number) => (dd <= 0 ? 'current' : dd <= 30 ? 'd1_30' : dd <= 60 ? 'd31_60' : dd <= 90 ? 'd61_90' : 'd90_plus');
      const byContact = new Map<number, any>();
      const totals: Record<string, number> = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0 };
      for (const r of rows) {
        const b = bucket(r.days_overdue);
        const e = byContact.get(r.contact_id) ?? { contactId: r.contact_id, name: r.contact_name, current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0, total: 0, documents: [] };
        e[b] += r.balance; e.total += r.balance; e.documents.push({ ...r, bucket: b });
        totals[b] += r.balance; totals.total += r.balance;
        byContact.set(r.contact_id, e);
      }
      return { type, asOf: d, contacts: [...byContact.values()].sort((a, b) => b.total - a.total), totals };
    });
  }
}

@Controller('v1/dashboard')
export class DashboardController {
  constructor(private readonly db: DbService) {}

  /** Role-aware dashboard: each block is only computed when the user may see the underlying data. */
  @Authenticated()
  @Get()
  dashboard(@Ctx() ctx: ReqCtx) {
    const u = ctx.user, can = (p: string) => has(u, p);
    return this.db.tx(ctx, async (q) => {
      const out: any = { user: u.fullName, roles: u.roles.map((r) => r.display_name) };
      if (can('bank.read') || can('report.read')) {
        out.cash = await q.many(`SELECT b.bank_account_id, b.bank_name, b.account_name, v.balance::float AS balance,
                                        (SELECT count(*)::int FROM bank_transaction t WHERE t.bank_account_id = b.bank_account_id AND t.status IN ('unmatched', 'proposed')) AS unreconciled
                                   FROM bank_account b JOIN v_account_balances v ON v.account_id = b.gl_account_id WHERE b.is_active`);
      }
      if (can('ar.invoice.read') || can('report.read')) {
        out.receivables = await q.one(`SELECT coalesce(sum(round(balance_due * i.fx_rate, 2)), 0)::float AS outstanding, coalesce(sum(round(balance_due * i.fx_rate, 2)) FILTER (WHERE days_overdue > 0), 0)::float AS overdue,
                                              count(*) FILTER (WHERE days_overdue > 0)::int AS overdue_count FROM v_open_items o JOIN invoice i USING (invoice_id) WHERE o.direction = 'AR'`);
      }
      if (can('ap.bill.read') || can('report.read')) {
        out.payables = await q.one(`SELECT coalesce(sum(round(balance_due * i.fx_rate, 2)), 0)::float AS outstanding,
                                           coalesce(sum(round(balance_due * i.fx_rate, 2)) FILTER (WHERE o.due_date <= current_date + 7), 0)::float AS due_7d,
                                           count(*) FILTER (WHERE o.due_date <= current_date + 7)::int AS due_7d_count FROM v_open_items o JOIN invoice i USING (invoice_id) WHERE o.direction = 'AP'`);
      }
      if (can('report.read')) {
        out.monthly = await q.many(`
          SELECT to_char(m, 'YYYY-MM') AS month,
                 coalesce((SELECT sum(base_credit - base_debit) FROM v_ledger_lines WHERE account_type = 'R' AND date_trunc('month', entry_date) = m), 0)::float AS revenue,
                 coalesce((SELECT sum(base_debit - base_credit) FROM v_ledger_lines WHERE account_type = 'X' AND date_trunc('month', entry_date) = m), 0)::float AS expenses
            FROM generate_series(date_trunc('month', current_date) - interval '11 months', date_trunc('month', current_date), interval '1 month') m`);
        out.expenseMix = await q.many(`SELECT a.name, sum(base_debit - base_credit)::float AS amount FROM v_ledger_lines l JOIN account a USING (account_id)
                                        WHERE l.account_type = 'X' AND l.entry_date >= date_trunc('month', current_date) - interval '2 months' GROUP BY a.name ORDER BY 2 DESC LIMIT 8`);
      }
      const tasks: any[] = [];
      const count = async (sql: string, p: unknown[] = []) => (await q.one(sql, p)).n as number;
      if (can('ap.bill.approve')) tasks.push({ key: 'bills_to_approve', label: 'Bills awaiting approval', href: '/payables?status=pending_approval',
        count: await count(`SELECT count(*)::int AS n FROM invoice WHERE direction = 'AP' AND status = 'pending_approval' AND coalesce(created_by, 0) <> $1 AND coalesce(submitted_by, 0) <> $1`, [u.userId]) });
      if (can('ar.invoice.approve')) tasks.push({ key: 'invoices_to_approve', label: 'Invoices awaiting approval', href: '/receivables?status=pending_approval',
        count: await count(`SELECT count(*)::int AS n FROM invoice WHERE direction = 'AR' AND status = 'pending_approval' AND coalesce(created_by, 0) <> $1 AND coalesce(submitted_by, 0) <> $1`, [u.userId]) });
      if (can('ap.bill.post') || can('ar.invoice.post')) tasks.push({ key: 'to_post', label: 'Approved documents to post', href: '/payables?status=approved', count: await count(`SELECT count(*)::int AS n FROM invoice WHERE status = 'approved'`) });
      if (can('expense.approve')) tasks.push({ key: 'claims', label: 'Expense claims to approve', href: '/expenses?scope=all&status=submitted', count: await count(`SELECT count(*)::int AS n FROM expense WHERE status = 'submitted' AND user_id <> $1`, [u.userId]) });
      if (can('ai.review')) tasks.push({ key: 'ai_queue', label: 'AI suggestions and alerts to review', href: '/ai', count: await count(`SELECT count(*)::int AS n FROM ai_prediction WHERE outcome = 'pending' AND kind IN ('categorisation', 'anomaly')`) });
      if (can('recon.manage')) tasks.push({ key: 'recon', label: 'Bank lines to reconcile', href: '/banking', count: await count(`SELECT count(*)::int AS n FROM bank_transaction WHERE status IN ('unmatched', 'proposed')`) });
      if (can('einvoice.submit')) tasks.push({ key: 'einvoice', label: 'Issued invoices without e-invoice', href: '/tax', count: await count(`SELECT count(*)::int AS n FROM invoice WHERE direction = 'AR' AND status IN ('posted', 'paid') AND coalesce(einvoice_status, '') <> 'Valid' AND issue_date >= '2025-08-01'`) });
      if (can('expense.create')) tasks.push({ key: 'my_claims', label: 'My claims in progress', href: '/expenses', count: await count(`SELECT count(*)::int AS n FROM expense WHERE user_id = $1 AND status IN ('draft', 'submitted', 'rejected')`, [u.userId]) });
      if (can('ai.model.manage')) tasks.push({ key: 'models', label: 'Candidate models awaiting decision', href: '/ai?tab=models', count: await count(`SELECT count(*)::int AS n FROM ml_model WHERE status = 'candidate'`) });
      out.tasks = tasks;
      if (can('ai.review') || can('ai.decision.read')) {
        out.alerts = await q.many(`SELECT p.pred_id, p.score::float AS risk, i.invoice_id, i.number, c.name AS supplier, i.total, p.explanation->'reasons'->0->>'text' AS reason
                                     FROM ai_prediction p JOIN invoice i ON i.invoice_id = p.target_id JOIN contact c USING (contact_id)
                                    WHERE p.kind = 'anomaly' AND p.outcome = 'pending' ORDER BY p.score DESC LIMIT 5`);
      }
      if (can('audit.read')) out.audit = await q.one(`SELECT count(*)::int AS records, max(seq) AS head_seq, max(created_at) AS last_at FROM audit_log`);
      return out;
    });
  }
}
