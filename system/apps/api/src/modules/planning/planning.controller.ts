import { Body, ConflictException, Controller, Get, Param, ParseIntPipe, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service';
import { Ctx, has, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService } from '../../common/db.service';
import { ZodPipe } from '../../common/http';
import { MlClient } from '../../common/ml.client';
import { AiService } from '../ai/ai.service';

const BudgetBody = z.object({
  name: z.string().min(3).max(100), fiscalYear: z.number().int().min(2000).max(2100),
  basedOnYear: z.number().int().min(2000).max(2100).optional(), upliftPct: z.number().min(-50).max(200).default(0),
});
const LinesBody = z.object({ lines: z.array(z.object({ accountId: z.number().int(), period: z.number().int().min(1).max(12), amount: z.union([z.string(), z.number()]).transform(String) })).max(2000) });

@Controller('v1')
export class PlanningController {
  private cache = new Map<number, { at: number; data: any }>();
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly ai: AiService, private readonly ml: MlClient) {}

  // ------------------------------------------------------------------ budgets (FR-15)
  @RequirePerm('budget.read', 'budget.manage')
  @Get('budgets')
  budgets(@Ctx() ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`SELECT b.*, u.full_name AS created_by_name, (SELECT coalesce(sum(amount), 0) FROM budget_line l WHERE l.budget_id = b.budget_id) AS total
                                            FROM budget b LEFT JOIN app_user u ON u.user_id = b.created_by ORDER BY fiscal_year DESC, name`));
  }

  @RequirePerm('budget.manage')
  @Post('budgets')
  create(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(BudgetBody)) b: z.infer<typeof BudgetBody>) {
    return this.db.tx(ctx, async (q) => {
      const r = await q.one(`INSERT INTO budget (org_id, name, fiscal_year, created_by) VALUES ($1,$2,$3,$4) RETURNING budget_id`, [ctx.orgId, b.name, b.fiscalYear, ctx.userId]);
      let lines = 0;
      if (b.basedOnYear) {
        lines = await q.exec(`INSERT INTO budget_line (org_id, budget_id, account_id, period, amount)
          SELECT $1, $2, account_id, extract(month FROM entry_date)::int,
                 round(sum(CASE WHEN account_type = 'R' THEN base_credit - base_debit ELSE base_debit - base_credit END) * (1 + $4::numeric / 100), -2)
            FROM v_ledger_lines WHERE account_type IN ('R', 'X') AND extract(year FROM entry_date) = $3 GROUP BY account_id, extract(month FROM entry_date)`,
          [ctx.orgId, r.budget_id, b.basedOnYear, b.upliftPct]);
      }
      await this.audit.log(q, ctx, 'budget.create', 'budget', r.budget_id, { ...b, lines });
      return { budgetId: r.budget_id, lines };
    });
  }

  @RequirePerm('budget.read', 'budget.manage')
  @Get('budgets/:id')
  get(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => ({
      ...(await q.one('SELECT * FROM budget WHERE budget_id = $1', [id], 'Budget not found')),
      lines: await q.many(`SELECT l.account_id, a.code, a.name, a.type, l.period, l.amount FROM budget_line l JOIN account a USING (account_id) WHERE l.budget_id = $1 ORDER BY a.code, l.period`, [id]),
    }));
  }

  @RequirePerm('budget.manage')
  @Put('budgets/:id/lines')
  saveLines(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Body(new ZodPipe(LinesBody)) b: z.infer<typeof LinesBody>) {
    return this.db.tx(ctx, async (q) => {
      const bud = await q.one('SELECT status FROM budget WHERE budget_id = $1', [id], 'Budget not found');
      if (bud.status === 'published') throw new ConflictException('Published budgets are locked; create a revised budget instead');
      for (const l of b.lines) {
        await q.exec(`INSERT INTO budget_line (org_id, budget_id, account_id, period, amount) VALUES ($1,$2,$3,$4,$5)
                      ON CONFLICT (budget_id, account_id, period) DO UPDATE SET amount = EXCLUDED.amount`, [ctx.orgId, id, l.accountId, l.period, l.amount]);
      }
      await this.audit.log(q, ctx, 'budget.lines', 'budget', id, { changed: b.lines.length });
      return { ok: true };
    });
  }

  @RequirePerm('budget.manage')
  @Post('budgets/:id/publish')
  publish(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number) {
    return this.db.tx(ctx, async (q) => {
      const b = await q.one('SELECT * FROM budget WHERE budget_id = $1', [id], 'Budget not found');
      if (b.status === 'published') throw new ConflictException('Already published');
      await q.exec(`UPDATE budget SET status = 'published' WHERE budget_id = $1`, [id]);
      await this.audit.log(q, ctx, 'budget.publish', 'budget', id, { name: b.name });
      await this.audit.emit(q, ctx, 'BudgetPublished', 'budget', id, { name: b.name });
      return { ok: true };
    });
  }

  @RequirePerm('budget.read')
  @Get('budgets/:id/vs-actual')
  vsActual(@Ctx() ctx: ReqCtx, @Param('id', ParseIntPipe) id: number, @Query('through') through?: string) {
    return this.db.tx(ctx, async (q) => {
      const b = await q.one('SELECT * FROM budget WHERE budget_id = $1', [id], 'Budget not found');
      const lastMonth = Math.min(12, Number(through ?? (new Date().getUTCFullYear() > b.fiscal_year ? 12 : new Date().getUTCMonth() + 1)));
      const rows = await q.many(`
        WITH bud AS (SELECT account_id, period, amount FROM budget_line WHERE budget_id = $1),
             act AS (SELECT account_id, extract(month FROM entry_date)::int AS period,
                            sum(CASE WHEN account_type = 'R' THEN base_credit - base_debit ELSE base_debit - base_credit END) AS amount
                       FROM v_ledger_lines WHERE account_type IN ('R', 'X') AND extract(year FROM entry_date) = $2 GROUP BY 1, 2)
        SELECT a.account_id, a.code, a.name, a.type, p.period,
               coalesce(bud.amount, 0) AS budget, coalesce(act.amount, 0) AS actual
          FROM account a CROSS JOIN generate_series(1, 12) p(period)
          LEFT JOIN bud ON bud.account_id = a.account_id AND bud.period = p.period
          LEFT JOIN act ON act.account_id = a.account_id AND act.period = p.period
         WHERE a.type IN ('R', 'X') AND a.is_postable AND (bud.amount IS NOT NULL OR act.amount IS NOT NULL)
         ORDER BY a.code, p.period`, [id, b.fiscal_year]);
      const byAcc = new Map<number, any>();
      for (const r of rows) {
        const e = byAcc.get(r.account_id) ?? { accountId: r.account_id, code: r.code, name: r.name, type: r.type, budgetYtd: 0, actualYtd: 0, budgetYear: 0,
          months: Array.from({ length: 12 }, (_, i) => ({ period: i + 1, budget: 0, actual: 0 })) };
        e.months[r.period - 1] = { period: r.period, budget: Number(r.budget), actual: Number(r.actual) };
        e.budgetYear += Number(r.budget);
        if (r.period <= lastMonth) { e.budgetYtd += Number(r.budget); e.actualYtd += Number(r.actual); }
        byAcc.set(r.account_id, e);
      }
      const accounts = [...byAcc.values()].map((e) => ({ ...e, variance: e.actualYtd - e.budgetYtd, variancePct: e.budgetYtd ? (e.actualYtd - e.budgetYtd) / Math.abs(e.budgetYtd) : null }));
      const monthly = Array.from({ length: 12 }, (_, i) => {
        const sum = (t: string, k: 'budget' | 'actual') => accounts.filter((a) => a.type === t).reduce((s, a) => s + a.months[i][k], 0);
        return { period: i + 1, revenueBudget: sum('R', 'budget'), revenueActual: i < lastMonth ? sum('R', 'actual') : null, expenseBudget: sum('X', 'budget'), expenseActual: i < lastMonth ? sum('X', 'actual') : null };
      });
      return { budget: b, through: lastMonth, accounts, monthly };
    });
  }

  // ------------------------------------------------------------------ cash-flow forecast (FR-14)
  @RequirePerm('forecast.read')
  @Get('forecast/cash')
  async cash(@Ctx() ctx: ReqCtx, @Query('refresh') refresh?: string) {
    const hit = this.cache.get(ctx.orgId);
    if (hit && Date.now() - hit.at < 10 * 60_000 && refresh !== 'true') return { ...hit.data, cached: true };
    const input = await this.db.tx(ctx, async (q) => ({
      series: await this.ai.cashSeries(q),
      balance: await q.one(`SELECT coalesce(sum(balance), 0)::float AS b FROM v_account_balances WHERE subtype IN ('bank', 'cash')`),
      ar: await q.many(`SELECT date_trunc('week', greatest(o.due_date, current_date))::date::text AS week, sum(round(o.balance_due * i.fx_rate, 2))::float AS amount, count(*)::int AS n
                          FROM v_open_items o JOIN invoice i USING (invoice_id) WHERE o.direction = 'AR' AND o.due_date < current_date + 91 GROUP BY 1`),
      ap: await q.many(`SELECT date_trunc('week', greatest(o.due_date, current_date))::date::text AS week, sum(round(o.balance_due * i.fx_rate, 2))::float AS amount, count(*)::int AS n
                          FROM v_open_items o JOIN invoice i USING (invoice_id) WHERE o.direction = 'AP' AND o.due_date < current_date + 91 GROUP BY 1`),
      model: await this.ai.production(q, 'forecaster'),
    }));
    const s = input.series;
    const res = await this.ml.post<any>('/forecast', { series: { inflow: s.map((x) => x.inflow), outflow: s.map((x) => x.outflow), net: s.map((x) => x.net) }, horizon: 13 }, 120000);
    const lastWeek = s.length ? s[s.length - 1].week : new Date().toISOString().slice(0, 10);
    const weekAt = (i: number) => new Date(Date.parse(`${lastWeek}T00:00:00Z`) + (i + 1) * 7 * 86400000).toISOString().slice(0, 10);
    const ar = new Map(input.ar.map((r: any) => [r.week, r])), ap = new Map(input.ap.map((r: any) => [r.week, r]));
    const start = input.balance.b;
    const weeks = res.series.net.forecast.map((f: any, i: number) => ({
      week: weekAt(i),
      inflow: res.series.inflow.forecast[i], outflow: res.series.outflow.forecast[i], net: f,
      balance: { p10: start + res.series.net.cumulative[i].p10, p50: start + res.series.net.cumulative[i].p50, p90: start + res.series.net.cumulative[i].p90 },
      scheduled: { receivables: (ar.get(weekAt(i)) as any)?.amount ?? 0, payables: (ap.get(weekAt(i)) as any)?.amount ?? 0 },
    }));
    const data = {
      generatedAt: new Date().toISOString(), currentBalance: start, history: s.slice(-52),
      champion: { inflow: res.series.inflow.champion, outflow: res.series.outflow.champion, net: res.series.net.champion },
      backtest: { inflow: res.series.inflow.backtest, outflow: res.series.outflow.backtest, net: res.series.net.backtest },
      weeks, historyWeeks: s.length, model: input.model ? { id: input.model.model_id, version: input.model.version } : null,
      method: 'Rolling-origin backtest (8 origins, 13-week horizon); champion = lowest MAE; intervals = 10th/90th percentile of backtest errors.',
    };
    await this.db.tx(ctx, async (q) => {
      await q.exec(`INSERT INTO ai_prediction (org_id, model_id, kind, target_type, target_id, label, explanation, outcome) VALUES ($1,$2,'forecast','organization',$1,$3,$4,'info')`,
        [ctx.orgId, input.model?.model_id ?? null, data.champion.net, JSON.stringify({ champion: data.champion, horizon: 13, end_balance_p50: weeks.at(-1)?.balance.p50 })]);
    });
    this.cache.set(ctx.orgId, { at: Date.now(), data });
    return { ...data, cached: false, canSeeAr: has(ctx.user, 'ar.invoice.read') };
  }
}
