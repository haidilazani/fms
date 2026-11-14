import { BadRequestException, ConflictException, ForbiddenException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { has, ReqCtx } from '../../common/auth';
import { DbService, Q } from '../../common/db.service';
import { LedgerService } from '../../common/ledger.service';
import { D, PostingLine, r2, r4, s2, s4 } from '../../common/money';
import { Filters } from '../../common/sql';
import { AiService } from '../ai/ai.service';

export type Dir = 'AP' | 'AR';
export const PERMS = {
  AP: { read: 'ap.bill.read', create: 'ap.bill.create', approve: 'ap.bill.approve', post: 'ap.bill.post', void: 'ap.bill.void', pay: 'ap.payment.create' },
  AR: { read: 'ar.invoice.read', create: 'ar.invoice.create', approve: 'ar.invoice.approve', post: 'ar.invoice.post', void: 'ar.invoice.void', pay: 'ar.payment.record' },
} as const;
const NOUN = { AP: 'bill', AR: 'invoice' };
const ACTION = { AP: 'ap.bill', AR: 'ar.invoice' };

export interface DocLineInput { description: string; accountId?: number | null; taxCodeId?: number | null; qty: string; unitPrice: string; classificationCode?: string }
export interface DocInput {
  contactId: number; issueDate: string; dueDate?: string | null; reference?: string | null; currency?: string; fxRate?: string | null;
  notes?: string | null; kind?: 'invoice' | 'credit_note'; originalInvoiceId?: number | null; documentId?: number | null; lines: DocLineInput[];
}

@Injectable()
export class InvoicesService {
  constructor(private readonly db: DbService, private readonly ledger: LedgerService, private readonly access: AccessService,
              private readonly audit: AuditService, private readonly ai: AiService) {}

  // ------------------------------------------------------------------ queries
  async list(ctx: ReqCtx, dir: Dir, f: { status?: string; contactId?: number; search?: string; overdue?: boolean; page: number; pageSize: number }) {
    return this.db.tx(ctx, async (q) => {
      const w = new Filters().add('i.direction = ?', dir).add('i.status = ?', f.status).add('i.contact_id = ?', f.contactId)
        .add('(i.number ILIKE ? OR i.reference ILIKE ? OR c.name ILIKE ?)', f.search ? `%${f.search}%` : undefined);
      if (f.overdue) w.raw(`i.status = 'posted' AND i.due_date < current_date`);
      const total = await q.one(`SELECT count(*)::int AS n FROM invoice i JOIN contact c USING (contact_id) ${w.sql}`, w.params);
      const rows = await q.many(`
        SELECT i.invoice_id, i.number, i.reference, i.kind, i.issue_date, i.due_date, i.currency, i.total, i.amount_paid, i.status,
               i.einvoice_status, c.name AS contact_name, i.created_at, (i.total - i.amount_paid) AS balance_due,
               CASE WHEN i.status = 'posted' AND i.due_date < current_date THEN current_date - i.due_date ELSE 0 END AS days_overdue,
               (SELECT json_build_object('risk', p.score, 'outcome', p.outcome) FROM ai_prediction p
                 WHERE p.kind = 'anomaly' AND p.target_type = 'invoice' AND p.target_id = i.invoice_id AND p.outcome <> 'superseded'
                 ORDER BY p.pred_id DESC LIMIT 1) AS anomaly
          FROM invoice i JOIN contact c USING (contact_id) ${w.sql}
         ORDER BY i.issue_date DESC, i.invoice_id DESC ${w.page(f.page, f.pageSize)}`, w.params);
      const counts = await q.many(`SELECT status, count(*)::int AS n FROM invoice WHERE direction = $1 GROUP BY status`, [dir]);
      return { total: total.n, page: f.page, pageSize: f.pageSize, rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
    });
  }

  async get(ctx: ReqCtx, dir: Dir, id: number) {
    return this.db.tx(ctx, async (q) => {
      const doc = await this.load(q, dir, id);
      const lines = await q.many(`
        SELECT l.*, a.code AS account_code, a.name AS account_name, t.code AS tax_code, t.rate AS tax_rate,
               (SELECT json_build_object('pred_id', p.pred_id, 'top_k', p.top_k, 'explanation', p.explanation, 'score', p.score, 'outcome', p.outcome)
                  FROM ai_prediction p WHERE p.kind = 'categorisation' AND p.target_type = 'invoice_line' AND p.target_id = l.line_id
                   AND p.outcome NOT IN ('superseded') ORDER BY p.pred_id DESC LIMIT 1) AS suggestion
          FROM invoice_line l LEFT JOIN account a USING (account_id) LEFT JOIN tax_code t USING (tax_code_id)
         WHERE l.invoice_id = $1 ORDER BY l.line_no`, [id]);
      const payments = await q.many(`SELECT p.*, b.bank_name, b.account_name, e.entry_no, u.full_name AS created_by_name
                                       FROM payment p JOIN bank_account b USING (bank_account_id) LEFT JOIN journal_entry e ON e.entry_id = p.entry_id
                                       LEFT JOIN app_user u ON u.user_id = p.created_by WHERE p.invoice_id = $1 ORDER BY p.paid_date`, [id]);
      const documents = await q.many('SELECT doc_id, filename, mime_type, size_bytes, extraction_status, created_at FROM document WHERE invoice_id = $1', [id]);
      const anomaly = await q.maybe(`SELECT p.*, u.full_name AS reviewed_by_name FROM ai_prediction p LEFT JOIN app_user u ON u.user_id = p.reviewed_by
                                      WHERE p.kind = 'anomaly' AND p.target_type = 'invoice' AND p.target_id = $1 AND p.outcome <> 'superseded'
                                      ORDER BY p.pred_id DESC LIMIT 1`, [id]);
      const einvoice = await q.many('SELECT submission_id, status, rule_version, document_uuid, long_id, validation, submitted_at FROM einvoice_submission WHERE invoice_id = $1 ORDER BY submission_id DESC', [id]);
      const audit = await q.many(`SELECT a.seq, a.action, a.after, a.created_at, u.full_name FROM audit_log a LEFT JOIN app_user u ON u.user_id = a.user_id
                                    WHERE a.entity = 'invoice' AND a.entity_id = $1 ORDER BY a.seq`, [String(id)]);
      return { ...doc, lines, payments, documents, anomaly, einvoice, audit, actions: await this.actions(q, ctx, dir, doc, lines) };
    });
  }

  private async load(q: Q, dir: Dir, id: number) {
    return q.one(`
      SELECT i.*, c.name AS contact_name, c.tax_id AS contact_tin, c.email AS contact_email,
             cu.full_name AS created_by_name, su.full_name AS submitted_by_name, au.full_name AS approved_by_name, pu.full_name AS posted_by_name,
             e.entry_no, ve.entry_no AS void_entry_no, round(i.total * i.fx_rate, 2) AS total_base, o.number AS original_number
        FROM invoice i JOIN contact c USING (contact_id)
        LEFT JOIN app_user cu ON cu.user_id = i.created_by LEFT JOIN app_user su ON su.user_id = i.submitted_by
        LEFT JOIN app_user au ON au.user_id = i.approved_by LEFT JOIN app_user pu ON pu.user_id = i.posted_by
        LEFT JOIN journal_entry e ON e.entry_id = i.entry_id LEFT JOIN journal_entry ve ON ve.entry_id = i.void_entry_id
        LEFT JOIN invoice o ON o.invoice_id = i.original_invoice_id
       WHERE i.invoice_id = $1 AND i.direction = $2`, [id, dir], `${NOUN[dir]} not found`);
  }

  /** What the current user may do with this document, with the reason when an action is blocked (RBAC, ABAC, SoD). */
  private async actions(q: Q, ctx: ReqCtx, dir: Dir, d: any, lines: any[]) {
    const P = PERMS[dir], u = ctx.user;
    const totalBase = d.total_base;
    const block = async (perm: string, limitPerm: string | null, sod?: [string, (number | null)[]]) => {
      if (!has(u, perm)) return `Requires permission ${perm}`;
      if (limitPerm && !this.access.withinLimit(u, limitPerm, totalBase)) return `Above your ABAC limit for ${limitPerm}`;
      if (sod) return this.access.sodBlock(q, sod[0], ctx.userId, sod[1]);
      return null;
    };
    const res: Record<string, { allowed: boolean; reason?: string | null }> = {};
    const set = async (name: string, applicable: boolean, reason: Promise<string | null> | string | null) => {
      if (!applicable) return;
      const r = await reason;
      res[name] = { allowed: !r, reason: r };
    };
    await set('edit', ['draft', 'rejected'].includes(d.status), has(u, P.create) ? null : `Requires permission ${P.create}`);
    await set('submit', d.status === 'draft', has(u, P.create) ? (lines.some((l) => !l.account_id) ? 'Every line needs an account' : null) : `Requires permission ${P.create}`);
    await set('approve', d.status === 'pending_approval', block(P.approve, P.approve, ['SOD-D1', [d.created_by, d.submitted_by]]));
    await set('reject', d.status === 'pending_approval', block(P.approve, null, ['SOD-D1', [d.created_by, d.submitted_by]]));
    await set('post', d.status === 'approved', block(P.post, dir === 'AP' ? P.post : null));
    await set('pay', d.status === 'posted' && d.kind === 'invoice', block(P.pay, dir === 'AP' ? P.pay : null, dir === 'AP' ? ['SOD-D3', [d.approved_by]] : undefined));
    await set('void', d.status === 'posted' && D(d.amount_paid).isZero(), block(P.void, null));
    await set('einvoice', dir === 'AR' && ['posted', 'paid'].includes(d.status) && d.einvoice_status !== 'Valid', has(u, 'einvoice.submit') ? null : 'Requires permission einvoice.submit');
    return res;
  }

  // ------------------------------------------------------------------ create / edit
  private async computeLines(q: Q, lines: DocLineInput[]) {
    const taxIds = [...new Set(lines.map((l) => l.taxCodeId).filter((x): x is number => !!x))];
    const taxes = new Map((await q.many('SELECT tax_code_id, rate, is_active FROM tax_code WHERE tax_code_id = ANY($1)', [taxIds])).map((t) => [t.tax_code_id, t]));
    let sub = D(0), tax = D(0);
    const out = lines.map((l, i) => {
      if (D(l.qty).lte(0) || D(l.unitPrice).lt(0)) throw new BadRequestException(`Line ${i + 1}: quantity must be positive and price non-negative`);
      const t = l.taxCodeId ? taxes.get(l.taxCodeId) : null;
      if (l.taxCodeId && !t) throw new BadRequestException(`Line ${i + 1}: unknown tax code`);
      const amount = r2(D(l.qty).times(l.unitPrice));
      const taxAmt = t ? r2(amount.times(t.rate).div(100)) : D(0);
      sub = sub.plus(amount); tax = tax.plus(taxAmt);
      return { ...l, lineNo: i + 1, amount: s2(amount), taxAmount: s2(taxAmt) };
    });
    return { lines: out, subtotal: s2(sub), taxTotal: s2(tax), total: s2(sub.plus(tax)) };
  }

  private async writeLines(q: Q, ctx: ReqCtx, invoiceId: number, lines: Awaited<ReturnType<InvoicesService['computeLines']>>['lines']) {
    await q.exec('DELETE FROM invoice_line WHERE invoice_id = $1', [invoiceId]);
    for (const l of lines) {
      await q.exec(`INSERT INTO invoice_line (org_id, invoice_id, line_no, account_id, tax_code_id, description, qty, unit_price, amount, tax_amount, classification_code)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [ctx.orgId, invoiceId, l.lineNo, l.accountId ?? null, l.taxCodeId ?? null, l.description, l.qty, l.unitPrice, l.amount, l.taxAmount, l.classificationCode ?? '022']);
    }
  }

  async create(ctx: ReqCtx, dir: Dir, b: DocInput) {
    return this.db.tx(ctx, async (q) => {
      const org = await this.ledger.org(q);
      const contact = await q.one('SELECT contact_id, type, payment_terms_days, currency, is_active FROM contact WHERE contact_id = $1', [b.contactId], 'Contact not found');
      if (!contact.is_active) throw new UnprocessableEntityException('Contact is inactive');
      if (dir === 'AP' && contact.type === 'customer') throw new UnprocessableEntityException('Bills must be raised against a supplier');
      if (dir === 'AR' && contact.type === 'vendor') throw new UnprocessableEntityException('Invoices must be raised against a customer');
      const currency = b.currency ?? contact.currency ?? org.base_currency;
      const fx = currency === org.base_currency ? '1' : (b.fxRate ?? await this.ledger.fxRate(q, currency, b.issueDate));
      const due = b.dueDate ?? (await q.one(`SELECT ($1::date + $2::int)::text AS d`, [b.issueDate, contact.payment_terms_days])).d;
      const kind = b.kind ?? 'invoice';
      if (kind === 'credit_note') {
        if (!b.originalInvoiceId) throw new BadRequestException('A credit note must reference the original invoice');
        const o = await q.one('SELECT status, contact_id FROM invoice WHERE invoice_id = $1 AND direction = $2', [b.originalInvoiceId, dir], 'Original document not found');
        if (!['posted', 'paid'].includes(o.status) || o.contact_id !== b.contactId) throw new UnprocessableEntityException('Original must be a posted document of the same contact');
      }
      const calc = await this.computeLines(q, b.lines);
      const key = kind === 'credit_note' ? 'CN' : dir === 'AP' ? 'BILL' : 'INV';
      const number = (await q.one('SELECT next_doc_number($1, $2, $3) AS n', [ctx.orgId, key, `${key}-`])).n;
      const inv = await q.one(`INSERT INTO invoice (org_id, direction, kind, contact_id, number, reference, issue_date, due_date, currency, fx_rate, subtotal, tax_total, total, notes, original_invoice_id, created_by)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING invoice_id`,
        [ctx.orgId, dir, kind, b.contactId, number, b.reference ?? null, b.issueDate, due, currency, fx, calc.subtotal, calc.taxTotal, calc.total, b.notes ?? null, b.originalInvoiceId ?? null, ctx.userId]);
      await this.writeLines(q, ctx, inv.invoice_id, calc.lines);
      if (b.documentId) {
        await q.one('UPDATE document SET invoice_id = $2 WHERE doc_id = $1 AND invoice_id IS NULL RETURNING doc_id', [b.documentId, inv.invoice_id], 'Document not found or already linked');
      }
      await this.audit.log(q, ctx, `${ACTION[dir]}.create`, 'invoice', inv.invoice_id, { number, total: calc.total, currency, lines: calc.lines.length, documentId: b.documentId });
      return { invoiceId: inv.invoice_id, number };
    });
  }

  async update(ctx: ReqCtx, dir: Dir, id: number, b: DocInput) {
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (!['draft', 'rejected'].includes(d.status)) throw new ConflictException(`Only draft or rejected ${NOUN[dir]}s can be edited`);
      const org = await this.ledger.org(q);
      const currency = b.currency ?? d.currency;
      const fx = currency === org.base_currency ? '1' : (b.fxRate ?? await this.ledger.fxRate(q, currency, b.issueDate));
      const calc = await this.computeLines(q, b.lines);
      if (d.status === 'rejected') await q.exec(`UPDATE invoice SET status = 'draft' WHERE invoice_id = $1`, [id]);
      await q.exec(`UPDATE invoice SET contact_id = $2, reference = $3, issue_date = $4, due_date = $5, currency = $6, fx_rate = $7,
                      subtotal = $8, tax_total = $9, total = $10, notes = $11 WHERE invoice_id = $1`,
        [id, b.contactId, b.reference ?? null, b.issueDate, b.dueDate ?? d.due_date, currency, fx, calc.subtotal, calc.taxTotal, calc.total, b.notes ?? null]);
      await this.writeLines(q, ctx, id, calc.lines);
      await this.audit.log(q, ctx, `${ACTION[dir]}.update`, 'invoice', id, { total: calc.total, lines: calc.lines.length }, { total: d.total, status: d.status });
      return { ok: true };
    });
  }

  async remove(ctx: ReqCtx, dir: Dir, id: number) {
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'draft') throw new ConflictException('Only drafts can be deleted; reject or void instead');
      await q.exec(`UPDATE ai_prediction SET outcome = 'superseded' WHERE outcome = 'pending' AND ((target_type = 'invoice' AND target_id = $1)
                      OR (target_type = 'invoice_line' AND target_id IN (SELECT line_id FROM invoice_line WHERE invoice_id = $1)))`, [id]);
      await q.exec('DELETE FROM invoice WHERE invoice_id = $1', [id]);
      await this.audit.log(q, ctx, `${ACTION[dir]}.delete`, 'invoice', id, undefined, { number: d.number, total: d.total });
      return { ok: true };
    });
  }

  // ------------------------------------------------------------------ workflow (Figure 5.4)
  async submit(ctx: ReqCtx, dir: Dir, id: number) {
    const res = await this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'draft') throw new ConflictException(`Only drafts can be submitted (status ${d.status})`);
      const missing = await q.one('SELECT count(*)::int AS n FROM invoice_line WHERE invoice_id = $1 AND account_id IS NULL', [id]);
      if (missing.n) throw new UnprocessableEntityException(`${missing.n} line(s) have no account. Use "Suggest accounts" (AI) or pick one.`);
      const lines = await q.one('SELECT count(*)::int AS n FROM invoice_line WHERE invoice_id = $1', [id]);
      if (!lines.n) throw new UnprocessableEntityException('Add at least one line');
      await q.exec(`UPDATE invoice SET status = 'pending_approval', submitted_by = $2, submitted_at = now() WHERE invoice_id = $1`, [id, ctx.userId]);
      await this.audit.log(q, ctx, `${ACTION[dir]}.submit`, 'invoice', id, { status: 'pending_approval', total: d.total });
      await this.audit.emit(q, ctx, dir === 'AP' ? 'BillReceived' : 'InvoiceSubmitted', 'invoice', id, { number: d.number, total: d.total });
      return { ok: true };
    });
    // FR-13: score the bill for anomaly risk at the point of entry (advisory; failure does not block the workflow)
    let anomaly: unknown = null;
    if (dir === 'AP') {
      anomaly = await this.db.tx(ctx, (q) => this.ai.scoreBills(q, ctx, [id])).then((r) => r[0] ?? null).catch((e) => ({ unavailable: e?.response?.message ?? e?.message }));
    }
    return { ...res, anomaly };
  }

  async recall(ctx: ReqCtx, dir: Dir, id: number) {
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'pending_approval') throw new ConflictException('Only documents awaiting approval can be recalled');
      if (d.submitted_by !== ctx.userId && d.created_by !== ctx.userId) throw new ForbiddenException('Only the submitter can recall');
      await q.exec(`UPDATE invoice SET status = 'draft', submitted_by = NULL, submitted_at = NULL WHERE invoice_id = $1`, [id]);
      await this.audit.log(q, ctx, `${ACTION[dir]}.recall`, 'invoice', id, { status: 'draft' });
      return { ok: true };
    });
  }

  async approve(ctx: ReqCtx, dir: Dir, id: number, b: { acknowledgeRisk?: boolean; note?: string }) {
    const P = PERMS[dir];
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'pending_approval') throw new ConflictException(`Only documents awaiting approval can be approved (status ${d.status})`);
      await this.access.assertNotSame(q, 'SOD-D1', ctx.userId, [d.created_by, d.submitted_by], `You captured or submitted ${d.number} and cannot approve it`);
      this.access.assertLimit(ctx.user, P.approve, d.total_base, `${d.number}`);
      const alert = await q.maybe(`SELECT pred_id, score, explanation FROM ai_prediction WHERE kind = 'anomaly' AND target_type = 'invoice' AND target_id = $1 AND outcome = 'pending' ORDER BY pred_id DESC LIMIT 1`, [id]);
      if (alert && !b.acknowledgeRisk) {
        throw new ConflictException({ code: 'RISK_ACK_REQUIRED', message: `The anomaly detector flagged ${d.number} (risk ${(Number(alert.score) * 100).toFixed(0)}%). Review the reasons and confirm to approve anyway.`, alert });
      }
      await q.exec(`UPDATE invoice SET status = 'approved', approved_by = $2, approved_at = now() WHERE invoice_id = $1`, [id, ctx.userId]);
      if (alert) {
        await q.exec(`UPDATE ai_prediction SET outcome = 'rejected', final_label = 'normal', reviewed_by = $2, reviewed_at = now() WHERE pred_id = $1`, [alert.pred_id, ctx.userId]);
        await this.audit.log(q, ctx, 'ai.feedback', 'ai_prediction', alert.pred_id, { outcome: 'rejected', via: 'approval with risk acknowledgement', note: b.note });
      }
      await this.audit.log(q, ctx, `${ACTION[dir]}.approve`, 'invoice', id, { status: 'approved', total: d.total, riskAcknowledged: !!alert, note: b.note });
      await this.audit.emit(q, ctx, dir === 'AP' ? 'BillApproved' : 'InvoiceApproved', 'invoice', id, { number: d.number });
      return { ok: true };
    });
  }

  async reject(ctx: ReqCtx, dir: Dir, id: number, b: { reason: string }) {
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'pending_approval') throw new ConflictException('Only documents awaiting approval can be rejected');
      this.access.assertPerm(ctx.user, PERMS[dir].approve);
      await this.access.assertNotSame(q, 'SOD-D1', ctx.userId, [d.created_by, d.submitted_by], `You captured or submitted ${d.number} and cannot reject it`);
      await q.exec(`UPDATE invoice SET status = 'rejected', rejected_by = $2, rejected_at = now(), reject_reason = $3 WHERE invoice_id = $1`, [id, ctx.userId, b.reason]);
      await this.audit.log(q, ctx, `${ACTION[dir]}.reject`, 'invoice', id, { status: 'rejected', reason: b.reason });
      return { ok: true };
    });
  }

  /** Builds the journal for a document: detail lines + tax lines against the AP/AR control account. */
  private async postingLines(q: Q, d: any): Promise<PostingLine[]> {
    const ap = d.direction === 'AP';
    const detailDebit = (d.kind === 'credit_note') !== ap;
    const lines = await q.many(`SELECT l.*, t.account_id AS tax_account_id, t.code AS tax_code FROM invoice_line l LEFT JOIN tax_code t USING (tax_code_id) WHERE l.invoice_id = $1 ORDER BY l.line_no`, [d.invoice_id]);
    const side = (debit: boolean, v: string) => (debit ? { debit: v } : { credit: v });
    const out: PostingLine[] = [];
    for (const l of lines) {
      if (!l.account_id) throw new UnprocessableEntityException(`Line ${l.line_no} has no account`);
      out.push({ account_id: l.account_id, ...side(detailDebit, l.amount), description: l.description, currency: d.currency, fx_rate: d.fx_rate, tax_code_id: l.tax_code_id });
      if (D(l.tax_amount).gt(0)) {
        out.push({ account_id: l.tax_account_id ?? l.account_id, ...side(detailDebit, l.tax_amount), description: `${l.tax_code} on ${l.description}`.slice(0, 200), currency: d.currency, fx_rate: d.fx_rate, tax_code_id: l.tax_code_id });
      }
    }
    const control = await this.ledger.accountBySubtype(q, ap ? 'ap_control' : 'ar_control');
    out.push({ account_id: control, ...side(!detailDebit, s2(d.total)), description: `${d.number} ${d.contact_name}`, currency: d.currency, fx_rate: d.fx_rate, contact_id: d.contact_id });
    return out;
  }

  async post(ctx: ReqCtx, dir: Dir, id: number, b: { periodOverride?: boolean }) {
    const P = PERMS[dir];
    if (b.periodOverride) this.access.assertPerm(ctx.user, 'gl.period.override');
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'approved') throw new ConflictException(`Only approved documents can be posted (status ${d.status})`);
      if (dir === 'AP') this.access.assertLimit(ctx.user, P.post, d.total_base, d.number);
      if (b.periodOverride) await q.exec(`SELECT set_config('fms.period_override', 'on', true)`);
      const entry = await this.ledger.post(q, { date: d.issue_date, memo: `${dir === 'AP' ? 'Bill' : d.kind === 'credit_note' ? 'Credit note' : 'Invoice'} ${d.number} – ${d.contact_name}`,
        sourceType: dir === 'AP' ? 'ap_bill' : 'ar_invoice', sourceId: id, lines: await this.postingLines(q, d), currency: d.currency });
      await q.exec(`UPDATE invoice SET status = 'posted', entry_id = $2, posted_by = $3, posted_at = now() WHERE invoice_id = $1`, [id, entry, ctx.userId]);
      const h = await this.ledger.entryHeader(q, entry);
      await this.audit.log(q, ctx, `${ACTION[dir]}.post`, 'invoice', id, { status: 'posted', entry_id: entry, entry_no: h.entry_no, periodOverride: b.periodOverride || undefined });
      await this.audit.emit(q, ctx, dir === 'AP' ? 'BillPosted' : 'InvoiceIssued', 'invoice', id, { number: d.number, entry_id: entry });
      return { entryId: entry, entryNo: h.entry_no };
    });
  }

  async pay(ctx: ReqCtx, dir: Dir, id: number, b: { date: string; bankAccountId: number; amount?: string; method: string; reference?: string | null }) {
    const P = PERMS[dir];
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'posted' || d.kind !== 'invoice') throw new ConflictException('Payments can only be recorded against posted invoices/bills');
      const outstanding = D(d.total).minus(d.amount_paid);
      const amount = r2(b.amount ?? outstanding);
      if (amount.lte(0) || amount.gt(outstanding)) throw new UnprocessableEntityException(`Amount must be between 0.01 and the outstanding ${s2(outstanding)}`);
      if (dir === 'AP') {
        await this.access.assertNotSame(q, 'SOD-D3', ctx.userId, [d.approved_by], `You approved ${d.number} and cannot also pay it`);
        this.access.assertLimit(ctx.user, P.pay, amount.times(d.fx_rate), 'This payment');
      }
      const bank = await q.one('SELECT bank_account_id, gl_account_id, currency, bank_name FROM bank_account WHERE bank_account_id = $1 AND is_active', [b.bankAccountId], 'Bank account not found');
      const org = await this.ledger.org(q);
      if (bank.currency !== org.base_currency) throw new UnprocessableEntityException('Only base-currency bank accounts are supported for payments');
      const payFx = await this.ledger.fxRate(q, d.currency, b.date);
      const bankAmt = r2(amount.times(payFx));
      const ctrlBase = r4(amount.times(d.fx_rate));
      const ap = dir === 'AP';
      const control = await this.ledger.accountBySubtype(q, ap ? 'ap_control' : 'ar_control');
      const lines: PostingLine[] = [
        { account_id: control, [ap ? 'debit' : 'credit']: s2(amount), currency: d.currency, fx_rate: d.fx_rate, contact_id: d.contact_id, description: `Settle ${d.number}` },
        { account_id: bank.gl_account_id, [ap ? 'credit' : 'debit']: s2(bankAmt), currency: org.base_currency, fx_rate: 1, description: `${ap ? 'Payment to' : 'Receipt from'} ${d.contact_name}` },
      ];
      const diff = ap ? ctrlBase.minus(bankAmt) : bankAmt.minus(ctrlBase);          // positive = FX gain
      if (!diff.isZero()) lines.push({ account_id: await this.ledger.accountBySubtype(q, 'fx_gain_loss'), [diff.gt(0) ? 'credit' : 'debit']: s4(diff.abs()), currency: org.base_currency, fx_rate: 1, description: 'Realised FX difference' });
      const entry = await this.ledger.post(q, { date: b.date, memo: `${ap ? 'Payment' : 'Receipt'} ${d.number} – ${d.contact_name}`, sourceType: 'payment', sourceId: id, lines });
      const p = await q.one(`INSERT INTO payment (org_id, invoice_id, bank_account_id, direction, amount, paid_date, method, reference, entry_id, created_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING payment_id`,
        [ctx.orgId, id, bank.bank_account_id, ap ? 'out' : 'in', s2(amount), b.date, b.method, b.reference ?? d.number, entry, ctx.userId]);
      await this.audit.log(q, ctx, ap ? 'ap.payment.create' : 'ar.payment.record', 'payment', p.payment_id, { invoice: d.number, amount: s2(amount), bank: bank.bank_name, entry_id: entry });
      await this.audit.log(q, ctx, `${ACTION[dir]}.payment`, 'invoice', id, { payment_id: p.payment_id, amount: s2(amount) });
      await this.audit.emit(q, ctx, ap ? 'PaymentMade' : 'PaymentReceived', 'payment', p.payment_id, { invoice: d.number, amount: s2(amount) });
      return { paymentId: p.payment_id, entryId: entry };
    });
  }

  async void(ctx: ReqCtx, dir: Dir, id: number, b: { reason: string; date?: string; periodOverride?: boolean }) {
    if (b.periodOverride) this.access.assertPerm(ctx.user, 'gl.period.override');
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      if (d.status !== 'posted') throw new ConflictException('Only posted, unpaid documents can be voided');
      if (D(d.amount_paid).gt(0)) throw new ConflictException('Void the payments first');
      if (b.periodOverride) await q.exec(`SELECT set_config('fms.period_override', 'on', true)`);
      const rev = await this.ledger.reverse(q, d.entry_id, b.date ?? null, `Void ${d.number}: ${b.reason}`.slice(0, 300));
      await q.exec(`UPDATE invoice SET status = 'void', void_entry_id = $2, voided_by = $3, voided_at = now(), void_reason = $4 WHERE invoice_id = $1`, [id, rev, ctx.userId, b.reason]);
      await this.audit.log(q, ctx, `${ACTION[dir]}.void`, 'invoice', id, { status: 'void', reversal_entry_id: rev, reason: b.reason });
      await this.audit.emit(q, ctx, 'DocumentVoided', 'invoice', id, { number: d.number });
      return { reversalEntryId: rev };
    });
  }

  /** FR-12: AI account suggestions for the lines of a draft bill. */
  async suggest(ctx: ReqCtx, dir: Dir, id: number) {
    return this.db.tx(ctx, async (q) => {
      const d = await this.load(q, dir, id);
      const lines = await q.many('SELECT line_id, description FROM invoice_line WHERE invoice_id = $1 ORDER BY line_no', [id]);
      return this.ai.categorise(q, ctx, lines.map((l) => ({ targetType: 'invoice_line', targetId: l.line_id, text: `${d.contact_name} ${l.description}` })),
        { applyTo: ['draft', 'rejected'].includes(d.status) ? 'invoice_line' : null });
    });
  }
}
