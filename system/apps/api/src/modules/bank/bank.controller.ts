import {
  BadRequestException, Body, ConflictException, Controller, Get, Param, ParseIntPipe, Post, Query, UnprocessableEntityException, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { Ctx, has, ReqCtx, RequirePerm } from '../../common/auth';
import { bankFingerprint, encryptField } from '../../common/crypto';
import { DbService, Q } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { LedgerService } from '../../common/ledger.service';
import { MlClient } from '../../common/ml.client';
import { D, s2 } from '../../common/money';
import { Filters } from '../../common/sql';
import { AiService } from '../ai/ai.service';
import { detectAndParse } from './statement-parsers';

const BankBody = z.object({
  glAccountId: z.number().int(), bankName: z.string().min(2).max(80), accountName: z.string().min(2).max(120),
  accountNo: z.string().regex(/^[0-9 -]{6,30}$/), currency: z.string().regex(/^[A-Z]{3}$/).default('MYR'),
});
const TxnQ = z.object({
  status: z.string().max(20).optional(), search: z.string().max(100).optional(), from: z.string().optional(), to: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
const BookBody = z.object({ accountId: z.number().int(), description: z.string().max(300).optional(), predId: z.number().int().optional() });
const ManualBody = z.object({ bankTxnId: z.number().int(), entryId: z.number().int() });
const ProposeBody = z.object({ bankAccountId: z.number().int() });
const BANK_READERS = ['bank.read', 'recon.manage', 'ap.payment.create', 'ar.payment.record', 'expense.reimburse'];

@Controller('v1')
export class BankController {
  constructor(private readonly db: DbService, private readonly ledger: LedgerService, private readonly ml: MlClient, private readonly ai: AiService,
              private readonly audit: AuditService, private readonly access: AccessService) {}

  // ------------------------------------------------------------------ bank accounts
  @RequirePerm(...BANK_READERS)
  @Get('bank-accounts')
  accounts(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`
      SELECT b.bank_account_id, b.bank_name, b.account_name, b.account_no_last4, b.currency, b.is_active, a.account_id AS gl_account_id, a.code AS gl_code, a.name AS gl_name,
             v.balance AS ledger_balance,
             (SELECT coalesce(sum(amount), 0) FROM bank_transaction t WHERE t.bank_account_id = b.bank_account_id AND t.status <> 'excluded') AS statement_net,
             (SELECT count(*) FROM bank_transaction t WHERE t.bank_account_id = b.bank_account_id AND t.status IN ('unmatched', 'proposed'))::int AS unreconciled,
             (SELECT count(*) FROM reconciliation_match m JOIN bank_transaction t USING (bank_txn_id) WHERE t.bank_account_id = b.bank_account_id AND m.status = 'proposed')::int AS proposals,
             (SELECT max(txn_date) FROM bank_transaction t WHERE t.bank_account_id = b.bank_account_id) AS last_txn
        FROM bank_account b JOIN account a ON a.account_id = b.gl_account_id JOIN v_account_balances v ON v.account_id = a.account_id
       ORDER BY b.bank_account_id`));
  }

  @RequirePerm('bank.manage')
  @Post('bank-accounts')
  create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(BankBody)) b: z.infer<typeof BankBody>) {
    return this.db.tx(ctx, async (q) => {
      const a = await q.one('SELECT type, subtype, is_postable FROM account WHERE account_id = $1', [b.glAccountId], 'GL account not found');
      if (a.type !== 'A' || !a.is_postable || a.subtype !== 'bank') throw new UnprocessableEntityException('Link a postable asset account with subtype "bank"');
      const digits = b.accountNo.replace(/\D/g, '');
      const r = await q.one(`INSERT INTO bank_account (org_id, gl_account_id, bank_name, account_name, account_no_enc, account_no_last4, currency)
                             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING bank_account_id`, [ctx.orgId, b.glAccountId, b.bankName, b.accountName, encryptField(digits), digits.slice(-4), b.currency]);
      await this.audit.log(q, ctx, 'bank.account.create', 'bank_account', r.bank_account_id, { bankName: b.bankName, last4: digits.slice(-4) });
      return { bankAccountId: r.bank_account_id };
    });
  }

  @RequirePerm('bank.read', 'recon.manage')
  @Get('bank-accounts/:id/transactions')
  transactions(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Query(new ZodPipe(TxnQ)) f: z.infer<typeof TxnQ>) {
    return this.db.tx(ctx, async (q) => {
      const w = new Filters().add('t.bank_account_id = ?', id).add('t.status = ?', f.status).add('t.description ILIKE ?', f.search ? `%${f.search}%` : undefined)
        .add('t.txn_date >= ?', f.from).add('t.txn_date <= ?', f.to);
      const total = await q.one(`SELECT count(*)::int AS n FROM bank_transaction t ${w.sql}`, w.params);
      const rows = await q.many(`
        SELECT t.*, m.match_id, m.score, m.method, m.status AS match_status, e.entry_no, e.entry_id,
               (SELECT json_build_object('pred_id', p.pred_id, 'top_k', p.top_k, 'explanation', p.explanation, 'score', p.score)
                  FROM ai_prediction p WHERE p.kind = 'categorisation' AND p.target_type = 'bank_transaction' AND p.target_id = t.bank_txn_id AND p.outcome = 'pending'
                 ORDER BY p.pred_id DESC LIMIT 1) AS suggestion
          FROM bank_transaction t
          LEFT JOIN reconciliation_match m ON m.bank_txn_id = t.bank_txn_id AND m.status IN ('confirmed', 'proposed')
          LEFT JOIN journal_entry e ON e.entry_id = m.entry_id
          ${w.sql} ORDER BY t.txn_date DESC, t.bank_txn_id DESC ${w.page(f.page, f.pageSize)}`, w.params);
      return { total: total.n, rows };
    });
  }

  /** FR-10: import a statement; repeated imports are de-duplicated by fingerprint. Matching runs right after. */
  @RequirePerm('bank.import')
  @Post('bank-accounts/:id/statements')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  async importStatement(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('file is required');
    const { format, lines } = detectAndParse(file.originalname, file.buffer);
    const res = await this.db.tx(ctx, async (q) => {
      await q.one('SELECT 1 FROM bank_account WHERE bank_account_id = $1 AND is_active', [id], 'Bank account not found');
      const batch = await q.one(`INSERT INTO bank_import_batch (org_id, bank_account_id, filename, format, imported_by) VALUES ($1,$2,$3,$4,$5) RETURNING batch_id`,
        [ctx.orgId, id, file.originalname.slice(0, 200), format, ctx.userId]);
      let imported = 0, skipped = 0;
      for (const l of lines) {
        const fp = bankFingerprint(id, l.date, l.amount, l.description, l.reference);
        const n = await q.exec(`INSERT INTO bank_transaction (org_id, bank_account_id, batch_id, txn_date, amount, description, reference, fingerprint)
                                VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (org_id, bank_account_id, fingerprint) DO NOTHING`,
          [ctx.orgId, id, batch.batch_id, l.date, l.amount.toFixed(2), l.description, l.reference, fp]);
        n ? imported++ : skipped++;
      }
      await q.exec('UPDATE bank_import_batch SET rows_imported = $2, rows_skipped = $3 WHERE batch_id = $1', [batch.batch_id, imported, skipped]);
      await this.audit.log(q, ctx, 'bank.import', 'bank_import_batch', batch.batch_id, { filename: file.originalname, format, imported, skipped });
      await this.audit.emit(q, ctx, 'BankLinesImported', 'bank_account', id, { batch_id: batch.batch_id, imported });
      return { batchId: batch.batch_id, format, imported, skipped };
    });
    let matching: any = null;
    if (res.imported && has(ctx.user, 'recon.manage')) matching = await this.propose(ctx, { bankAccountId: id }).catch((e) => ({ error: e?.response?.message ?? e?.message }));
    return { ...res, matching };
  }

  // ------------------------------------------------------------------ reconciliation (FR-11)
  /** Runs the matcher (ML sidecar; tolerance rules if it is unavailable) and stores proposals for human confirmation. */
  @RequirePerm('recon.manage')
  @Post('reconciliation/propose')
  async propose(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(ProposeBody)) b: z.infer<typeof ProposeBody>) {
    const input = await this.db.tx(ctx, async (q) => {
      const bank = await q.many(`SELECT bank_txn_id AS id, txn_date::text AS date, amount::float AS amount, description FROM bank_transaction
                                  WHERE bank_account_id = $1 AND status IN ('unmatched', 'proposed') ORDER BY txn_date`, [b.bankAccountId]);
      const from = bank.length ? bank[0].date : null;
      const ledger = await this.ai.ledgerCandidates(q, b.bankAccountId, from);
      const st = await this.ai.settings(q);
      const matcher = await this.ai.production(q, 'matcher');
      return { bank, ledger, minScore: Number(st.reconMinScore ?? 0.62), matcher };
    });
    if (!input.bank.length) return { proposals: 0, unmatched: 0, method: null };
    let method: 'ml' | 'rule' = 'ml', result: { matches: any[]; unmatched_bank: any[] };
    try {
      result = await this.ml.post('/reconcile/match', { bank: input.bank, ledger: input.ledger, min_score: input.minScore, fee_tolerance: 3 }, 60000);
    } catch {
      method = 'rule';      // graceful degradation: exact amount within +-3 days (thesis baseline "tolerance rules")
      const used = new Set<number>(); const matches: any[] = [];
      for (const bl of input.bank) {
        const c = input.ledger.find((l: any) => !used.has(l.id) && Math.abs(l.amount - bl.amount) < 0.005 && Math.abs((Date.parse(bl.date) - Date.parse(l.date)) / 86400000) <= 3);
        if (c) { used.add(c.id); matches.push({ bank_id: bl.id, ledger_id: c.id, score: 0.8, components: { rule: 'exact amount, ±3 days' } }); }
      }
      result = { matches, unmatched_bank: input.bank.filter((x) => !matches.some((m) => m.bank_id === x.id)).map((x) => x.id) };
    }
    return this.db.tx(ctx, async (q) => {
      const ids = input.bank.map((x) => x.id);
      await q.exec(`DELETE FROM reconciliation_match WHERE status = 'proposed' AND bank_txn_id = ANY($1)`, [ids]);
      await q.exec(`UPDATE ai_prediction SET outcome = 'superseded' WHERE kind = 'reconciliation' AND outcome = 'pending' AND target_id = ANY($1)`, [ids]);
      await q.exec(`UPDATE bank_transaction SET status = 'unmatched' WHERE bank_txn_id = ANY($1) AND status = 'proposed'`, [ids]);
      for (const m of result.matches) {
        await q.exec(`INSERT INTO reconciliation_match (org_id, bank_txn_id, entry_id, score, method, components, status) VALUES ($1,$2,$3,$4,$5,$6,'proposed')`,
          [ctx.orgId, m.bank_id, m.ledger_id, Number(m.score).toFixed(4), method, JSON.stringify(m.components)]);
        await q.exec(`INSERT INTO ai_prediction (org_id, model_id, kind, target_type, target_id, label, score, explanation)
                      VALUES ($1,$2,'reconciliation','bank_transaction',$3,$4,$5,$6)`,
          [ctx.orgId, method === 'ml' ? input.matcher?.model_id ?? null : null, m.bank_id, String(m.ledger_id), Number(m.score).toFixed(4), JSON.stringify({ components: m.components, method })]);
        await q.exec(`UPDATE bank_transaction SET status = 'proposed' WHERE bank_txn_id = $1`, [m.bank_id]);
      }
      // lines with no ledger counterpart (fees, card spend, interest) get account suggestions for booking
      const left = await q.many(`SELECT bank_txn_id, description FROM bank_transaction WHERE bank_txn_id = ANY($1) AND status = 'unmatched'`, [ids]);
      let categorised = 0;
      try {
        const r = await this.ai.categorise(q, ctx, left.map((l) => ({ targetType: 'bank_transaction', targetId: l.bank_txn_id, text: l.description })));
        categorised = r.predictions.length;
      } catch { /* AI unavailable: lines stay for manual booking */ }
      await this.audit.log(q, ctx, 'recon.propose', 'bank_account', b.bankAccountId, { method, proposals: result.matches.length, unmatched: left.length, categorised });
      return { method, proposals: result.matches.length, unmatched: left.length, categorised };
    });
  }

  @RequirePerm('bank.read', 'recon.manage')
  @Get('reconciliation/proposals')
  proposals(@Ctx() ctx: ReqCtx, @Query('bankAccountId') bankAccountId?: string) {
    return this.db.tx(ctx, (q) => q.many(`
      SELECT m.match_id, m.score, m.method, m.components, m.proposed_at, b.bank_txn_id, b.txn_date, b.amount, b.description, b.reference,
             e.entry_id, e.entry_no, e.entry_date, e.memo, e.source_type, e.source_id,
             (SELECT sum(l.base_debit - l.base_credit) FROM journal_line l JOIN bank_account ba ON ba.gl_account_id = l.account_id
               WHERE l.entry_id = e.entry_id AND ba.bank_account_id = b.bank_account_id) AS ledger_amount
        FROM reconciliation_match m JOIN bank_transaction b USING (bank_txn_id) JOIN journal_entry e ON e.entry_id = m.entry_id
       WHERE m.status = 'proposed' AND ($1::bigint IS NULL OR b.bank_account_id = $1) ORDER BY m.score DESC, b.txn_date`, [bankAccountId ? Number(bankAccountId) : null]));
  }

  private async confirmInTx(q: Q, ctx: ReqCtx, matchId: number) {
    const m = await q.one(`SELECT m.*, b.amount AS bank_amount, b.txn_date, b.description, b.bank_account_id, ba.gl_account_id
                             FROM reconciliation_match m JOIN bank_transaction b USING (bank_txn_id) JOIN bank_account ba USING (bank_account_id)
                            WHERE m.match_id = $1 FOR UPDATE OF m`, [matchId], 'Match not found');
    if (m.status !== 'proposed') throw new ConflictException(`Match is already ${m.status}`);
    const led = await q.one(`SELECT coalesce(sum(base_debit - base_credit), 0) AS v FROM journal_line WHERE entry_id = $1 AND account_id = $2`, [m.entry_id, m.gl_account_id]);
    const diff = D(m.bank_amount).minus(led.v);                // negative: bank received less / paid more -> fee
    let adj: number | null = null;
    if (!diff.isZero()) {
      if (diff.abs().gt(3)) throw new UnprocessableEntityException(`Amounts differ by ${s2(diff.abs())}, more than the RM 3.00 fee tolerance`);
      const fees = await this.ledger.accountBySubtype(q, 'bank_fees');
      adj = await this.ledger.post(q, { date: m.txn_date, memo: `Bank charges on ${m.description}`.slice(0, 300), sourceType: 'bank', sourceId: m.bank_txn_id, lines: [
        { account_id: fees, [diff.lt(0) ? 'debit' : 'credit']: s2(diff.abs()), description: 'Bank charges (reconciliation difference)' },
        { account_id: m.gl_account_id, [diff.lt(0) ? 'credit' : 'debit']: s2(diff.abs()), description: 'Bank charges (reconciliation difference)' },
      ] });
    }
    await q.exec(`UPDATE reconciliation_match SET status = 'confirmed', confirmed_by = $2, confirmed_at = now(), adjustment_entry_id = $3 WHERE match_id = $1`, [matchId, ctx.userId, adj]);
    await q.exec(`DELETE FROM reconciliation_match WHERE status = 'proposed' AND match_id <> $1 AND (bank_txn_id = $2 OR entry_id = $3)`, [matchId, m.bank_txn_id, m.entry_id]);
    await q.exec(`UPDATE bank_transaction SET status = 'reconciled' WHERE bank_txn_id = $1`, [m.bank_txn_id]);
    await q.exec(`UPDATE payment SET bank_txn_id = $1 WHERE entry_id = $2 AND bank_txn_id IS NULL`, [m.bank_txn_id, m.entry_id]);
    await q.exec(`UPDATE ai_prediction SET outcome = 'accepted', final_label = label, reviewed_by = $2, reviewed_at = now()
                   WHERE kind = 'reconciliation' AND target_id = $1 AND label = $3 AND outcome = 'pending'`, [m.bank_txn_id, ctx.userId, String(m.entry_id)]);
    await this.audit.log(q, ctx, 'recon.confirm', 'reconciliation_match', matchId, { bank_txn_id: m.bank_txn_id, entry_id: m.entry_id, score: m.score, method: m.method, fee_adjustment_entry: adj });
    await this.audit.emit(q, ctx, 'MatchConfirmed', 'reconciliation_match', matchId, { bank_txn_id: m.bank_txn_id, entry_id: m.entry_id });
    return { adjustmentEntryId: adj };
  }

  @RequirePerm('recon.manage')
  @Post('reconciliation/matches/:id/confirm')
  confirm(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, (q) => this.confirmInTx(q, ctx, id));
  }

  /** Confirms every proposal at or above a score (the human still triggers it — SOD-D5). */
  @RequirePerm('recon.manage')
  @Post('reconciliation/confirm-batch')
  confirmBatch(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(z.object({ bankAccountId: z.number().int(), minScore: z.number().min(0.62).max(1) }))) b: { bankAccountId: number; minScore: number }) {
    return this.db.tx(ctx, async (q) => {
      const ids = await q.many(`SELECT m.match_id FROM reconciliation_match m JOIN bank_transaction t USING (bank_txn_id)
                                 WHERE m.status = 'proposed' AND t.bank_account_id = $1 AND m.score >= $2 ORDER BY m.score DESC`, [b.bankAccountId, b.minScore]);
      let n = 0;
      for (const r of ids) {
        const still = await q.maybe(`SELECT 1 FROM reconciliation_match WHERE match_id = $1 AND status = 'proposed'`, [r.match_id]);
        if (still) { await this.confirmInTx(q, ctx, r.match_id); n++; }
      }
      return { confirmed: n };
    });
  }

  @RequirePerm('recon.manage')
  @Post('reconciliation/matches/:id/reject')
  reject(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const m = await q.one(`SELECT * FROM reconciliation_match WHERE match_id = $1`, [id], 'Match not found');
      if (m.status === 'confirmed') {
        if (m.adjustment_entry_id) throw new ConflictException('This match booked a fee adjustment; reverse it before unmatching');
        await q.exec(`UPDATE reconciliation_match SET status = 'rejected' WHERE match_id = $1`, [id]);
        await q.exec(`UPDATE payment SET bank_txn_id = NULL WHERE bank_txn_id = $1`, [m.bank_txn_id]);
      } else {
        await q.exec(`UPDATE reconciliation_match SET status = 'rejected' WHERE match_id = $1`, [id]);
      }
      await q.exec(`UPDATE bank_transaction SET status = CASE WHEN EXISTS (SELECT 1 FROM reconciliation_match x WHERE x.bank_txn_id = $1 AND x.status = 'proposed') THEN 'proposed' ELSE 'unmatched' END
                     WHERE bank_txn_id = $1`, [m.bank_txn_id]);
      await q.exec(`UPDATE ai_prediction SET outcome = 'rejected', reviewed_by = $2, reviewed_at = now()
                     WHERE kind = 'reconciliation' AND target_id = $1 AND label = $3 AND outcome = 'pending'`, [m.bank_txn_id, ctx.userId, String(m.entry_id)]);
      await this.audit.log(q, ctx, m.status === 'confirmed' ? 'recon.unmatch' : 'recon.reject', 'reconciliation_match', id, { bank_txn_id: m.bank_txn_id, entry_id: m.entry_id });
      return { ok: true };
    });
  }

  @RequirePerm('recon.manage')
  @Get('bank-transactions/:id/candidates')
  candidates(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const t = await q.one('SELECT bank_account_id, txn_date::text AS d, amount FROM bank_transaction WHERE bank_txn_id = $1', [id], 'Bank line not found');
      const all = await this.ai.ledgerCandidates(q, t.bank_account_id, (await q.one(`SELECT ($1::date - 30)::text AS d`, [t.d])).d);
      return all.filter((c: any) => Math.sign(c.amount) === Math.sign(Number(t.amount)) && Math.abs(Math.abs(c.amount) - Math.abs(Number(t.amount))) <= 50)
        .sort((a: any, b: any) => Math.abs(a.amount - Number(t.amount)) - Math.abs(b.amount - Number(t.amount))).slice(0, 15);
    });
  }

  @RequirePerm('recon.manage')
  @Post('reconciliation/manual')
  manual(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(ManualBody)) b: z.infer<typeof ManualBody>) {
    return this.db.tx(ctx, async (q) => {
      const t = await q.one(`SELECT status FROM bank_transaction WHERE bank_txn_id = $1`, [b.bankTxnId], 'Bank line not found');
      if (t.status === 'reconciled') throw new ConflictException('Bank line is already reconciled');
      await q.exec(`DELETE FROM reconciliation_match WHERE status = 'proposed' AND bank_txn_id = $1`, [b.bankTxnId]);
      const m = await q.one(`INSERT INTO reconciliation_match (org_id, bank_txn_id, entry_id, score, method, components, status)
                             VALUES ($1,$2,$3,1,'manual','{"note":"matched manually"}','proposed') RETURNING match_id`, [ctx.orgId, b.bankTxnId, b.entryId]);
      return this.confirmInTx(q, ctx, m.match_id);
    });
  }

  /** Books an unmatched bank line (fee, card spend, interest) to an account and reconciles it; records categoriser feedback. */
  @RequirePerm('recon.manage')
  @Post('bank-transactions/:id/book')
  book(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(BookBody)) b: z.infer<typeof BookBody>) {
    return this.db.tx(ctx, async (q) => {
      const t = await q.one(`SELECT t.*, ba.gl_account_id FROM bank_transaction t JOIN bank_account ba USING (bank_account_id) WHERE t.bank_txn_id = $1 FOR UPDATE OF t`, [id], 'Bank line not found');
      if (t.status === 'reconciled' || t.status === 'excluded') throw new ConflictException(`Bank line is already ${t.status}`);
      await this.ledger.assertPostable(q, [b.accountId]);
      const out = D(t.amount).lt(0), amt = s2(D(t.amount).abs()), desc = b.description ?? t.description;
      const entry = await this.ledger.post(q, { date: t.txn_date, memo: desc, sourceType: 'bank', sourceId: id, lines: [
        { account_id: b.accountId, [out ? 'debit' : 'credit']: amt, description: desc },
        { account_id: t.gl_account_id, [out ? 'credit' : 'debit']: amt, description: desc },
      ] });
      await q.exec(`DELETE FROM reconciliation_match WHERE status = 'proposed' AND bank_txn_id = $1`, [id]);
      await q.exec(`INSERT INTO reconciliation_match (org_id, bank_txn_id, entry_id, score, method, components, status, confirmed_by, confirmed_at)
                    VALUES ($1,$2,$3,1,'manual','{"note":"booked from bank line"}','confirmed',$4,now())`, [ctx.orgId, id, entry, ctx.userId]);
      await q.exec(`UPDATE bank_transaction SET status = 'reconciled' WHERE bank_txn_id = $1`, [id]);
      const pred = await q.maybe(`SELECT pred_id, label FROM ai_prediction WHERE kind = 'categorisation' AND target_type = 'bank_transaction' AND target_id = $1 AND outcome = 'pending' ORDER BY pred_id DESC LIMIT 1`, [id]);
      if (pred) {
        const outcome = pred.label === String(b.accountId) ? 'accepted' : 'corrected';
        await q.exec(`UPDATE ai_prediction SET outcome = $2, final_label = $3, reviewed_by = $4, reviewed_at = now() WHERE pred_id = $1`, [pred.pred_id, outcome, String(b.accountId), ctx.userId]);
        await this.audit.log(q, ctx, 'ai.feedback', 'ai_prediction', pred.pred_id, { kind: 'categorisation', outcome, final_label: String(b.accountId) });
      }
      await this.audit.log(q, ctx, 'bank.book', 'bank_transaction', id, { entry_id: entry, account_id: b.accountId, amount: t.amount });
      return { entryId: entry };
    });
  }

  @RequirePerm('recon.manage')
  @Post('bank-transactions/:id/exclude')
  exclude(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(z.object({ reason: z.string().min(3).max(200) }))) b: { reason: string }) {
    return this.db.tx(ctx, async (q) => {
      const t = await q.one('SELECT status FROM bank_transaction WHERE bank_txn_id = $1', [id], 'Bank line not found');
      if (t.status === 'reconciled') throw new ConflictException('Reconciled lines cannot be excluded');
      await q.exec(`DELETE FROM reconciliation_match WHERE status = 'proposed' AND bank_txn_id = $1`, [id]);
      await q.exec(`UPDATE bank_transaction SET status = 'excluded' WHERE bank_txn_id = $1`, [id]);
      await this.audit.log(q, ctx, 'bank.exclude', 'bank_transaction', id, { reason: b.reason });
      return { ok: true };
    });
  }

  @RequirePerm('bank.read', 'recon.manage', 'report.read')
  @Get('reconciliation/summary')
  summary(@Ctx() ctx: ReqCtx, @Query('bankAccountId', ParseIntPipe) bankAccountId: number) {
    return this.db.tx(ctx, async (q) => {
      const b = await q.one(`SELECT b.*, v.balance AS ledger_balance FROM bank_account b JOIN v_account_balances v ON v.account_id = b.gl_account_id WHERE b.bank_account_id = $1`, [bankAccountId], 'Bank account not found');
      const s = await q.one(`SELECT
          coalesce(sum(amount) FILTER (WHERE status <> 'excluded'), 0) AS statement_movement,
          coalesce(sum(amount) FILTER (WHERE status IN ('unmatched', 'proposed')), 0) AS unreconciled_bank,
          count(*) FILTER (WHERE status = 'reconciled')::int AS reconciled, count(*) FILTER (WHERE status IN ('unmatched', 'proposed'))::int AS open,
          count(*) FILTER (WHERE status = 'excluded')::int AS excluded
        FROM bank_transaction WHERE bank_account_id = $1`, [bankAccountId]);
      const unmatchedLedger = await q.one(`
        SELECT count(*)::int AS n, coalesce(sum(v), 0) AS total FROM (
          SELECT e.entry_id, sum(l.base_debit - l.base_credit) AS v FROM journal_entry e JOIN journal_line l USING (entry_id)
           WHERE l.account_id = $1 AND e.status IN ('posted', 'reversed') AND e.source_type <> 'opening'
             AND NOT EXISTS (SELECT 1 FROM reconciliation_match m WHERE m.entry_id = e.entry_id AND m.status = 'confirmed')
             AND NOT EXISTS (SELECT 1 FROM reconciliation_match m WHERE m.adjustment_entry_id = e.entry_id)
           GROUP BY e.entry_id HAVING sum(l.base_debit - l.base_credit) <> 0) x`, [b.gl_account_id]);
      return { bankAccount: { id: b.bank_account_id, name: `${b.bank_name} – ${b.account_name}`, ledgerBalance: b.ledger_balance }, ...s, unmatchedLedger };
    });
  }
}
