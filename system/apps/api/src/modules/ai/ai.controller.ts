import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { AiService, ModelName } from './ai.service';

const Feedback = z.object({ action: z.enum(['accept', 'correct', 'reject']), label: z.string().regex(/^\d+$/).optional(), note: z.string().max(500).optional() });
const DecisionsQ = z.object({ kind: z.string().max(30).optional(), outcome: z.string().max(30).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) });
const Thresholds = z.object({
  categoriserAutoApplyThreshold: z.number().min(0.5).max(0.999), autoApplyEnabled: z.boolean(),
  anomalyAlertThreshold: z.number().min(0.5).max(0.999), reconMinScore: z.number().min(0.4).max(0.95),
});
const Suggest = z.object({ items: z.array(z.object({ id: z.number().int(), text: z.string().min(2).max(300) })).min(1).max(50) });

@Controller('v1/ai')
export class AiController {
  constructor(private readonly ai: AiService, private readonly db: DbService, private readonly audit: AuditService) {}

  @RequirePerm('ai.review', 'ai.decision.read')
  @Get('queue')
  queue(@Ctx() ctx: ReqCtx, @Query('kind') kind?: string) { return this.ai.queue(ctx, kind); }

  @RequirePerm('ai.review')
  @Post('predictions/:id/feedback')
  feedback(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(Feedback)) b: z.infer<typeof Feedback>) { return this.ai.feedback(ctx, id, b); }

  @RequirePerm('ai.decision.read')
  @Get('decisions')
  decisions(@Ctx() ctx: ReqCtx, @Query(new ZodPipe(DecisionsQ)) f: z.infer<typeof DecisionsQ>) { return this.ai.decisions(ctx, f); }

  @RequirePerm('ai.decision.read', 'ai.review')
  @Get('predictions/:id')
  prediction(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, (q) => q.one(`SELECT p.*, m.name AS model_name, m.version AS model_version, u.full_name AS reviewed_by_name FROM ai_prediction p
                                          LEFT JOIN ml_model m ON m.model_id = p.model_id LEFT JOIN app_user u ON u.user_id = p.reviewed_by WHERE p.pred_id = $1`, [id], 'Not found'));
  }

  /** Ad-hoc suggestions for a form that is being filled in (nothing is stored). */
  @RequirePerm('ap.bill.create', 'expense.create', 'recon.manage')
  @Post('suggest')
  suggest(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(Suggest)) b: z.infer<typeof Suggest>) {
    return this.db.tx(ctx, (q) => this.ai.categorise(q, ctx, b.items.map((i) => ({ targetType: 'form', targetId: i.id, text: i.text })), { store: false }));
  }

  @RequirePerm('ai.model.read')
  @Get('models')
  models(@Ctx() ctx: ReqCtx) { return this.ai.models(ctx); }

  @RequirePerm('ai.model.manage')
  @Post('models/:name/train')
  train(@Ctx() ctx: ReqCtx, @Param('name') name: string) {
    const n = z.enum(['categoriser', 'anomaly', 'forecaster', 'matcher']).parse(name) as ModelName;
    return this.ai.train(ctx, n);
  }

  @RequirePerm('ai.model.manage')
  @Post('models/:id/promote')
  promote(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.ai.promote(ctx, id); }

  @RequirePerm('ai.model.manage')
  @Post('models/:id/reject')
  reject(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) { return this.ai.rejectModel(ctx, id); }

  /** Re-scores every bill awaiting approval with the current production anomaly model (e.g. after a promotion). */
  @RequirePerm('ai.model.manage', 'ai.review')
  @Post('anomaly/rescore')
  rescore(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, async (q) => {
      const bills = await q.many(`SELECT invoice_id FROM invoice WHERE direction = 'AP' AND status = 'pending_approval'`);
      const res = await this.ai.scoreBills(q, ctx, bills.map((b) => b.invoice_id));
      await this.audit.log(q, ctx, 'ai.anomaly.rescore', 'invoice', null, { bills: res.length, alerts: res.filter((r) => r.alert).length });
      return { scored: res.length, alerts: res.filter((r) => r.alert).length, results: res };
    });
  }

  @RequirePerm('ai.model.read')
  @Get('monitoring')
  monitoring(@Ctx() ctx: ReqCtx) { return this.ai.monitoring(ctx); }

  @RequirePerm('ai.model.read', 'ai.review', 'org.manage')
  @Get('settings')
  settings(@Ctx() ctx: ReqCtx) { return this.db.tx(ctx, (q) => this.ai.settings(q)); }

  /** Thresholds are tuned by the ML steward (thesis NFR-07: configurable per tenant). */
  @RequirePerm('ai.model.manage', 'org.manage')
  @Put('settings')
  saveSettings(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(Thresholds)) b: z.infer<typeof Thresholds>) {
    return this.db.tx(ctx, async (q) => {
      const before = await this.ai.settings(q);
      await q.exec(`UPDATE organization SET settings = jsonb_set(settings, '{ai}', coalesce(settings->'ai', '{}'::jsonb) || $1::jsonb)`, [JSON.stringify(b)]);
      await this.audit.log(q, ctx, 'ai.settings', 'organization', ctx.orgId, b, before);
      return { ok: true };
    });
  }
}
