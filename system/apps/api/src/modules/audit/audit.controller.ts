import { BadRequestException, Controller, Get, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { config } from '../../config';
import { AuditService } from '../../common/audit.service';
import { Ctx, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService, TxContext } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { Filters } from '../../common/sql';

const ListQ = z.object({
  entity: z.string().max(40).optional(), entityId: z.string().max(60).optional(), action: z.string().max(60).optional(),
  userId: z.coerce.number().int().optional(), from: z.string().optional(), to: z.string().optional(), search: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(500).default(100),
});

/**
 * Head-hash anchoring (thesis §10 future work, implemented here): the latest audit hash of each
 * tenant is periodically written OUTSIDE the database (.data/audit-anchors.jsonl). Someone with
 * full database access could recompute the whole chain after tampering; the external anchors
 * would then no longer match and verification reports it.
 */
@Injectable()
export class AnchorService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Anchor');
  private timer?: NodeJS.Timeout;
  constructor(private readonly db: DbService) {}

  onApplicationBootstrap() {
    setTimeout(() => void this.anchorAll(), 10_000);
    this.timer = setInterval(() => void this.anchorAll(), 6 * 3600_000);
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  read(orgId: number): { org_id: number; seq: number; hash: string; at: string }[] {
    if (!fs.existsSync(config.anchorFile)) return [];
    return fs.readFileSync(config.anchorFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((a) => a.org_id === orgId);
  }

  async anchor(ctx: TxContext) {
    const head = await this.db.tx(ctx, (q) => q.maybe('SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1'));
    if (!head) return null;
    const last = this.read(ctx.orgId).at(-1);
    if (last?.seq === head.seq) return last;
    const rec = { org_id: ctx.orgId, seq: head.seq, hash: head.hash, at: new Date().toISOString() };
    fs.mkdirSync(path.dirname(config.anchorFile), { recursive: true });
    fs.appendFileSync(config.anchorFile, JSON.stringify(rec) + '\n');
    return rec;
  }

  private async anchorAll() {
    try {
      for (const t of await this.db.raw((q) => q.many('SELECT * FROM auth_service_users()'))) await this.anchor({ orgId: t.org_id, userId: t.user_id });
    } catch (e: any) { this.log.warn(`anchoring failed: ${e?.message}`); }
  }
}

@Controller('v1/audit')
export class AuditController {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly anchors: AnchorService) {}

  @RequirePerm('audit.read')
  @Get()
  list(@Ctx() ctx: ReqCtx, @Query(new ZodPipe(ListQ)) f: z.infer<typeof ListQ>) {
    return this.db.tx(ctx, async (q) => {
      const w = new Filters().add('a.entity = ?', f.entity).add('a.entity_id = ?', f.entityId).add('a.action ILIKE ?', f.action ? `${f.action}%` : undefined)
        .add('a.user_id = ?', f.userId).add('a.created_at >= ?::date', f.from).add(`a.created_at < ?::date + 1`, f.to)
        .add('(a.action ILIKE ? OR a.entity_id ILIKE ? OR a.after::text ILIKE ?)', f.search ? `%${f.search}%` : undefined);
      const total = await q.one(`SELECT count(*)::int AS n FROM audit_log a ${w.sql}`, w.params);
      const rows = await q.many(`SELECT a.log_id, a.seq, a.action, a.entity, a.entity_id, a.before, a.after, a.ip, a.user_agent, a.created_at, a.prev_hash, a.hash,
                                        a.user_id, u.full_name AS user_name
                                   FROM audit_log a LEFT JOIN app_user u ON u.user_id = a.user_id ${w.sql} ORDER BY a.seq DESC ${w.page(f.page, f.pageSize)}`, w.params);
      const actions = await q.many(`SELECT split_part(action, '.', 1) AS module, count(*)::int AS n FROM audit_log GROUP BY 1 ORDER BY 2 DESC`);
      return { total: total.n, rows, actions };
    });
  }

  /** GET /v1/audit/verify (thesis Table 5.4): recompute the chain, report the first break, compare external anchors. */
  @RequirePerm('audit.verify')
  @Get('verify')
  async verify(@Ctx() ctx: ReqCtx, @Query('from') from?: string, @Query('to') to?: string) {
    const fromSeq = from ? Number(from) : 1, toSeq = to ? Number(to) : null;
    if (!Number.isInteger(fromSeq) || (toSeq !== null && !Number.isInteger(toSeq))) throw new BadRequestException('from/to must be sequence numbers');
    const t0 = Date.now();
    return this.db.tx(ctx, async (q) => {
      const r = await q.one('SELECT * FROM audit_verify($1, $2)', [fromSeq, toSeq]);
      const anchors = this.anchors.read(ctx.orgId);
      const mismatched: any[] = [];
      for (const a of anchors) {
        const row = await q.maybe('SELECT hash FROM audit_log WHERE seq = $1', [a.seq]);
        if (!row || row.hash !== a.hash) mismatched.push({ seq: a.seq, anchoredAt: a.at, anchored: a.hash, current: row?.hash ?? null });
      }
      const result = { ...r, durationMs: Date.now() - t0, anchors: { checked: anchors.length, mismatched, latest: anchors.at(-1) ?? null }, verifiedAt: new Date().toISOString() };
      await this.audit.log(q, ctx, 'audit.verify', 'audit_log', null, { ok: r.ok && !mismatched.length, checked: r.checked, first_broken_seq: r.first_broken_seq, anchors: anchors.length });
      return result;
    });
  }

  @RequirePerm('audit.verify')
  @Post('anchor')
  async anchor(@Ctx() ctx: ReqCtx) {
    const rec = await this.anchors.anchor(ctx);
    await this.db.tx(ctx, (q) => this.audit.log(q, ctx, 'audit.anchor', 'audit_log', rec?.seq ?? null, rec ?? {}));
    return rec;
  }

  /** FR-23 evidence pack: CSV exports for a period. */
  @RequirePerm('audit.export')
  @Get('export')
  async exportCsv(@Ctx() ctx: ReqCtx, @Res() res: Response, @Query('type') type = 'audit', @Query('from') from?: string, @Query('to') to?: string) {
    const f = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '1900-01-01';
    const t = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : '2999-12-31';
    const queries: Record<string, string> = {
      audit: `SELECT a.seq, a.created_at, u.full_name AS user_name, a.action, a.entity, a.entity_id, a.ip, a.after::text AS after, a.before::text AS before, a.prev_hash, a.hash
                FROM audit_log a LEFT JOIN app_user u ON u.user_id = a.user_id WHERE a.created_at::date BETWEEN $1 AND $2 ORDER BY a.seq`,
      journal: `SELECT e.entry_no, e.entry_date, e.status, e.source_type, e.memo, a.code AS account, a.name AS account_name, l.description, l.debit, l.credit, l.currency, l.fx_rate,
                       l.base_debit, l.base_credit, pu.full_name AS posted_by, e.posted_at
                  FROM journal_line l JOIN journal_entry e USING (entry_id) JOIN account a USING (account_id) LEFT JOIN app_user pu ON pu.user_id = e.posted_by
                 WHERE e.status <> 'draft' AND e.entry_date BETWEEN $1 AND $2 ORDER BY e.entry_date, e.entry_no, l.line_no`,
      ai: `SELECT p.pred_id, p.created_at, p.kind, m.name AS model, m.version AS model_version, p.target_type, p.target_id, p.label, p.score, p.outcome, p.final_label,
                  u.full_name AS reviewed_by, p.reviewed_at, p.explanation->'reasons' AS reasons
             FROM ai_prediction p LEFT JOIN ml_model m ON m.model_id = p.model_id LEFT JOIN app_user u ON u.user_id = p.reviewed_by
            WHERE p.created_at::date BETWEEN $1 AND $2 ORDER BY p.pred_id`,
    };
    if (!queries[type]) throw new BadRequestException('type must be audit, journal or ai');
    const rows = await this.db.tx(ctx, async (q) => {
      const r = await q.many(queries[type], [f, t]);
      await this.audit.log(q, ctx, 'audit.export', type, null, { from: f, to: t, rows: r.length });
      return r;
    });
    const cols = rows.length ? Object.keys(rows[0]) : ['no_rows'];
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="fms-${type}-${f}-${t}.csv"`);
    res.send([cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n'));
  }
}
