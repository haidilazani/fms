import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Headers, Param, ParseIntPipe, Patch, Post, Put, Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { Ctx, has, ReqCtx, RequirePerm } from '../../common/auth';
import { sha256 } from '../../common/crypto';
import { DbService, Q } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { LedgerService } from '../../common/ledger.service';
import { D, s2 } from '../../common/money';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const money = z.union([z.string(), z.number()]).transform(String).refine((v) => /^\d+(\.\d{1,4})?$/.test(v), 'amount with up to 4 decimals');

const AccountBody = z.object({
  code: z.string().regex(/^[0-9A-Z-]{2,12}$/), name: z.string().min(2).max(120), type: z.enum(['A', 'L', 'E', 'R', 'X']),
  parentId: z.number().int().nullable().optional(), subtype: z.string().max(40).nullable().optional(),
  cashFlowCategory: z.enum(['cash', 'operating', 'investing', 'financing']).optional(), isPostable: z.boolean().default(true),
  description: z.string().max(300).nullable().optional(),
});
const AccountPatch = AccountBody.partial().extend({ isActive: z.boolean().optional() });
const LineBody = z.object({
  accountId: z.number().int(), description: z.string().max(300).optional().nullable(),
  debit: money.optional(), credit: money.optional(), contactId: z.number().int().nullable().optional(), taxCodeId: z.number().int().nullable().optional(),
});
const JournalBody = z.object({
  date: isoDate, memo: z.string().min(2).max(300), currency: z.string().length(3).optional(), fxRate: money.optional(),
  lines: z.array(LineBody).min(2).max(200), post: z.boolean().default(false), periodOverride: z.boolean().default(false),
});
const PostBody = z.object({ periodOverride: z.boolean().default(false) });
const ReverseBody = z.object({ date: isoDate.optional(), memo: z.string().max(300).optional(), periodOverride: z.boolean().default(false) });
const PeriodStatus = z.object({ status: z.enum(['open', 'soft_closed', 'hard_closed']) });
const PeriodGen = z.object({ year: z.number().int().min(2000).max(2100) });
const FxBody = z.object({ currency: z.string().regex(/^[A-Z]{3}$/), date: isoDate, rate: money, source: z.string().max(60).default('manual') });
const ListQuery = z.object({
  status: z.enum(['draft', 'posted', 'reversed']).optional(), source: z.string().max(30).optional(), from: isoDate.optional(), to: isoDate.optional(),
  search: z.string().max(100).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const ACCOUNT_READERS = ['gl.account.read', 'ap.bill.create', 'ar.invoice.create', 'expense.create', 'expense.approve', 'budget.read', 'recon.manage', 'report.read', 'ai.review', 'tax.manage'];

@Controller('v1')
export class GlController {
  constructor(private readonly db: DbService, private readonly ledger: LedgerService, private readonly access: AccessService, private readonly audit: AuditService) {}

  // ------------------------------------------------------------------ chart of accounts (FR-01)
  @RequirePerm(...ACCOUNT_READERS)
  @Get('accounts')
  accounts(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`
      SELECT a.account_id, a.parent_id, a.code, a.name, a.type, a.subtype, a.cash_flow_category, a.is_postable, a.is_active, a.description,
             b.total_debit, b.total_credit, b.balance
        FROM account a JOIN v_account_balances b USING (account_id) ORDER BY a.code`));
  }

  @RequirePerm('gl.account.manage')
  @Post('accounts')
  createAccount(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(AccountBody)) b: z.infer<typeof AccountBody>) {
    return this.db.tx(ctx, async (q) => {
      if (b.parentId) {
        const p = await q.one('SELECT type, is_postable FROM account WHERE account_id = $1', [b.parentId], 'Parent account not found');
        if (p.type !== b.type) throw new UnprocessableEntityException('Child account must have the same type as its parent');
        if (p.is_postable) throw new UnprocessableEntityException('Parent must be a header (non-postable) account');
      }
      const r = await q.one(`INSERT INTO account (org_id, parent_id, code, name, type, subtype, cash_flow_category, is_postable, description)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING account_id`,
        [ctx.orgId, b.parentId ?? null, b.code, b.name, b.type, b.subtype ?? null, b.cashFlowCategory ?? (b.type === 'E' ? 'financing' : 'operating'), b.isPostable, b.description ?? null]);
      await this.audit.log(q, ctx, 'gl.account.create', 'account', r.account_id, b);
      return { accountId: r.account_id };
    });
  }

  @RequirePerm('gl.account.manage')
  @Patch('accounts/:id')
  patchAccount(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(AccountPatch)) b: z.infer<typeof AccountPatch>) {
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT * FROM account WHERE account_id = $1', [id], 'Account not found');
      if (b.isActive === false) {
        const bal = await q.one('SELECT balance FROM v_account_balances WHERE account_id = $1', [id]);
        if (!D(bal.balance).isZero()) throw new ConflictException('Only accounts with a zero balance can be deactivated');
      }
      await q.exec(`UPDATE account SET name = coalesce($2, name), subtype = coalesce($3, subtype), cash_flow_category = coalesce($4, cash_flow_category),
                      is_active = coalesce($5, is_active), description = coalesce($6, description), type = coalesce($7, type),
                      is_postable = coalesce($8, is_postable) WHERE account_id = $1`,
        [id, b.name ?? null, b.subtype ?? null, b.cashFlowCategory ?? null, b.isActive ?? null, b.description ?? null, b.type ?? null, b.isPostable ?? null]);
      await this.audit.log(q, ctx, 'gl.account.update', 'account', id, b, { name: before.name, type: before.type, is_active: before.is_active });
      return { ok: true };
    });
  }

  /** Drill-down: posted lines of one account with running balance (FR-17). */
  @RequirePerm('gl.journal.read', 'report.read')
  @Get('accounts/:id/ledger')
  accountLedger(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Query('from') from?: string, @Query('to') to?: string) {
    return this.db.tx(ctx, async (q) => {
      const acc = await q.one('SELECT account_id, code, name, type FROM account WHERE account_id = $1', [id], 'Account not found');
      const f = from ?? '1900-01-01', t = to ?? '2999-12-31';
      const sign = ['A', 'X'].includes(acc.type) ? 1 : -1;
      const opening = await q.one(`SELECT coalesce(sum(base_debit - base_credit), 0) AS v FROM v_ledger_lines WHERE account_id = $1 AND entry_date < $2`, [id, f]);
      const lines = await q.many(`
        SELECT line_id, entry_id, entry_no, entry_date, memo, description, source_type, source_id, entry_status, debit, credit, currency, base_debit, base_credit,
               $4::numeric * (sum(base_debit - base_credit) OVER (ORDER BY entry_date, entry_id, line_id) + $5::numeric) AS running_balance
          FROM v_ledger_lines WHERE account_id = $1 AND entry_date BETWEEN $2 AND $3
         ORDER BY entry_date, entry_id, line_id LIMIT 2000`, [id, f, t, sign, opening.v]);
      return { account: acc, opening: D(opening.v).times(sign).toFixed(4), lines };
    });
  }

  // ------------------------------------------------------------------ periods (FR-04)
  @RequirePerm('gl.account.read', 'gl.period.manage', 'gl.journal.create')
  @Get('periods')
  periods(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`
      SELECT p.*, u.full_name AS closed_by_name,
             (SELECT count(*) FROM journal_entry e WHERE e.status <> 'draft' AND e.entry_date BETWEEN p.start_date AND p.end_date) AS entries
        FROM accounting_period p LEFT JOIN app_user u ON u.user_id = p.closed_by ORDER BY p.start_date DESC`));
  }

  @RequirePerm('gl.period.manage')
  @Post('periods/:id/status')
  setPeriod(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(PeriodStatus)) b: z.infer<typeof PeriodStatus>) {
    return this.db.tx(ctx, async (q) => {
      const p = await q.one('SELECT * FROM accounting_period WHERE period_id = $1', [id], 'Period not found');
      const ok = (p.status === 'open' && b.status === 'soft_closed') || (p.status === 'soft_closed' && ['open', 'hard_closed'].includes(b.status));
      if (!ok) throw new ConflictException(`Cannot move period ${p.name} from ${p.status} to ${b.status}`);
      if (b.status === 'hard_closed') {
        const earlierOpen = await q.maybe(`SELECT name FROM accounting_period WHERE start_date < $1 AND status <> 'hard_closed' ORDER BY start_date LIMIT 1`, [p.start_date]);
        if (earlierOpen) throw new ConflictException(`Hard-close earlier periods first (${earlierOpen.name})`);
        const drafts = await q.one(`SELECT count(*)::int AS n FROM journal_entry WHERE status = 'draft' AND entry_date BETWEEN $1 AND $2`, [p.start_date, p.end_date]);
        if (drafts.n) throw new ConflictException(`${drafts.n} draft journal(s) dated in ${p.name} must be posted or deleted first`);
      }
      await q.exec(`UPDATE accounting_period SET status = $2, closed_by = CASE WHEN $2 = 'open' THEN NULL ELSE $3::bigint END,
                      closed_at = CASE WHEN $2 = 'open' THEN NULL ELSE now() END WHERE period_id = $1`, [id, b.status, ctx.userId]);
      await this.audit.log(q, ctx, `gl.period.${b.status === 'open' ? 'reopen' : b.status}`, 'accounting_period', id, { name: p.name, status: b.status }, { status: p.status });
      return { ok: true };
    });
  }

  @RequirePerm('gl.period.manage')
  @Post('periods/generate')
  generatePeriods(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(PeriodGen)) b: z.infer<typeof PeriodGen>) {
    return this.db.tx(ctx, async (q) => {
      const n = await q.exec(`INSERT INTO accounting_period (org_id, name, start_date, end_date)
        SELECT $1, to_char(d, 'YYYY-MM'), d::date, (d + interval '1 month - 1 day')::date
          FROM generate_series(make_date($2, 1, 1), make_date($2, 12, 1), interval '1 month') d
        ON CONFLICT DO NOTHING`, [ctx.orgId, b.year]);
      await this.audit.log(q, ctx, 'gl.period.generate', 'accounting_period', b.year, { created: n });
      return { created: n };
    });
  }

  // ------------------------------------------------------------------ journal entries (FR-02, FR-03)
  @RequirePerm('gl.journal.read')
  @Get('journal-entries')
  list(@Ctx() ctx: ReqCtx, @Query(new ZodPipe(ListQuery)) f: z.infer<typeof ListQuery>) {
    return this.db.tx(ctx, async (q) => {
      const where: string[] = [], p: unknown[] = [];
      const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replaceAll('?', `$${p.length}`)); };
      if (f.status) add('e.status = ?', f.status);
      if (f.source) add('e.source_type = ?', f.source);
      if (f.from) add('e.entry_date >= ?', f.from);
      if (f.to) add('e.entry_date <= ?', f.to);
      if (f.search) add('(e.entry_no ILIKE ? OR e.memo ILIKE ?)', `%${f.search}%`);
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = await q.one(`SELECT count(*)::int AS n FROM journal_entry e ${w}`, p);
      p.push(f.pageSize, (f.page - 1) * f.pageSize);
      const rows = await q.many(`
        SELECT e.entry_id, e.entry_no, e.entry_date, e.memo, e.status, e.source_type, e.source_id, e.currency, e.total, e.reversal_of, e.reversed_by,
               e.created_at, e.posted_at, cu.full_name AS created_by_name, pu.full_name AS posted_by_name,
               (SELECT coalesce(sum(base_debit), 0) FROM journal_line l WHERE l.entry_id = e.entry_id) AS amount
          FROM journal_entry e LEFT JOIN app_user cu ON cu.user_id = e.created_by LEFT JOIN app_user pu ON pu.user_id = e.posted_by
          ${w} ORDER BY e.entry_date DESC, e.entry_id DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
      return { total: total.n, page: f.page, pageSize: f.pageSize, rows };
    });
  }

  @RequirePerm('gl.journal.read', 'report.read')
  @Get('journal-entries/:id')
  get(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const e = await q.one(`
        SELECT e.*, cu.full_name AS created_by_name, pu.full_name AS posted_by_name, r.entry_no AS reversal_of_no, rb.entry_no AS reversed_by_no
          FROM journal_entry e LEFT JOIN app_user cu ON cu.user_id = e.created_by LEFT JOIN app_user pu ON pu.user_id = e.posted_by
          LEFT JOIN journal_entry r ON r.entry_id = e.reversal_of LEFT JOIN journal_entry rb ON rb.entry_id = e.reversed_by
         WHERE e.entry_id = $1`, [id], 'Journal entry not found');
      const lines = await q.many(`SELECT l.*, a.code AS account_code, a.name AS account_name, c.name AS contact_name, t.code AS tax_code
                                    FROM journal_line l JOIN account a USING (account_id) LEFT JOIN contact c ON c.contact_id = l.contact_id
                                    LEFT JOIN tax_code t ON t.tax_code_id = l.tax_code_id WHERE l.entry_id = $1 ORDER BY l.line_no`, [id]);
      const source = await this.sourceLink(q, e.source_type, e.source_id);
      const matches = await q.many(`SELECT m.match_id, m.status, m.score, m.method, b.bank_txn_id, b.txn_date, b.amount, b.description
                                      FROM reconciliation_match m JOIN bank_transaction b USING (bank_txn_id) WHERE m.entry_id = $1 AND m.status <> 'rejected'`, [id]);
      const audit = await q.many(`SELECT a.seq, a.action, a.created_at, u.full_name FROM audit_log a LEFT JOIN app_user u ON u.user_id = a.user_id
                                    WHERE a.entity = 'journal_entry' AND a.entity_id = $1 ORDER BY a.seq`, [String(id)]);
      const canPost = e.status === 'draft' && has(ctx.user, 'gl.journal.post') && this.access.withinLimit(ctx.user, 'gl.journal.post', e.total ?? 0);
      return { ...e, lines, source, matches, audit, actions: { post: canPost, reverse: e.status === 'posted' && has(ctx.user, 'gl.journal.reverse') && ['manual', 'adjustment', 'opening'].includes(e.source_type) } };
    });
  }

  private async sourceLink(q: Q, type: string, id: number | null) {
    if (!id) return null;
    if (['ap_bill', 'ar_invoice', 'payment'].includes(type)) {
      const i = await q.maybe('SELECT invoice_id, direction, number, status FROM invoice WHERE invoice_id = $1', [id]);
      return i && { kind: i.direction === 'AP' ? 'bill' : 'invoice', id: i.invoice_id, label: `${i.number} (${i.status})` };
    }
    if (type === 'bank') {
      const b = await q.maybe('SELECT bank_txn_id, description, txn_date FROM bank_transaction WHERE bank_txn_id = $1', [id]);
      return b && { kind: 'bank_transaction', id: b.bank_txn_id, label: `${b.txn_date} ${b.description}` };
    }
    if (['expense', 'reimbursement'].includes(type)) return { kind: 'expense', id, label: `Expense claim #${id}` };
    if (type === 'reversal') {
      const r = await q.maybe('SELECT entry_id, entry_no FROM journal_entry WHERE entry_id = $1', [id]);
      return r && { kind: 'journal', id: r.entry_id, label: r.entry_no };
    }
    return null;
  }

  private lineTotals(lines: z.infer<typeof LineBody>[]) {
    let d = D(0), c = D(0);
    for (const l of lines) {
      const dv = D(l.debit ?? 0), cv = D(l.credit ?? 0);
      if (dv.gt(0) === cv.gt(0)) throw new BadRequestException('Each line needs either a debit or a credit amount');
      d = d.plus(dv); c = c.plus(cv);
    }
    return { d, c };
  }

  private async checkPostRights(q: Q, ctx: ReqCtx, entry: { total: Decimal.Value; created_by: number | null }, periodOverride: boolean) {
    this.access.assertPerm(ctx.user, 'gl.journal.post');
    this.access.assertLimit(ctx.user, 'gl.journal.post', entry.total, 'This journal');
    if (periodOverride) this.access.assertPerm(ctx.user, 'gl.period.override');
    const d4 = await this.access.rule(q, 'SOD-D4');
    if (d4 && D(entry.total).gt(d4.config?.threshold ?? 20000) && entry.created_by === ctx.userId) {
      throw new ForbiddenException({ code: 'SOD_VIOLATION', rule: 'SOD-D4',
        message: `Journals above ${s2(d4.config?.threshold ?? 20000)} must be posted by someone other than their creator (SOD-D4: ${d4.name}). It has been kept as a draft.` });
    }
  }

  @RequirePerm('gl.journal.create')
  @Post('journal-entries')
  async create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(JournalBody)) b: z.infer<typeof JournalBody>, @Headers('idempotency-key') idemKey?: string) {
    const { d, c } = this.lineTotals(b.lines);
    if (b.post && !d.eq(c)) throw new UnprocessableEntityException(`Entry is unbalanced: debits ${s2(d)} ≠ credits ${s2(c)}`);
    const run = async (q: Q) => {
      const org = await this.ledger.org(q);
      const currency = b.currency ?? org.base_currency;
      const fx = currency === org.base_currency ? '1' : (b.fxRate ?? await this.ledger.fxRate(q, currency, b.date));
      await this.ledger.assertPostable(q, b.lines.map((l) => l.accountId));
      const e = await q.one(`INSERT INTO journal_entry (org_id, entry_date, memo, source_type, currency, created_by) VALUES ($1, $2, $3, 'manual', $4, $5) RETURNING entry_id`,
        [ctx.orgId, b.date, b.memo, currency, ctx.userId]);
      let n = 0;
      for (const l of b.lines) {
        await q.exec(`INSERT INTO journal_line (org_id, entry_id, line_no, account_id, description, debit, credit, currency, fx_rate, contact_id, tax_code_id)
                      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [ctx.orgId, e.entry_id, ++n, l.accountId, l.description ?? null, l.debit ?? '0', l.credit ?? '0', currency, fx, l.contactId ?? null, l.taxCodeId ?? null]);
      }
      await this.audit.log(q, ctx, 'gl.journal.create', 'journal_entry', e.entry_id, { memo: b.memo, date: b.date, debit: s2(d), credit: s2(c), lines: b.lines.length });
      if (b.post) {
        const total = D(d).times(fx);
        await this.checkPostRights(q, ctx, { total, created_by: ctx.userId }, b.periodOverride);
        if (b.periodOverride) await q.exec(`SELECT set_config('fms.period_override', 'on', true)`);
        await q.exec('SELECT fms_post_draft($1)', [e.entry_id]);
        const h = await this.ledger.entryHeader(q, e.entry_id);
        await this.audit.log(q, ctx, 'gl.journal.post', 'journal_entry', e.entry_id, { entry_no: h.entry_no, total: h.total, periodOverride: b.periodOverride || undefined });
        await this.audit.emit(q, ctx, 'EntryPosted', 'journal_entry', e.entry_id, { entry_no: h.entry_no, total: h.total });
        return { entryId: e.entry_id, entryNo: h.entry_no, status: 'posted' };
      }
      return { entryId: e.entry_id, status: 'draft' };
    };
    if (!idemKey) return this.db.tx(ctx, run);
    // Idempotency-Key (thesis Table 5.4): the same key + same body returns the stored response; a different body is refused.
    if (!/^[\w-]{8,100}$/.test(idemKey)) throw new BadRequestException('Idempotency-Key must be 8-100 characters [A-Za-z0-9_-]');
    const reqHash = sha256(JSON.stringify(b));
    return this.db.tx(ctx, async (q) => {
      const ins = await q.maybe(`INSERT INTO idempotency_key (org_id, key, user_id, method, path, request_hash) VALUES ($1,$2,$3,'POST','/v1/journal-entries',$4)
                                 ON CONFLICT (org_id, key) DO NOTHING RETURNING key`, [ctx.orgId, idemKey, ctx.userId, reqHash]);
      if (!ins) {
        const prev = await q.one('SELECT request_hash, response FROM idempotency_key WHERE key = $1', [idemKey]);
        if (prev.request_hash !== reqHash) throw new UnprocessableEntityException('Idempotency-Key was already used with a different request body');
        return { ...prev.response, idempotentReplay: true };
      }
      const res = await run(q);
      await q.exec('UPDATE idempotency_key SET status_code = 201, response = $2 WHERE key = $1', [idemKey, JSON.stringify(res)]);
      return res;
    });
  }

  @RequirePerm('gl.journal.create')
  @Put('journal-entries/:id')
  update(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(JournalBody)) b: z.infer<typeof JournalBody>) {
    this.lineTotals(b.lines);
    return this.db.tx(ctx, async (q) => {
      const e = await q.one('SELECT * FROM journal_entry WHERE entry_id = $1', [id], 'Journal entry not found');
      if (e.status !== 'draft' || e.source_type !== 'manual') throw new ConflictException('Only draft manual journals can be edited');
      const fx = e.currency === (await this.ledger.org(q)).base_currency ? '1' : (b.fxRate ?? await this.ledger.fxRate(q, e.currency, b.date));
      await this.ledger.assertPostable(q, b.lines.map((l) => l.accountId));
      await q.exec('UPDATE journal_entry SET entry_date = $2, memo = $3 WHERE entry_id = $1', [id, b.date, b.memo]);
      await q.exec('DELETE FROM journal_line WHERE entry_id = $1', [id]);
      let n = 0;
      for (const l of b.lines) {
        await q.exec(`INSERT INTO journal_line (org_id, entry_id, line_no, account_id, description, debit, credit, currency, fx_rate, contact_id, tax_code_id)
                      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [ctx.orgId, id, ++n, l.accountId, l.description ?? null, l.debit ?? '0', l.credit ?? '0', e.currency, fx, l.contactId ?? null, l.taxCodeId ?? null]);
      }
      await this.audit.log(q, ctx, 'gl.journal.update', 'journal_entry', id, { memo: b.memo, date: b.date, lines: b.lines.length }, { memo: e.memo, date: e.entry_date });
      return { ok: true };
    });
  }

  @RequirePerm('gl.journal.create')
  @Delete('journal-entries/:id')
  remove(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const e = await q.one('SELECT status, memo, source_type FROM journal_entry WHERE entry_id = $1', [id], 'Journal entry not found');
      if (e.status !== 'draft' || e.source_type !== 'manual') throw new ConflictException('Only draft manual journals can be deleted');
      await q.exec('DELETE FROM journal_entry WHERE entry_id = $1', [id]);
      await this.audit.log(q, ctx, 'gl.journal.delete', 'journal_entry', id, undefined, { memo: e.memo });
      return { ok: true };
    });
  }

  @RequirePerm('gl.journal.post')
  @Post('journal-entries/:id/post')
  post(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(PostBody)) b: z.infer<typeof PostBody>) {
    return this.db.tx(ctx, async (q) => {
      const e = await q.one('SELECT * FROM journal_entry WHERE entry_id = $1', [id], 'Journal entry not found');
      if (e.status !== 'draft') throw new ConflictException(`Entry is already ${e.status}`);
      const t = await q.one('SELECT coalesce(sum(base_debit), 0) AS d FROM journal_line WHERE entry_id = $1', [id]);
      await this.checkPostRights(q, ctx, { total: t.d, created_by: e.created_by }, b.periodOverride);
      if (b.periodOverride) await q.exec(`SELECT set_config('fms.period_override', 'on', true)`);
      await q.exec('SELECT fms_post_draft($1)', [id]);
      const h = await this.ledger.entryHeader(q, id);
      await this.audit.log(q, ctx, 'gl.journal.post', 'journal_entry', id, { entry_no: h.entry_no, total: h.total, periodOverride: b.periodOverride || undefined });
      await this.audit.emit(q, ctx, 'EntryPosted', 'journal_entry', id, { entry_no: h.entry_no, total: h.total });
      return { entryNo: h.entry_no };
    });
  }

  @RequirePerm('gl.journal.reverse')
  @Post('journal-entries/:id/reverse')
  reverse(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ReverseBody)) b: z.infer<typeof ReverseBody>) {
    if (b.periodOverride) this.access.assertPerm(ctx.user, 'gl.period.override');
    return this.db.tx(ctx, async (q) => {
      const e = await q.one('SELECT * FROM journal_entry WHERE entry_id = $1', [id], 'Journal entry not found');
      if (!['manual', 'adjustment', 'opening'].includes(e.source_type)) {
        throw new ConflictException('Entries created by bills, invoices, payments or bank lines are corrected from their source document (e.g. void the bill)');
      }
      if (b.periodOverride) await q.exec(`SELECT set_config('fms.period_override', 'on', true)`);
      const rev = await this.ledger.reverse(q, id, b.date ?? null, b.memo ?? null);
      const h = await this.ledger.entryHeader(q, rev);
      await this.audit.log(q, ctx, 'gl.journal.reverse', 'journal_entry', id, { reversal_entry: h.entry_no, reversal_id: rev }, { status: 'posted' });
      await this.audit.emit(q, ctx, 'EntryReversed', 'journal_entry', id, { reversal_entry_id: rev });
      return { reversalEntryId: rev, reversalEntryNo: h.entry_no };
    });
  }

  // ------------------------------------------------------------------ exchange rates (FR-05)
  @RequirePerm('gl.account.read', 'gl.fx.manage', 'ap.bill.create', 'ar.invoice.create')
  @Get('fx-rates')
  fx(@Ctx() ctx: ReqCtx, @Query('currency') currency?: string) {
    return this.db.tx(ctx, (q) => q.many(`SELECT currency, rate_date, rate, source FROM fx_rate WHERE ($1::text IS NULL OR currency = $1) ORDER BY rate_date DESC, currency LIMIT 300`, [currency ?? null]));
  }

  @RequirePerm('gl.fx.manage')
  @Post('fx-rates')
  addFx(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(FxBody)) b: z.infer<typeof FxBody>) {
    return this.db.tx(ctx, async (q) => {
      await q.exec(`INSERT INTO fx_rate (org_id, currency, rate_date, rate, source) VALUES ($1,$2,$3,$4,$5)
                    ON CONFLICT (org_id, currency, rate_date) DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source`, [ctx.orgId, b.currency, b.date, b.rate, b.source]);
      await this.audit.log(q, ctx, 'gl.fx.set', 'fx_rate', `${b.currency}:${b.date}`, b);
      return { ok: true };
    });
  }
}
