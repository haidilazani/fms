import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe, Post, Put, Query, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { Ctx, has, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService, Q } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { LedgerService } from '../../common/ledger.service';
import { D, s2 } from '../../common/money';
import { StorageService } from '../../common/storage.service';
import { AiService } from '../ai/ai.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ExpenseBody = z.object({
  merchant: z.string().min(2).max(120), description: z.string().max(300).optional().default(''), date: isoDate,
  amount: z.union([z.string(), z.number()]).transform(String).refine((v) => /^\d+(\.\d{1,2})?$/.test(v) && Number(v) > 0, 'positive amount'),
  accountId: z.number().int().nullable().optional(),
});
const ReimburseBody = z.object({ expenseIds: z.array(z.number().int()).min(1).max(200), bankAccountId: z.number().int(), date: isoDate });

@Controller('v1/expenses')
export class ExpensesController {
  constructor(private readonly db: DbService, private readonly ledger: LedgerService, private readonly access: AccessService,
              private readonly audit: AuditService, private readonly ai: AiService, private readonly storage: StorageService) {}

  /** ABAC on ownership: everyone sees their own claims; expense.read.all / expense.approve see all. */
  @RequirePerm('expense.create', 'expense.read.all', 'expense.approve')
  @Get()
  list(@Ctx() ctx: ReqCtx, @Query('scope') scope = 'mine', @Query('status') status?: string) {
    const all = scope === 'all' && (has(ctx.user, 'expense.read.all') || has(ctx.user, 'expense.approve'));
    return this.db.tx(ctx, (q) => q.many(`
      SELECT x.*, u.full_name AS claimant, a.code AS account_code, a.name AS account_name, ap.full_name AS approved_by_name,
             (SELECT count(*) FROM document d WHERE d.expense_id = x.expense_id)::int AS receipts,
             (SELECT json_build_object('pred_id', p.pred_id, 'top_k', p.top_k, 'explanation', p.explanation) FROM ai_prediction p
               WHERE p.kind = 'categorisation' AND p.target_type = 'expense' AND p.target_id = x.expense_id AND p.outcome = 'pending' ORDER BY p.pred_id DESC LIMIT 1) AS suggestion
        FROM expense x JOIN app_user u USING (user_id) LEFT JOIN account a ON a.account_id = x.account_id LEFT JOIN app_user ap ON ap.user_id = x.approved_by
       WHERE ($1 OR x.user_id = $2) AND ($3::text IS NULL OR x.status = $3)
       ORDER BY x.expense_date DESC, x.expense_id DESC LIMIT 500`, [all, ctx.userId, status ?? null]));
  }

  private async own(q: Q, ctx: ReqCtx, id: number) {
    const x = await q.one('SELECT * FROM expense WHERE expense_id = $1', [id], 'Claim not found');
    if (x.user_id !== ctx.userId) throw new ForbiddenException('You can only change your own claims');
    return x;
  }

  @RequirePerm('expense.create')
  @Post()
  create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(ExpenseBody)) b: z.infer<typeof ExpenseBody>) {
    return this.db.tx(ctx, async (q) => {
      if (b.accountId) await this.ledger.assertPostable(q, [b.accountId]);
      const x = await q.one(`INSERT INTO expense (org_id, user_id, account_id, merchant, description, expense_date, amount) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING expense_id`,
        [ctx.orgId, ctx.userId, b.accountId ?? null, b.merchant, b.description, b.date, b.amount]);
      await this.audit.log(q, ctx, 'expense.create', 'expense', x.expense_id, { merchant: b.merchant, amount: b.amount });
      let suggestion = null;
      if (!b.accountId) suggestion = await this.ai.categorise(q, ctx, [{ targetType: 'expense', targetId: x.expense_id, text: `${b.merchant} ${b.description}` }], { applyTo: 'expense' }).catch(() => null);
      return { expenseId: x.expense_id, suggestion };
    });
  }

  @RequirePerm('expense.create')
  @Put(':id')
  update(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ExpenseBody)) b: z.infer<typeof ExpenseBody>) {
    return this.db.tx(ctx, async (q) => {
      const x = await this.own(q, ctx, id);
      if (!['draft', 'rejected'].includes(x.status)) throw new ConflictException('Only draft or rejected claims can be edited');
      if (b.accountId) await this.ledger.assertPostable(q, [b.accountId]);
      if (x.status === 'rejected') await q.exec(`UPDATE expense SET status = 'draft' WHERE expense_id = $1`, [id]);
      await q.exec(`UPDATE expense SET merchant = $2, description = $3, expense_date = $4, amount = $5, account_id = $6 WHERE expense_id = $1`,
        [id, b.merchant, b.description, b.date, b.amount, b.accountId ?? null]);
      await this.audit.log(q, ctx, 'expense.update', 'expense', id, b, { amount: x.amount, merchant: x.merchant });
      return { ok: true };
    });
  }

  @RequirePerm('expense.create')
  @Delete(':id')
  remove(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const x = await this.own(q, ctx, id);
      if (x.status !== 'draft') throw new ConflictException('Only drafts can be deleted');
      await q.exec(`UPDATE ai_prediction SET outcome = 'superseded' WHERE target_type = 'expense' AND target_id = $1 AND outcome = 'pending'`, [id]);
      await q.exec('DELETE FROM expense WHERE expense_id = $1', [id]);
      await this.audit.log(q, ctx, 'expense.delete', 'expense', id, undefined, { merchant: x.merchant, amount: x.amount });
      return { ok: true };
    });
  }

  @RequirePerm('expense.create')
  @Post(':id/receipt')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async receipt(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('file is required');
    return this.db.tx(ctx, async (q) => {
      await this.own(q, ctx, id);
      const s = this.storage.save(ctx.orgId, file);
      const d = await q.one(`INSERT INTO document (org_id, expense_id, filename, mime_type, size_bytes, sha256, storage_uri, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING doc_id`,
        [ctx.orgId, id, file.originalname.slice(0, 200), file.mimetype, s.size, s.sha256, s.uri, ctx.userId]);
      await this.audit.log(q, ctx, 'expense.receipt', 'expense', id, { doc_id: d.doc_id, sha256: s.sha256 });
      return { docId: d.doc_id };
    });
  }

  /** Policy checks (thesis Table 2.1 "policy checks") evaluated on submission. */
  private async policy(q: Q, x: any) {
    const o = await q.one('SELECT settings FROM organization');
    const p = { receiptRequiredAbove: 50, maxPerClaim: 2000, flagWeekend: true, ...(o.settings?.expensePolicy ?? {}) };
    const flags: { code: string; text: string }[] = [];
    const receipts = await q.one('SELECT count(*)::int AS n FROM document WHERE expense_id = $1', [x.expense_id]);
    if (D(x.amount).gt(p.receiptRequiredAbove) && !receipts.n) flags.push({ code: 'RECEIPT_REQUIRED', text: `Receipt required above RM ${s2(p.receiptRequiredAbove)}` });
    if (D(x.amount).gt(p.maxPerClaim)) flags.push({ code: 'OVER_LIMIT', text: `Above the RM ${s2(p.maxPerClaim)} per-claim policy limit` });
    const dow = new Date(`${x.expense_date}T00:00:00Z`).getUTCDay();
    if (p.flagWeekend && (dow === 0 || dow === 6)) flags.push({ code: 'WEEKEND', text: 'Expense dated on a weekend' });
    const dup = await q.maybe(`SELECT expense_id FROM expense WHERE user_id = $1 AND expense_id <> $2 AND amount = $3 AND abs(expense_date - $4::date) <= 3 AND status <> 'draft' LIMIT 1`,
      [x.user_id, x.expense_id, x.amount, x.expense_date]);
    if (dup) flags.push({ code: 'POSSIBLE_DUPLICATE', text: `Same amount as claim #${dup.expense_id} within 3 days` });
    return flags;
  }

  @RequirePerm('expense.create')
  @Post(':id/submit')
  submit(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const x = await this.own(q, ctx, id);
      if (x.status !== 'draft') throw new ConflictException('Only drafts can be submitted');
      if (!x.account_id) throw new BadRequestException('Choose an expense category (or accept the AI suggestion) before submitting');
      const flags = await this.policy(q, x);
      await q.exec(`UPDATE expense SET status = 'submitted', submitted_at = now(), policy_flags = $2 WHERE expense_id = $1`, [id, JSON.stringify(flags)]);
      await this.audit.log(q, ctx, 'expense.submit', 'expense', id, { amount: x.amount, flags: flags.map((f) => f.code) });
      await this.audit.emit(q, ctx, 'ClaimSubmitted', 'expense', id, { amount: x.amount });
      return { ok: true, flags };
    });
  }

  @RequirePerm('expense.approve')
  @Post(':id/approve')
  approve(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(z.object({ accountId: z.number().int().optional(), note: z.string().max(300).optional() }))) b: { accountId?: number; note?: string }) {
    return this.db.tx(ctx, async (q) => {
      const x = await q.one('SELECT x.*, u.full_name FROM expense x JOIN app_user u USING (user_id) WHERE expense_id = $1', [id], 'Claim not found');
      if (x.status !== 'submitted') throw new ConflictException('Only submitted claims can be approved');
      await this.access.assertNotSame(q, 'SOD-D2', ctx.userId, [x.user_id], 'You cannot approve your own claim');
      this.access.assertLimit(ctx.user, 'expense.approve', x.amount, 'This claim');
      const accountId = b.accountId ?? x.account_id;
      await this.ledger.assertPostable(q, [accountId]);
      const claims = await this.ledger.accountBySubtype(q, 'claims_payable');
      const entry = await this.ledger.post(q, { date: x.expense_date, memo: `Expense claim – ${x.merchant} (${x.full_name})`, sourceType: 'expense', sourceId: id, lines: [
        { account_id: accountId, debit: s2(x.amount), description: `${x.merchant}: ${x.description ?? ''}`.slice(0, 200) },
        { account_id: claims, credit: s2(x.amount), description: `Claim payable to ${x.full_name}` },
      ] });
      await q.exec(`UPDATE expense SET status = 'approved', approved_by = $2, approved_at = now(), entry_id = $3, account_id = $4 WHERE expense_id = $1`, [id, ctx.userId, entry, accountId]);
      await this.audit.log(q, ctx, 'expense.approve', 'expense', id, { entry_id: entry, amount: x.amount, note: b.note });
      await this.audit.emit(q, ctx, 'ClaimApproved', 'expense', id, { amount: x.amount });
      return { entryId: entry };
    });
  }

  @RequirePerm('expense.approve')
  @Post(':id/reject')
  reject(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(z.object({ reason: z.string().min(3).max(300) }))) b: { reason: string }) {
    return this.db.tx(ctx, async (q) => {
      const x = await q.one('SELECT * FROM expense WHERE expense_id = $1', [id], 'Claim not found');
      if (x.status !== 'submitted') throw new ConflictException('Only submitted claims can be rejected');
      await this.access.assertNotSame(q, 'SOD-D2', ctx.userId, [x.user_id], 'You cannot decide on your own claim');
      await q.exec(`UPDATE expense SET status = 'rejected', rejected_by = $2, rejected_at = now(), reject_reason = $3 WHERE expense_id = $1`, [id, ctx.userId, b.reason]);
      await this.audit.log(q, ctx, 'expense.reject', 'expense', id, { reason: b.reason });
      return { ok: true };
    });
  }

  @RequirePerm('expense.reimburse')
  @Post('reimburse')
  reimburse(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(ReimburseBody)) b: z.infer<typeof ReimburseBody>) {
    return this.db.tx(ctx, async (q) => {
      const claims = await q.many(`SELECT x.*, u.full_name FROM expense x JOIN app_user u USING (user_id) WHERE x.expense_id = ANY($1)`, [b.expenseIds]);
      if (claims.length !== b.expenseIds.length || claims.some((c) => c.status !== 'approved')) throw new ConflictException('All selected claims must be approved and not yet reimbursed');
      const bank = await q.one('SELECT gl_account_id, bank_account_id FROM bank_account WHERE bank_account_id = $1 AND is_active', [b.bankAccountId], 'Bank account not found');
      const payable = await this.ledger.accountBySubtype(q, 'claims_payable');
      const byUser = new Map<number, any[]>();
      for (const c of claims) byUser.set(c.user_id, [...(byUser.get(c.user_id) ?? []), c]);
      const entries = [];
      for (const [, list] of byUser) {
        const total = list.reduce((s, c) => s.plus(c.amount), D(0));
        const entry = await this.ledger.post(q, { date: b.date, memo: `Reimbursement – ${list[0].full_name}`, sourceType: 'reimbursement', sourceId: list[0].expense_id, lines: [
          { account_id: payable, debit: s2(total), description: `${list.length} claim(s) of ${list[0].full_name}` },
          { account_id: bank.gl_account_id, credit: s2(total), description: `Reimbursement ${list[0].full_name}` },
        ] });
        for (const c of list) {
          await q.exec(`INSERT INTO payment (org_id, expense_id, bank_account_id, direction, amount, paid_date, method, entry_id, created_by) VALUES ($1,$2,$3,'out',$4,$5,'bank_transfer',$6,$7)`,
            [ctx.orgId, c.expense_id, bank.bank_account_id, c.amount, b.date, entry, ctx.userId]);
          await q.exec(`UPDATE expense SET status = 'reimbursed', reimbursement_entry_id = $2 WHERE expense_id = $1`, [c.expense_id, entry]);
        }
        await this.audit.log(q, ctx, 'expense.reimburse', 'expense', list.map((c) => c.expense_id).join(','), { claimant: list[0].full_name, total: s2(total), entry_id: entry });
        entries.push({ claimant: list[0].full_name, total: s2(total), entryId: entry });
      }
      return { entries };
    });
  }
}
