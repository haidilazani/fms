import { Body, ConflictException, Controller, Get, Param, ParseIntPipe, Post, Put, UnprocessableEntityException } from '@nestjs/common';
import crypto from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService, Q } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { buildPayload, RULE_SET_VERSION, RULES, validate } from './einvoice.rules';

const TaxBody = z.object({
  code: z.string().regex(/^[A-Z0-9-]{1,12}$/), name: z.string().min(2).max(100), rate: z.number().min(0).max(100),
  appliesTo: z.enum(['sales', 'purchases', 'both']), einvoiceTaxType: z.enum(['01', '02', '03', '04', '05', '06', 'E']),
  accountId: z.number().int().nullable().optional(), isActive: z.boolean().default(true),
});

@Controller('v1')
export class TaxController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @RequirePerm('tax.read', 'tax.manage', 'ap.bill.create', 'ar.invoice.create', 'expense.create', 'recon.manage')
  @Get('tax-codes')
  list(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`SELECT t.*, a.code AS account_code, a.name AS account_name FROM tax_code t LEFT JOIN account a USING (account_id) ORDER BY t.code`));
  }

  @RequirePerm('tax.manage')
  @Post('tax-codes')
  create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(TaxBody)) b: z.infer<typeof TaxBody>) {
    return this.db.tx(ctx, async (q) => {
      const r = await q.one(`INSERT INTO tax_code (org_id, code, name, rate, applies_to, einvoice_tax_type, account_id, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING tax_code_id`,
        [ctx.orgId, b.code, b.name, b.rate, b.appliesTo, b.einvoiceTaxType, b.accountId ?? null, b.isActive]);
      await this.audit.log(q, ctx, 'tax.code.create', 'tax_code', r.tax_code_id, b);
      return { taxCodeId: r.tax_code_id };
    });
  }

  @RequirePerm('tax.manage')
  @Put('tax-codes/:id')
  update(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(TaxBody)) b: z.infer<typeof TaxBody>) {
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT * FROM tax_code WHERE tax_code_id = $1', [id], 'Tax code not found');
      const used = await q.one('SELECT count(*)::int AS n FROM invoice_line WHERE tax_code_id = $1', [id]);
      if (used.n && Number(before.rate) !== b.rate) throw new ConflictException('This tax code is used on documents; create a new code for a new rate (e.g. SV6 → SV8)');
      await q.exec(`UPDATE tax_code SET name = $2, rate = $3, applies_to = $4, einvoice_tax_type = $5, account_id = $6, is_active = $7 WHERE tax_code_id = $1`,
        [id, b.name, b.rate, b.appliesTo, b.einvoiceTaxType, b.accountId ?? null, b.isActive]);
      await this.audit.log(q, ctx, 'tax.code.update', 'tax_code', id, b, before);
      return { ok: true };
    });
  }

  @RequirePerm('tax.read', 'einvoice.submit')
  @Get('einvoice/rules')
  rules() {
    return { version: RULE_SET_VERSION, rules: RULES.map((r) => ({ id: r.id, severity: r.severity })) };
  }

  @RequirePerm('tax.read', 'einvoice.submit')
  @Get('einvoice/submissions')
  submissions(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`SELECT s.submission_id, s.invoice_id, i.number, c.name AS buyer, i.total, i.currency, s.status, s.rule_version, s.document_uuid, s.long_id,
                                                 jsonb_array_length(coalesce(s.validation->'errors', '[]')) AS errors, jsonb_array_length(coalesce(s.validation->'warnings', '[]')) AS warnings,
                                                 s.submitted_at, u.full_name AS submitted_by_name
                                            FROM einvoice_submission s JOIN invoice i USING (invoice_id) JOIN contact c USING (contact_id) LEFT JOIN app_user u ON u.user_id = s.submitted_by
                                           ORDER BY s.submission_id DESC LIMIT 300`));
  }

  private async context(q: Q, id: number) {
    const invoice = await q.one(`SELECT * FROM invoice WHERE invoice_id = $1 AND direction = 'AR'`, [id], 'Invoice not found');
    return {
      invoice,
      org: await q.one('SELECT * FROM organization'),
      contact: await q.one('SELECT * FROM contact WHERE contact_id = $1', [invoice.contact_id]),
      lines: await q.many(`SELECT l.*, coalesce(t.einvoice_tax_type, '06') AS einvoice_tax_type, t.rate AS tax_rate FROM invoice_line l LEFT JOIN tax_code t USING (tax_code_id) WHERE invoice_id = $1 ORDER BY line_no`, [id]),
      original: invoice.original_invoice_id ? await q.one('SELECT number, einvoice_uuid FROM invoice WHERE invoice_id = $1', [invoice.original_invoice_id]) : undefined,
    };
  }

  @RequirePerm('einvoice.submit')
  @Post('invoices/:id/einvoice/validate')
  validateOnly(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const c = await this.context(q, id);
      return { payload: buildPayload(c), ...validate(c) };
    });
  }

  /**
   * Submits to the MyInvois *sandbox simulator*: no data leaves this system. It mimics the
   * response of the real API (submission UID, 26-character document UUID, long ID for the
   * validation link/QR) so the workflow, storage and audit trail can be demonstrated.
   */
  @RequirePerm('einvoice.submit')
  @Post('invoices/:id/einvoice/submit')
  async submit(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    // a failed validation is recorded (and committed) before the error is returned
    const pre = await this.db.tx(ctx, async (q) => {
      const c = await this.context(q, id);
      if (!['posted', 'paid'].includes(c.invoice.status)) throw new ConflictException('Only issued (posted) invoices can be submitted');
      if (c.invoice.einvoice_status === 'Valid') throw new ConflictException('This invoice already has a validated e-invoice');
      const payload = buildPayload(c);
      const v = validate(c);
      if (v.errors.length) {
        await q.exec(`INSERT INTO einvoice_submission (org_id, invoice_id, rule_version, payload, validation, status, submitted_by) VALUES ($1,$2,$3,$4,$5,'invalid',$6)`,
          [ctx.orgId, id, RULE_SET_VERSION, JSON.stringify(payload), JSON.stringify(v), ctx.userId]);
        await this.audit.log(q, ctx, 'einvoice.invalid', 'invoice', id, { errors: v.errors.map((e) => e.id) });
      }
      return v;
    });
    if (pre.errors.length) throw new UnprocessableEntityException({ code: 'EINVOICE_INVALID', message: `E-invoice failed ${pre.errors.length} validation rule(s)`, validation: pre });
    return this.db.tx(ctx, async (q) => {
      const c = await this.context(q, id);
      const payload = buildPayload(c);
      const v = validate(c);
      const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
      const uuid = Array.from(crypto.randomBytes(26), (x) => B32[x % 32]).join('');
      const longId = crypto.randomBytes(24).toString('hex').toUpperCase();
      const submissionUid = Array.from(crypto.randomBytes(26), (x) => B32[x % 32]).join('');
      const response = { simulator: true, submissionUid, acceptedDocuments: [{ uuid, invoiceCodeNumber: c.invoice.number }], rejectedDocuments: [],
        status: 'Valid', validationLink: `https://preprod.myinvois.hasil.gov.my/${uuid}/share/${longId}`, dateTimeValidated: new Date().toISOString() };
      await q.exec(`INSERT INTO einvoice_submission (org_id, invoice_id, rule_version, payload, validation, status, submission_uid, document_uuid, long_id, response, submitted_by)
                    VALUES ($1,$2,$3,$4,$5,'valid',$6,$7,$8,$9,$10)`,
        [ctx.orgId, id, RULE_SET_VERSION, JSON.stringify(payload), JSON.stringify(v), submissionUid, uuid, longId, JSON.stringify(response), ctx.userId]);
      await q.exec(`UPDATE invoice SET einvoice_uuid = $2, einvoice_long_id = $3, einvoice_status = 'Valid', einvoice_validated_at = now() WHERE invoice_id = $1`, [id, uuid, longId]);
      await this.audit.log(q, ctx, 'einvoice.submit', 'invoice', id, { uuid, submissionUid, warnings: v.warnings.map((w) => w.id), simulator: true });
      await this.audit.emit(q, ctx, 'EInvoiceValidated', 'invoice', id, { uuid });
      return { uuid, longId, validationLink: response.validationLink, warnings: v.warnings, simulator: true };
    });
  }

  @RequirePerm('einvoice.submit')
  @Post('invoices/:id/einvoice/cancel')
  cancel(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(z.object({ reason: z.string().min(3).max(300) }))) b: { reason: string }) {
    return this.db.tx(ctx, async (q) => {
      const i = await q.one(`SELECT einvoice_status, einvoice_validated_at FROM invoice WHERE invoice_id = $1 AND direction = 'AR'`, [id], 'Invoice not found');
      if (i.einvoice_status !== 'Valid') throw new ConflictException('No validated e-invoice to cancel');
      if (Date.now() - new Date(i.einvoice_validated_at).getTime() > 72 * 3.6e6) throw new ConflictException('MyInvois only allows cancellation within 72 hours of validation; issue a credit note instead');
      await q.exec(`UPDATE invoice SET einvoice_status = 'Cancelled' WHERE invoice_id = $1`, [id]);
      await q.exec(`UPDATE einvoice_submission SET status = 'cancelled' WHERE invoice_id = $1 AND status = 'valid'`, [id]);
      await this.audit.log(q, ctx, 'einvoice.cancel', 'invoice', id, { reason: b.reason });
      return { ok: true };
    });
  }
}
