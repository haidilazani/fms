import {
  BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Post, Put, Query, Res, Type, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, has, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { MlClient } from '../../common/ml.client';
import { StorageService } from '../../common/storage.service';
import { AiService } from '../ai/ai.service';
import { Dir, InvoicesService, PERMS } from './invoices.service';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const dec = z.union([z.string(), z.number()]).transform(String).refine((v) => /^-?\d+(\.\d{1,4})?$/.test(v), 'number with up to 4 decimals');
const LineBody = z.object({
  description: z.string().min(1).max(300), accountId: z.number().int().nullable().optional(), taxCodeId: z.number().int().nullable().optional(),
  qty: dec.default('1'), unitPrice: dec, classificationCode: z.string().max(5).optional(),
});
const DocBody = z.object({
  contactId: z.number().int(), issueDate: isoDate, dueDate: isoDate.nullable().optional(), reference: z.string().max(80).nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(), fxRate: dec.nullable().optional(), notes: z.string().max(1000).nullable().optional(),
  kind: z.enum(['invoice', 'credit_note']).optional(), originalInvoiceId: z.number().int().nullable().optional(), documentId: z.number().int().nullable().optional(),
  lines: z.array(LineBody).min(1).max(100),
});
const ListQ = z.object({
  status: z.string().max(30).optional(), contactId: z.coerce.number().int().optional(), search: z.string().max(100).optional(),
  overdue: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
const ApproveBody = z.object({ acknowledgeRisk: z.boolean().optional(), note: z.string().max(500).optional() });
const RejectBody = z.object({ reason: z.string().min(3).max(500) });
const PostBody = z.object({ periodOverride: z.boolean().optional() });
const PayBody = z.object({
  date: isoDate, bankAccountId: z.number().int(), amount: dec.optional(), reference: z.string().max(80).nullable().optional(),
  method: z.enum(['bank_transfer', 'duitnow', 'fpx', 'giro', 'cheque', 'cash', 'card']).default('bank_transfer'),
});
const VoidBody = z.object({ reason: z.string().min(3).max(300), date: isoDate.optional(), periodOverride: z.boolean().optional() });

/** One controller class per direction (AP bills / AR invoices) with direction-specific RBAC permissions. */
function documentController(dir: Dir): Type<any> {
  const P = PERMS[dir];
  @Controller(dir === 'AP' ? 'v1/bills' : 'v1/invoices')
  class DocController {
    constructor(readonly svc: InvoicesService) {}

    @RequirePerm(P.read) @Get()
    list(@Ctx() ctx: ReqCtx, @Query(new ZodPipe(ListQ)) f: z.infer<typeof ListQ>) { return this.svc.list(ctx, dir, f); }

    @RequirePerm(P.read) @Get(':id')
    get(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.svc.get(ctx, dir, id); }

    @RequirePerm(P.create) @Post()
    create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(DocBody)) b: z.infer<typeof DocBody>) { return this.svc.create(ctx, dir, b); }

    @RequirePerm(P.create) @Put(':id')
    update(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(DocBody)) b: z.infer<typeof DocBody>) { return this.svc.update(ctx, dir, id, b); }

    @RequirePerm(P.create) @Delete(':id')
    remove(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.svc.remove(ctx, dir, id); }

    @RequirePerm(P.create) @Post(':id/submit')
    submit(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.svc.submit(ctx, dir, id); }

    @RequirePerm(P.create) @Post(':id/recall')
    recall(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.svc.recall(ctx, dir, id); }

    @RequirePerm(P.approve) @Post(':id/approve')
    approve(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ApproveBody)) b: z.infer<typeof ApproveBody>) { return this.svc.approve(ctx, dir, id, b); }

    @RequirePerm(P.approve) @Post(':id/reject')
    reject(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(RejectBody)) b: z.infer<typeof RejectBody>) { return this.svc.reject(ctx, dir, id, b); }

    @RequirePerm(P.post) @Post(':id/post')
    post(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(PostBody)) b: z.infer<typeof PostBody>) { return this.svc.post(ctx, dir, id, b); }

    @RequirePerm(P.pay) @Post(':id/payments')
    pay(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(PayBody)) b: z.infer<typeof PayBody>) { return this.svc.pay(ctx, dir, id, b); }

    @RequirePerm(P.void) @Post(':id/void')
    void(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(VoidBody)) b: z.infer<typeof VoidBody>) { return this.svc.void(ctx, dir, id, b); }

    @RequirePerm(P.create, 'ai.review') @Post(':id/suggest')
    suggest(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.svc.suggest(ctx, dir, id); }
  }
  return DocController;
}

export const BillsController = documentController('AP');
export const InvoicesController = documentController('AR');

const ContactBody = z.object({
  type: z.enum(['customer', 'vendor', 'both']), name: z.string().min(2).max(160), taxId: z.string().max(20).nullable().optional(),
  brn: z.string().max(40).nullable().optional(), sstNo: z.string().max(40).nullable().optional(), email: z.string().email().max(160).nullable().optional().or(z.literal('')),
  phone: z.string().max(40).nullable().optional(), currency: z.string().regex(/^[A-Z]{3}$/).default('MYR'),
  paymentTermsDays: z.number().int().min(0).max(365).default(30), defaultAccountId: z.number().int().nullable().optional(),
  defaultTaxCodeId: z.number().int().nullable().optional(), address: z.record(z.string(), z.string()).optional(), isActive: z.boolean().optional(),
});
const CONTACT_READERS = ['contact.read', 'contact.manage', 'ap.bill.read', 'ar.invoice.read', 'ap.bill.create', 'ar.invoice.create'];

@Controller('v1/contacts')
export class ContactsController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @RequirePerm(...CONTACT_READERS) @Get()
  list(@Ctx() ctx: ReqCtx, @Query('type') type?: string, @Query('search') search?: string) {
    return this.db.tx(ctx, (q) => q.many(`
      SELECT c.*, a.code AS default_account_code, a.name AS default_account_name,
             (SELECT coalesce(sum(total - amount_paid), 0) FROM invoice i WHERE i.contact_id = c.contact_id AND i.status = 'posted' AND i.direction = 'AR') AS receivable,
             (SELECT coalesce(sum(total - amount_paid), 0) FROM invoice i WHERE i.contact_id = c.contact_id AND i.status = 'posted' AND i.direction = 'AP') AS payable
        FROM contact c LEFT JOIN account a ON a.account_id = c.default_account_id
       WHERE ($1::text IS NULL OR c.type = $1 OR c.type = 'both') AND ($2::text IS NULL OR c.name ILIKE '%' || $2 || '%')
       ORDER BY c.name`, [type ?? null, search ?? null]));
  }

  @RequirePerm(...CONTACT_READERS) @Get(':id')
  get(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => ({
      ...(await q.one('SELECT * FROM contact WHERE contact_id = $1', [id], 'Contact not found')),
      documents: await q.many(`SELECT invoice_id, direction, number, issue_date, due_date, total, amount_paid, status FROM invoice WHERE contact_id = $1 ORDER BY issue_date DESC LIMIT 100`, [id]),
    }));
  }

  @RequirePerm('contact.manage') @Post()
  create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(ContactBody)) b: z.infer<typeof ContactBody>) {
    return this.db.tx(ctx, async (q) => {
      const c = await q.one(`INSERT INTO contact (org_id, type, name, tax_id, brn, sst_no, email, phone, currency, payment_terms_days, default_account_id, default_tax_code_id, address, created_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING contact_id`,
        [ctx.orgId, b.type, b.name, b.taxId ?? null, b.brn ?? null, b.sstNo ?? null, b.email || null, b.phone ?? null, b.currency, b.paymentTermsDays,
          b.defaultAccountId ?? null, b.defaultTaxCodeId ?? null, JSON.stringify(b.address ?? {}), ctx.userId]);
      await this.audit.log(q, ctx, 'contact.create', 'contact', c.contact_id, { name: b.name, type: b.type });
      return { contactId: c.contact_id };
    });
  }

  @RequirePerm('contact.manage') @Put(':id')
  update(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(ContactBody)) b: z.infer<typeof ContactBody>) {
    return this.db.tx(ctx, async (q) => {
      const before = await q.one('SELECT name, tax_id, email, default_account_id, is_active FROM contact WHERE contact_id = $1', [id], 'Contact not found');
      await q.exec(`UPDATE contact SET type = $2, name = $3, tax_id = $4, brn = $5, sst_no = $6, email = $7, phone = $8, currency = $9, payment_terms_days = $10,
                      default_account_id = $11, default_tax_code_id = $12, address = $13, is_active = coalesce($14, is_active) WHERE contact_id = $1`,
        [id, b.type, b.name, b.taxId ?? null, b.brn ?? null, b.sstNo ?? null, b.email || null, b.phone ?? null, b.currency, b.paymentTermsDays,
          b.defaultAccountId ?? null, b.defaultTaxCodeId ?? null, JSON.stringify(b.address ?? {}), b.isActive ?? null]);
      await this.audit.log(q, ctx, 'contact.update', 'contact', id, b, before);
      return { ok: true };
    });
  }
}

/** Document capture: upload, store (content-addressed) and extract fields with the ML sidecar (FR-06). */
@Controller('v1/documents')
export class DocumentsController {
  constructor(private readonly db: DbService, private readonly storage: StorageService, private readonly ml: MlClient,
              private readonly audit: AuditService, private readonly ai: AiService) {}

  @RequirePerm('ap.bill.create', 'expense.create')
  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  async upload(@Ctx() ctx: ReqCtx, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('file is required');
    const stored = this.storage.save(ctx.orgId, file);
    let extraction: any = { status: 'unsupported' };
    try { extraction = await this.ml.upload('/extract', file.buffer, file.originalname, file.mimetype); }
    catch (e: any) { extraction = { status: 'failed', reason: e?.response?.message ?? e?.message }; }
    return this.db.tx(ctx, async (q) => {
      const status = ['done', 'unsupported', 'failed'].includes(extraction.status) ? extraction.status : 'failed';
      const d = await q.one(`INSERT INTO document (org_id, filename, mime_type, size_bytes, sha256, storage_uri, ocr_text, extracted, extraction_status, uploaded_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING doc_id`,
        [ctx.orgId, file.originalname.slice(0, 200), file.mimetype, stored.size, stored.sha256, stored.uri, extraction.text?.slice(0, 20000) ?? null,
          JSON.stringify({ fields: extraction.fields ?? null, lines: extraction.lines ?? [], checks: extraction.checks ?? [], needs_review: extraction.needs_review ?? [], reason: extraction.reason ?? null }), status, ctx.userId]);
      // supplier lookup: TIN first, then fuzzy name (pg_trgm)
      const f = extraction.fields ?? {};
      let contact = null;
      if (f.supplier_tin?.value) contact = await q.maybe(`SELECT contact_id, name, default_account_id, default_tax_code_id, 'tax id' AS matched_by FROM contact WHERE tax_id = $1 AND type <> 'customer'`, [f.supplier_tin.value]);
      if (!contact && f.supplier_name?.value) {
        contact = await q.maybe(`SELECT contact_id, name, default_account_id, default_tax_code_id, 'name similarity ' || round(similarity(name, $1)::numeric, 2) AS matched_by
                                   FROM contact WHERE type <> 'customer' AND similarity(name, $1) > 0.3 ORDER BY similarity(name, $1) DESC LIMIT 1`, [f.supplier_name.value]);
      }
      let suggestions: any = null;
      const lines = extraction.lines?.length ? extraction.lines : f.total?.value ? [{ description: f.supplier_name?.value ?? file.originalname, qty: 1, unit_price: f.subtotal?.value ?? f.total.value }] : [];
      if (lines.length && has(ctx.user, 'ap.bill.create')) {
        suggestions = await this.ai.categorise(q, ctx, lines.map((l: any, i: number) => ({ targetType: 'document', targetId: d.doc_id * 1000 + i, text: `${contact?.name ?? f.supplier_name?.value ?? ''} ${l.description}` })), { store: false })
          .catch((e) => ({ available: false, reason: e?.message }));
      }
      await this.audit.log(q, ctx, 'document.upload', 'document', d.doc_id, { filename: file.originalname, sha256: stored.sha256, extraction: status });
      return { docId: d.doc_id, filename: file.originalname, extraction, contact, lines, suggestions };
    });
  }

  @RequirePerm('ap.bill.read', 'ar.invoice.read', 'expense.create', 'expense.read.all', 'audit.read')
  @Get(':id/file')
  async file(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Res() res: Response) {
    const d = await this.db.tx(ctx, async (q) => {
      const doc = await q.one(`SELECT d.*, e.user_id AS claimant FROM document d LEFT JOIN expense e ON e.expense_id = d.expense_id WHERE d.doc_id = $1`, [id], 'Document not found');
      // ABAC: claim receipts are visible to the claimant and to users who may see all claims
      if (doc.expense_id && doc.claimant !== ctx.userId && !has(ctx.user, 'expense.read.all') && !has(ctx.user, 'audit.read')) throw new BadRequestException('Not allowed');
      if (doc.invoice_id && !has(ctx.user, 'ap.bill.read') && !has(ctx.user, 'ar.invoice.read') && !has(ctx.user, 'audit.read')) throw new BadRequestException('Not allowed');
      return doc;
    });
    res.setHeader('content-type', d.mime_type);
    res.setHeader('content-disposition', `inline; filename="${encodeURIComponent(d.filename)}"`);
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(this.storage.read(d.storage_uri));
  }

  @RequirePerm('ap.bill.read', 'ar.invoice.read', 'expense.create', 'audit.read')
  @Get(':id')
  meta(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, (q) => q.one('SELECT doc_id, invoice_id, expense_id, filename, mime_type, size_bytes, sha256, extraction_status, extracted, created_at FROM document WHERE doc_id = $1', [id], 'Document not found'));
  }
}
