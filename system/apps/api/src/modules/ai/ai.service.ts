import { BadRequestException, ConflictException, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { AccessService } from '../../common/access.service';
import { AuditService } from '../../common/audit.service';
import { has, ReqCtx } from '../../common/auth';
import { DbService, Q, TxContext } from '../../common/db.service';
import { LedgerService } from '../../common/ledger.service';
import { MlClient } from '../../common/ml.client';
import { Filters } from '../../common/sql';

export type ModelName = 'categoriser' | 'anomaly' | 'forecaster' | 'matcher';
export interface CatItem { targetType: string; targetId: number; text: string }

type Actor = TxContext & Partial<ReqCtx>;

const CARDS: Record<ModelName, { intended_use: string; limitations: string[]; algorithm: string }> = {
  categoriser: {
    algorithm: 'TF-IDF character n-grams (2-5) + multinomial logistic regression',
    intended_use: 'Suggest the GL account for bill lines, bank lines and expense claims. Suggestions are advisory; a person accepts or corrects them (FR-12).',
    limitations: ['Merchants that are legitimately used for several purposes (e.g. GRAB, SHOPEE) cannot be resolved from text alone.',
      'Accounts with fewer than ~10 labelled examples are learned poorly.', 'Trained on this tenant\'s own history only; no cross-tenant data.'],
  },
  anomaly: {
    algorithm: 'Isolation Forest + supplier rules; gradient boosting on analyst labels once enough labels exist (hybrid)',
    intended_use: 'Score supplier bills for duplicate, inflated or unusual-timing risk before approval (FR-13). Alerts route to a reviewer; the model never blocks a payment by itself.',
    limitations: ['Synthetic benchmark precision is optimistic: real fraud adapts.', 'New suppliers have no history and get a generic profile.',
      'Supervised stage needs at least 30 reviewed alerts including 5 confirmed anomalies.'],
  },
  forecaster: {
    algorithm: 'Backtest-driven selection among seasonal naive, Holt-Winters, ARIMA+Fourier, gradient boosting, moving average',
    intended_use: '13-week cash-flow forecast with empirical p10/p50/p90 intervals (FR-14). Planning aid, not a commitment.',
    limitations: ['Needs >= 26 weeks of bank history; yearly seasonality needs >= 2 years.', 'Large one-off receipts or payments are not anticipated unless invoiced.'],
  },
  matcher: {
    algorithm: 'Scored fuzzy matching: 0.5 amount + 0.2 date + 0.3 description similarity, greedy one-to-one, threshold 0.62',
    intended_use: 'Propose bank-line to ledger matches for human confirmation (FR-11, SOD-D5).',
    limitations: ['One-to-many (batch) and partial payments are not matched automatically.', 'Bank fees above the tolerance (RM 3.00) are not recognised.'],
  },
};

@Injectable()
export class AiService implements OnApplicationBootstrap {
  private readonly log = new Logger('AI');
  constructor(private readonly db: DbService, private readonly ml: MlClient, private readonly ledger: LedgerService,
              private readonly audit: AuditService, private readonly access: AccessService) {}

  async production(q: Q, name: ModelName) {
    return q.maybe('SELECT model_id, version, algorithm, metrics, trained_at FROM ml_model WHERE name = $1 AND status = $2', [name, 'production']);
  }

  async settings(q: Q) {
    const o = await q.one('SELECT settings FROM organization');
    return { categoriserAutoApplyThreshold: 0.9, autoApplyEnabled: false, anomalyAlertThreshold: 0.8, reconMinScore: 0.62, reconAutoConfirm: false, ...(o.settings?.ai ?? {}) };
  }

  private async supersede(q: Q, kind: string, targetType: string, targetIds: number[]) {
    if (!targetIds.length) return;
    await q.exec(`UPDATE ai_prediction SET outcome = 'superseded' WHERE kind = $1 AND target_type = $2 AND target_id = ANY($3) AND outcome IN ('pending', 'info')`,
      [kind, targetType, targetIds]);
  }

  // =============================================================================== categorisation (FR-12)
  async categorise(q: Q, ctx: Actor, items: CatItem[], opts: { store?: boolean; applyTo?: 'invoice_line' | 'expense' | null } = {}) {
    const store = opts.store ?? true;
    if (!items.length) return { available: true, predictions: [] };
    const m = await this.production(q, 'categoriser');
    if (!m) return { available: false, reason: 'No production categoriser yet — an ML steward must train and promote one (AI → Models).', predictions: [] };
    const res = await this.ml.post<{ predictions: any[] }>('/categoriser/predict', { org_id: ctx.orgId, version: m.version, items: items.map((it, i) => ({ id: i, text: it.text })), k: 3 });
    const ids = [...new Set(res.predictions.flatMap((p) => p.top.map((t: any) => Number(t.label))).concat(res.predictions.flatMap((p) => p.similar.map((s: any) => Number(s.label)))))];
    const accounts = new Map((await q.many('SELECT account_id, code, name, is_active, is_postable FROM account WHERE account_id = ANY($1)', [ids])).map((a) => [a.account_id, a]));
    const st = await this.settings(q);
    const out = [];
    if (store) await this.supersede(q, 'categorisation', items[0].targetType, items.map((i) => i.targetId));
    for (const p of res.predictions) {
      const it = items[p.id];
      const top = p.top.map((t: any) => ({ accountId: Number(t.label), code: accounts.get(Number(t.label))?.code, name: accounts.get(Number(t.label))?.name, probability: t.probability }))
        .filter((t: any) => accounts.get(t.accountId)?.is_active && accounts.get(t.accountId)?.is_postable);
      if (!top.length) continue;
      const similar = p.similar.map((s: any) => ({ text: s.text, similarity: s.similarity, accountId: Number(s.label), code: accounts.get(Number(s.label))?.code, name: accounts.get(Number(s.label))?.name }));
      const explanation = { text: it.text, reasons: p.reasons, highlights: p.highlights, similar, model: { name: 'categoriser', version: m.version } };
      let outcome = 'pending', autoApplied = false;
      if (store && opts.applyTo && st.autoApplyEnabled && top[0].probability >= st.categoriserAutoApplyThreshold) {
        if (opts.applyTo === 'invoice_line') {
          autoApplied = (await q.exec(`UPDATE invoice_line SET account_id = $2 WHERE line_id = $1 AND account_id IS NULL`, [it.targetId, top[0].accountId])) > 0;
        } else if (opts.applyTo === 'expense') {
          autoApplied = (await q.exec(`UPDATE expense SET account_id = $2 WHERE expense_id = $1 AND account_id IS NULL`, [it.targetId, top[0].accountId])) > 0;
        }
        if (autoApplied) outcome = 'auto_applied';
      }
      let predId: number | null = null;
      if (store) {
        const r = await q.one(`INSERT INTO ai_prediction (org_id, model_id, kind, target_type, target_id, label, score, top_k, explanation, outcome, final_label)
                               VALUES ($1,$2,'categorisation',$3,$4,$5,$6,$7,$8,$9,$10) RETURNING pred_id`,
          [ctx.orgId, m.model_id, it.targetType, it.targetId, String(top[0].accountId), top[0].probability.toFixed(4), JSON.stringify(top), JSON.stringify(explanation),
            outcome, autoApplied ? String(top[0].accountId) : null]);
        predId = r.pred_id;
        if (autoApplied) await this.audit.log(q, ctx, 'ai.auto_apply', it.targetType, it.targetId, { pred_id: predId, account_id: top[0].accountId, confidence: top[0].probability });
      }
      out.push({ targetType: it.targetType, targetId: it.targetId, predId, top, reasons: p.reasons, highlights: p.highlights, similar, autoApplied,
                 confidence: top[0].probability, routed: top[0].probability >= st.categoriserAutoApplyThreshold ? 'auto-eligible' : 'review' });
    }
    return { available: true, model: { id: m.model_id, version: m.version }, threshold: st.categoriserAutoApplyThreshold, autoApplyEnabled: st.autoApplyEnabled, predictions: out };
  }

  // =============================================================================== anomaly scoring (FR-13)
  private billFeatureSql(where: string) {
    return `
      SELECT i.invoice_id AS id, i.contact_id AS vendor, round(i.total * i.fx_rate, 2)::float AS amount, i.number,
             extract(hour FROM i.created_at AT TIME ZONE o.timezone)::int AS hour, extract(dow FROM i.created_at AT TIME ZONE o.timezone)::int AS dow,
             dup.number AS duplicate_of
        FROM invoice i CROSS JOIN organization o
        LEFT JOIN LATERAL (SELECT j.number FROM invoice j WHERE j.direction = 'AP' AND j.contact_id = i.contact_id AND j.total = i.total
                             AND j.invoice_id < i.invoice_id AND j.status NOT IN ('draft', 'void')
                             AND (abs(j.issue_date - i.issue_date) <= 14 OR (i.reference IS NOT NULL AND j.reference = i.reference)
                                  -- an exact repeat is only suspicious for suppliers whose amounts normally vary (utilities),
                                  -- not for fixed recurring charges such as rent or subscriptions
                                  OR (abs(j.issue_date - i.issue_date) <= 120 AND (
                                        SELECT count(DISTINCT v.total)::float / greatest(count(*), 1) FROM invoice v
                                         WHERE v.direction = 'AP' AND v.contact_id = i.contact_id AND v.status NOT IN ('draft', 'void', 'rejected')) > 0.6))
                           ORDER BY j.invoice_id DESC LIMIT 1) dup ON true
       WHERE i.direction = 'AP' AND ${where}`;
  }

  private async approvalLimit(q: Q): Promise<number | null> {
    const r = await q.maybe(`SELECT min((limits->>'ap.bill.approve')::numeric)::float AS l FROM role WHERE permissions ? 'ap.bill.approve' AND limits ? 'ap.bill.approve'`);
    return r?.l ?? null;
  }

  async scoreBills(q: Q, ctx: Actor, invoiceIds: number[]) {
    if (!invoiceIds.length) return [];
    const m = await this.production(q, 'anomaly');
    if (!m) return [];
    const rows = await q.many(this.billFeatureSql('i.invoice_id = ANY($1)'), [invoiceIds]);
    const limit = await this.approvalLimit(q);
    const res = await this.ml.post<{ scores: any[] }>('/anomaly/score', {
      org_id: ctx.orgId, version: m.version,
      items: rows.map((r) => ({ id: r.id, vendor: r.vendor, amount: r.amount, hour: r.hour, dow: r.dow, duplicate: !!r.duplicate_of, duplicate_of: r.duplicate_of, approval_limit: limit })),
    });
    const st = await this.settings(q);
    await this.supersede(q, 'anomaly', 'invoice', invoiceIds);
    const out = [];
    for (const s of res.scores) {
      const alert = s.risk >= st.anomalyAlertThreshold;
      const r = await q.one(`INSERT INTO ai_prediction (org_id, model_id, kind, target_type, target_id, label, score, explanation, outcome)
                             VALUES ($1,$2,'anomaly','invoice',$3,$4,$5,$6,$7) RETURNING pred_id`,
        [ctx.orgId, m.model_id, s.id, alert ? 'anomaly' : 'normal', s.risk.toFixed(4),
          JSON.stringify({ reasons: s.reasons, features: s.features, stage: s.stage, isolation_percentile: s.isolation_percentile, threshold: st.anomalyAlertThreshold, model: { name: 'anomaly', version: m.version } }),
          alert ? 'pending' : 'info']);
      if (alert) await this.audit.log(q, ctx, 'ai.anomaly_alert', 'invoice', s.id, { pred_id: r.pred_id, risk: s.risk, reasons: s.reasons.map((x: any) => x.code) });
      out.push({ invoiceId: s.id, predId: r.pred_id, risk: s.risk, alert, level: s.risk >= st.anomalyAlertThreshold ? 'high' : s.risk >= 0.6 ? 'medium' : 'low', reasons: s.reasons, stage: s.stage });
    }
    return out;
  }

  // =============================================================================== training data
  async categoriserSamples(q: Q) {
    return q.many(`
      SELECT c.name || ' ' || l.description AS text, l.account_id::text AS label FROM invoice_line l JOIN invoice i USING (invoice_id) JOIN contact c USING (contact_id)
       WHERE i.direction = 'AP' AND i.status IN ('posted', 'paid') AND l.account_id IS NOT NULL
      UNION ALL
      SELECT b.description, jl.account_id::text FROM journal_entry e JOIN bank_transaction b ON b.bank_txn_id = e.source_id
        JOIN journal_line jl ON jl.entry_id = e.entry_id
        JOIN bank_account ba ON ba.bank_account_id = b.bank_account_id AND jl.account_id <> ba.gl_account_id
       WHERE e.source_type = 'bank' AND e.status = 'posted'
      UNION ALL
      SELECT x.merchant || ' ' || coalesce(x.description, ''), x.account_id::text FROM expense x WHERE x.status IN ('approved', 'reimbursed') AND x.account_id IS NOT NULL`);
  }

  async anomalyRows(q: Q) {
    const rows = await q.many(this.billFeatureSql(`i.status NOT IN ('draft')`).replace('i.number,', 'i.number, i.status,'));
    // explicit labels from reviewers; approved/posted/paid bills without a confirmed alert are implicit negatives
    const labels = new Map((await q.many(`SELECT DISTINCT ON (target_id) target_id, outcome FROM ai_prediction
                                            WHERE kind = 'anomaly' AND target_type = 'invoice' AND outcome IN ('accepted', 'rejected') ORDER BY target_id, pred_id DESC`))
      .map((r) => [r.target_id, r.outcome === 'accepted' ? 1 : 0]));
    return rows.map((r) => ({ id: r.id, vendor: r.vendor, amount: r.amount, hour: r.hour, dow: r.dow, duplicate: !!r.duplicate_of,
      label: labels.get(r.id) ?? (['approved', 'posted', 'paid'].includes(r.status) ? 0 : null) }));
  }

  /** Weekly cash in/out/net over the bank & cash accounts (transfers between them excluded). */
  async cashSeries(q: Q, weeks = 156) {
    return q.many(`
      WITH cash AS (SELECT account_id FROM account WHERE subtype IN ('bank', 'cash')),
           mv AS (
             SELECT date_trunc('week', l.entry_date)::date AS wk,
                    sum(l.base_debit - l.base_credit) AS net
               FROM v_ledger_lines l
              WHERE l.account_id IN (SELECT account_id FROM cash) AND l.entry_date >= current_date - ($1::int * 7)
                AND l.source_type <> 'opening'
                AND EXISTS (SELECT 1 FROM journal_line o WHERE o.entry_id = l.entry_id AND o.account_id NOT IN (SELECT account_id FROM cash))
              GROUP BY 1, l.entry_id),
           weeks AS (SELECT generate_series(date_trunc('week', current_date - ($1::int * 7))::date, date_trunc('week', current_date)::date - 7, interval '7 days')::date AS wk)
      SELECT w.wk::text AS week, coalesce(sum(mv.net) FILTER (WHERE mv.net > 0), 0)::float AS inflow,
             coalesce(-sum(mv.net) FILTER (WHERE mv.net < 0), 0)::float AS outflow, coalesce(sum(mv.net), 0)::float AS net
        FROM weeks w LEFT JOIN mv ON mv.wk = w.wk GROUP BY w.wk ORDER BY w.wk`, [weeks]);
  }

  // =============================================================================== registry
  async train(ctx: Actor, name: ModelName, opts: { bootstrap?: boolean } = {}) {
    const data: { version: number; payload: any } = await this.db.tx(ctx, async (q) => {
      const v = await q.one('SELECT coalesce(max(version), 0) + 1 AS v FROM ml_model WHERE name = $1', [name]);
      if (name === 'categoriser') return { version: v.v, payload: await this.categoriserSamples(q) };
      if (name === 'anomaly') return { version: v.v, payload: await this.anomalyRows(q) };
      if (name === 'forecaster') return { version: v.v, payload: await this.cashSeries(q) };
      return { version: v.v, payload: await this.matcherEvalSet(q) };
    });
    let result: { algorithm: string; params: any; metrics: any; artifact?: any; rows: number };
    if (name === 'categoriser') {
      if (data.payload.length < 20) throw new BadRequestException('Not enough labelled transactions to train (need 20+)');
      const r = await this.ml.post('/categoriser/train', { org_id: ctx.orgId, version: data.version, samples: data.payload }, 180000);
      result = { algorithm: r.algorithm, params: r.params, metrics: r.metrics, artifact: r.artifact, rows: data.payload.length };
    } else if (name === 'anomaly') {
      const r = await this.ml.post('/anomaly/train', { org_id: ctx.orgId, version: data.version, rows: data.payload }, 180000);
      result = { algorithm: r.algorithm, params: r.params, metrics: r.metrics, artifact: r.artifact, rows: data.payload.length };
    } else if (name === 'forecaster') {
      const s = data.payload as any[];
      const r = await this.ml.post('/forecast', { series: { inflow: s.map((x) => x.inflow), outflow: s.map((x) => x.outflow), net: s.map((x) => x.net) }, horizon: 13 }, 180000);
      const metrics = Object.fromEntries(Object.entries<any>(r.series).map(([k, v]) => [k, { champion: v.champion, backtest: v.backtest }]));
      result = { algorithm: CARDS.forecaster.algorithm, params: { horizon: 13, season: 52, origins: 8, step: 4, intervals: 'empirical backtest quantiles (10%/90%)' }, metrics: { ...metrics, history_weeks: s.length }, rows: s.length };
    } else {
      const ev = data.payload as any;
      const r = await this.ml.post('/reconcile/match', { bank: ev.bank, ledger: ev.ledger, min_score: 0.62, fee_tolerance: 3 }, 120000);
      const truth = new Map<number, number>(ev.truth);
      const correct = r.matches.filter((x: any) => truth.get(Number(x.bank_id)) === Number(x.ledger_id)).length;
      result = { algorithm: CARDS.matcher.algorithm, params: r.params, rows: ev.bank.length,
        metrics: { evaluated_bank_lines: ev.bank.length, auto_matched: r.matches.length, correct, wrong: r.matches.length - correct,
                   correct_rate: ev.bank.length ? correct / ev.bank.length : 0, precision: r.matches.length ? correct / r.matches.length : 0,
                   note: 'Replayed on the last 120 days of confirmed reconciliations (ground truth = human-confirmed matches).' } };
    }
    return this.db.tx(ctx, async (q) => {
      const prod = await this.production(q, name);
      const card = { ...CARDS[name], owner: 'ML steward', training_rows: result.rows, trained_on: new Date().toISOString().slice(0, 10),
        evaluation: name === 'categoriser' ? 'hold-out 20% (stratified)' : name === 'anomaly' ? 'cross-validated on reviewer labels where available' : 'rolling-origin backtest / historical replay',
        fairness: 'No personal or protected attributes are used as features.', bootstrap: opts.bootstrap || undefined,
        compared_with_production: prod ? { version: prod.version, metrics: prod.metrics } : null };
      const r = await q.one(`INSERT INTO ml_model (org_id, name, version, algorithm, params, metrics, card, status, artifact_uri, training_rows, trained_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,'candidate',$8,$9,$10) RETURNING model_id`,
        [ctx.orgId, name, data.version, result.algorithm, JSON.stringify(result.params), JSON.stringify(result.metrics), JSON.stringify(card),
          result.artifact?.uri ?? null, result.rows, ctx.userId]);
      await this.audit.log(q, ctx, opts.bootstrap ? 'ai.model.bootstrap_train' : 'ai.model.train', 'ml_model', r.model_id, { name, version: data.version, rows: result.rows, sha256: result.artifact?.sha256 });
      return { modelId: r.model_id, version: data.version, metrics: result.metrics };
    });
  }

  private async matcherEvalSet(q: Q) {
    const bank = await q.many(`SELECT b.bank_txn_id AS id, b.txn_date::text AS date, b.amount::float AS amount, b.description, m.entry_id
                                 FROM bank_transaction b JOIN reconciliation_match m ON m.bank_txn_id = b.bank_txn_id AND m.status = 'confirmed' AND m.method <> 'manual'
                                WHERE b.txn_date >= current_date - 120`);
    const ledger = await this.ledgerCandidates(q, null, bank.length ? bank.reduce((a, b) => (a < b.date ? a : b.date), '9999') : null, true);
    return { bank: bank.map(({ entry_id, ...b }) => b), ledger, truth: bank.map((b) => [b.id, b.entry_id]) };
  }

  /** Ledger side of reconciliation: posted entries touching a bank GL account, not yet confirmed (or all, for evaluation). */
  async ledgerCandidates(q: Q, bankAccountId: number | null, fromDate: string | null, includeMatched = false) {
    if (!fromDate) return [];
    return q.many(`
      SELECT e.entry_id AS id, e.entry_date::text AS date, sum(l.base_debit - l.base_credit)::float AS amount,
             concat_ws(' ', e.memo, string_agg(DISTINCT c.name, ' ')) AS description
        FROM journal_entry e JOIN journal_line l ON l.entry_id = e.entry_id
        JOIN bank_account ba ON ba.gl_account_id = l.account_id AND ($1::bigint IS NULL OR ba.bank_account_id = $1)
        LEFT JOIN journal_line lc ON lc.entry_id = e.entry_id AND lc.contact_id IS NOT NULL LEFT JOIN contact c ON c.contact_id = lc.contact_id
       WHERE e.status = 'posted' AND e.entry_date >= $2::date - 10 AND e.source_type <> 'opening'
         AND ($3 OR NOT EXISTS (SELECT 1 FROM reconciliation_match m WHERE m.entry_id = e.entry_id AND m.status = 'confirmed'))
       GROUP BY e.entry_id HAVING sum(l.base_debit - l.base_credit) <> 0`, [bankAccountId, fromDate, includeMatched]);
  }

  async promote(ctx: Actor, modelId: number, opts: { bootstrap?: boolean } = {}) {
    return this.db.tx(ctx, async (q) => {
      const m = await q.one('SELECT * FROM ml_model WHERE model_id = $1', [modelId], 'Model not found');
      if (m.status !== 'candidate') throw new ConflictException(`Only candidate models can be promoted (status ${m.status})`);
      await q.exec(`UPDATE ml_model SET status = 'archived' WHERE name = $1 AND status = 'production'`, [m.name]);
      await q.exec(`UPDATE ml_model SET status = 'production', approved_by = $2, approved_at = now() WHERE model_id = $1`, [modelId, opts.bootstrap ? null : ctx.userId]);
      await this.audit.log(q, ctx, opts.bootstrap ? 'ai.model.bootstrap_promote' : 'ai.model.promote', 'ml_model', modelId, { name: m.name, version: m.version, note: opts.bootstrap ? 'auto-promoted at first start (no steward approval yet)' : undefined });
      return { ok: true };
    });
  }

  async rejectModel(ctx: ReqCtx, modelId: number) {
    return this.db.tx(ctx, async (q) => {
      const m = await q.one('SELECT * FROM ml_model WHERE model_id = $1', [modelId], 'Model not found');
      if (m.status !== 'candidate') throw new ConflictException('Only candidate models can be rejected');
      await q.exec(`UPDATE ml_model SET status = 'rejected' WHERE model_id = $1`, [modelId]);
      await this.audit.log(q, ctx, 'ai.model.reject', 'ml_model', modelId, { name: m.name, version: m.version });
      return { ok: true };
    });
  }

  // =============================================================================== human feedback (FR-19)
  async feedback(ctx: ReqCtx, predId: number, b: { action: 'accept' | 'correct' | 'reject'; label?: string; note?: string }) {
    return this.db.tx(ctx, async (q) => {
      const p = await q.one('SELECT * FROM ai_prediction WHERE pred_id = $1', [predId], 'Suggestion not found');
      if (!['pending', 'auto_applied', 'info'].includes(p.outcome)) throw new ConflictException(`This suggestion was already ${p.outcome}`);
      const outcome = b.action === 'accept' ? 'accepted' : b.action === 'correct' ? 'corrected' : 'rejected';
      let finalLabel: string | null = null;
      let applied: string | null = null;
      if (p.kind === 'categorisation') {
        if (b.action === 'correct' && !b.label) throw new BadRequestException('label (account id) is required to correct');
        finalLabel = b.action === 'accept' ? p.label : b.action === 'correct' ? b.label! : null;
        if (finalLabel) {
          const acc = await q.one('SELECT account_id, is_postable, is_active FROM account WHERE account_id = $1', [Number(finalLabel)], 'Account not found');
          if (!acc.is_postable || !acc.is_active) throw new BadRequestException('Choose an active, postable account');
          if (p.target_type === 'invoice_line') {
            const n = await q.exec(`UPDATE invoice_line SET account_id = $2 WHERE line_id = $1 AND (SELECT status FROM invoice i WHERE i.invoice_id = invoice_line.invoice_id) IN ('draft', 'rejected')`, [p.target_id, acc.account_id]);
            applied = n ? 'bill line updated' : 'recorded as label only (document no longer editable)';
          } else if (p.target_type === 'expense') {
            const n = await q.exec(`UPDATE expense SET account_id = $2 WHERE expense_id = $1 AND status IN ('draft', 'submitted', 'rejected')`, [p.target_id, acc.account_id]);
            applied = n ? 'claim updated' : 'recorded as label only';
          } else applied = 'recorded; book the bank line to apply';
        }
      } else if (p.kind === 'anomaly') {
        finalLabel = b.action === 'reject' ? 'normal' : 'anomaly';
      } else {
        throw new BadRequestException('Reconciliation proposals are confirmed or rejected in Banking → Reconciliation');
      }
      await q.exec(`UPDATE ai_prediction SET outcome = $2, final_label = $3, reviewed_by = $4, reviewed_at = now() WHERE pred_id = $1`, [predId, outcome, finalLabel, ctx.userId]);
      await this.audit.log(q, ctx, 'ai.feedback', 'ai_prediction', predId, { kind: p.kind, target: `${p.target_type}:${p.target_id}`, predicted: p.label, outcome, final_label: finalLabel, note: b.note, applied });
      await this.audit.emit(q, ctx, 'FeedbackRecorded', 'ai_prediction', predId, { kind: p.kind, outcome });
      return { ok: true, outcome, applied };
    });
  }

  // =============================================================================== queries
  async queue(ctx: ReqCtx, kind?: string) {
    return this.db.tx(ctx, async (q) => {
      const rows = await q.many(`
        SELECT p.pred_id, p.kind, p.target_type, p.target_id, p.label, p.score, p.top_k, p.explanation, p.outcome, p.created_at, m.version AS model_version,
               CASE p.target_type
                 WHEN 'invoice' THEN (SELECT json_build_object('number', i.number, 'contact', c.name, 'total', i.total, 'currency', i.currency, 'status', i.status, 'issue_date', i.issue_date, 'id', i.invoice_id)
                                       FROM invoice i JOIN contact c USING (contact_id) WHERE i.invoice_id = p.target_id)
                 WHEN 'invoice_line' THEN (SELECT json_build_object('number', i.number, 'invoice_id', i.invoice_id, 'description', l.description, 'amount', l.amount, 'status', i.status, 'contact', c.name)
                                       FROM invoice_line l JOIN invoice i USING (invoice_id) JOIN contact c USING (contact_id) WHERE l.line_id = p.target_id)
                 WHEN 'bank_transaction' THEN (SELECT json_build_object('description', b.description, 'amount', b.amount, 'date', b.txn_date, 'status', b.status, 'bank_account_id', b.bank_account_id)
                                       FROM bank_transaction b WHERE b.bank_txn_id = p.target_id)
                 WHEN 'expense' THEN (SELECT json_build_object('merchant', x.merchant, 'amount', x.amount, 'date', x.expense_date, 'status', x.status, 'claimant', u.full_name)
                                       FROM expense x JOIN app_user u USING (user_id) WHERE x.expense_id = p.target_id)
               END AS target
          FROM ai_prediction p LEFT JOIN ml_model m ON m.model_id = p.model_id
         WHERE p.outcome = 'pending' AND p.kind IN ('categorisation', 'anomaly') AND ($1::text IS NULL OR p.kind = $1)
         ORDER BY CASE p.kind WHEN 'anomaly' THEN 0 ELSE 1 END, p.score DESC, p.pred_id DESC LIMIT 300`, [kind ?? null]);
      // reviewers without the target's read permission should not see its details (least privilege)
      return rows.filter((r) => r.target && (r.kind !== 'anomaly' || has(ctx.user, 'ap.bill.read')));
    });
  }

  async decisions(ctx: ReqCtx, f: { kind?: string; outcome?: string; page: number; pageSize: number }) {
    return this.db.tx(ctx, async (q) => {
      const w = new Filters().add('p.kind = ?', f.kind).add('p.outcome = ?', f.outcome);
      const total = await q.one(`SELECT count(*)::int AS n FROM ai_prediction p ${w.sql}`, w.params);
      const rows = await q.many(`SELECT p.pred_id, p.kind, p.target_type, p.target_id, p.label, p.score, p.outcome, p.final_label, p.created_at, p.reviewed_at,
                                        p.explanation->'reasons' AS reasons, m.name AS model_name, m.version AS model_version, u.full_name AS reviewed_by_name
                                   FROM ai_prediction p LEFT JOIN ml_model m ON m.model_id = p.model_id LEFT JOIN app_user u ON u.user_id = p.reviewed_by
                                   ${w.sql} ORDER BY p.pred_id DESC ${w.page(f.page, f.pageSize)}`, w.params);
      return { total: total.n, rows };
    });
  }

  async models(ctx: ReqCtx) {
    return this.db.tx(ctx, (q) => q.many(`SELECT m.*, t.full_name AS trained_by_name, a.full_name AS approved_by_name,
                                                 (SELECT count(*) FROM ai_prediction p WHERE p.model_id = m.model_id) AS predictions
                                            FROM ml_model m LEFT JOIN app_user t ON t.user_id = m.trained_by LEFT JOIN app_user a ON a.user_id = m.approved_by
                                           ORDER BY m.name, m.version DESC`));
  }

  /** Model monitoring (thesis §6.8): live accuracy from reviewer outcomes, alert precision, drift (PSI). */
  async monitoring(ctx: ReqCtx) {
    return this.db.tx(ctx, async (q) => {
      const outcomes = await q.many(`
        SELECT p.kind, m.version, date_trunc('week', p.reviewed_at)::date::text AS week,
               count(*) FILTER (WHERE p.outcome = 'accepted')::int AS accepted, count(*) FILTER (WHERE p.outcome = 'corrected')::int AS corrected,
               count(*) FILTER (WHERE p.outcome = 'rejected')::int AS rejected, count(*) FILTER (WHERE p.outcome = 'auto_applied')::int AS auto_applied
          FROM ai_prediction p LEFT JOIN ml_model m ON m.model_id = p.model_id
         WHERE p.reviewed_at IS NOT NULL AND p.reviewed_at > now() - interval '26 weeks'
         GROUP BY 1, 2, 3 ORDER BY 3`);
      const totals = await q.many(`SELECT kind, outcome, count(*)::int AS n FROM ai_prediction GROUP BY kind, outcome ORDER BY kind, outcome`);
      // PSI of bill amounts: reference window = 12 months before training of the production anomaly model, current = last 90 days
      const prod = await this.production(q, 'anomaly');
      let psi: any = null;
      if (prod) {
        const ref = (await q.many(`SELECT ln(greatest(total * fx_rate, 1))::float AS x FROM invoice WHERE direction = 'AP' AND status <> 'draft'
                                     AND created_at BETWEEN $1::timestamptz - interval '365 days' AND $1::timestamptz`, [prod.trained_at])).map((r) => r.x);
        const cur = (await q.many(`SELECT ln(greatest(total * fx_rate, 1))::float AS x FROM invoice WHERE direction = 'AP' AND status <> 'draft' AND created_at > now() - interval '90 days'`)).map((r) => r.x);
        psi = this.psi(ref, cur);
      }
      return { outcomes, totals, drift: { feature: 'log bill amount', ...psi, thresholds: { stable: 0.1, investigate: 0.25 } } };
    });
  }

  private psi(ref: number[], cur: number[]) {
    if (ref.length < 30 || cur.length < 10) return { psi: null, note: 'not enough data' };
    const s = [...ref].sort((a, b) => a - b);
    const edges = Array.from({ length: 9 }, (_, i) => s[Math.floor(((i + 1) / 10) * s.length)]);
    const bin = (xs: number[]) => {
      const c = new Array(10).fill(0);
      for (const x of xs) { let k = 0; while (k < 9 && x > edges[k]) k++; c[k]++; }
      return c.map((n) => Math.max(n / xs.length, 1e-4));
    };
    const e = bin(ref), a = bin(cur);
    const psi = a.reduce((acc, ai, i) => acc + (ai - e[i]) * Math.log(ai / e[i]), 0);
    return { psi: Number(psi.toFixed(4)), reference_n: ref.length, current_n: cur.length, bins: e.map((ei, i) => ({ expected: Number(ei.toFixed(4)), actual: Number(a[i].toFixed(4)) })),
             status: psi < 0.1 ? 'stable' : psi < 0.25 ? 'monitor' : 'drift' };
  }

  // =============================================================================== bootstrap
  onApplicationBootstrap() {
    setTimeout(() => void this.bootstrap(1), 3000);
  }

  /**
   * On first start every tenant gets initial models trained on its seeded history. They are
   * auto-promoted and labelled as such in the model card and audit log, so the demo works out
   * of the box; an ML steward is expected to retrain and approve real models.
   */
  private async bootstrap(attempt: number) {
    try {
      if (!(await this.ml.health())) throw new Error('ML service not reachable');
      const tenants = await this.db.raw((q) => q.many('SELECT * FROM auth_service_users()'));
      for (const t of tenants) {
        const ctx: Actor = { orgId: t.org_id, userId: t.user_id, ip: '127.0.0.1', userAgent: 'fms-bootstrap' };
        for (const name of ['categoriser', 'anomaly', 'forecaster', 'matcher'] as ModelName[]) {
          const has = await this.db.tx(ctx, (q) => q.maybe(`SELECT 1 FROM ml_model WHERE name = $1 AND status IN ('production', 'candidate')`, [name]));
          if (has) continue;
          try {
            const r = await this.train(ctx, name, { bootstrap: true });
            await this.promote(ctx, r.modelId, { bootstrap: true });
            this.log.warn(`org ${t.org_id}: bootstrap ${name} v${r.version} promoted`);
          } catch (e: any) {
            this.log.warn(`org ${t.org_id}: bootstrap ${name} skipped (${e?.response?.message ?? e?.message})`);
          }
        }
        await this.initialInference(ctx).catch((e) => this.log.warn(`org ${t.org_id}: initial inference failed: ${e?.message}`));
      }
    } catch (e: any) {
      if (attempt < 20) setTimeout(() => void this.bootstrap(attempt + 1), 15000);
      else this.log.warn(`AI bootstrap gave up: ${e?.message}`);
    }
  }

  /** Scores open bills and categorises draft bill lines once, so the review queue is populated. */
  private async initialInference(ctx: Actor) {
    await this.db.tx(ctx, async (q) => {
      const done = await q.maybe(`SELECT 1 FROM ai_prediction WHERE model_id IS NOT NULL LIMIT 1`);
      if (done) return;
      const bills = await q.many(`SELECT invoice_id FROM invoice WHERE direction = 'AP' AND status = 'pending_approval'`);
      await this.scoreBills(q, ctx, bills.map((b) => b.invoice_id));
      const lines = await q.many(`SELECT l.line_id, c.name || ' ' || l.description AS text FROM invoice_line l JOIN invoice i USING (invoice_id) JOIN contact c USING (contact_id)
                                   WHERE i.direction = 'AP' AND i.status = 'draft' AND l.account_id IS NULL`);
      await this.categorise(q, ctx, lines.map((l) => ({ targetType: 'invoice_line', targetId: l.line_id, text: l.text })), { applyTo: 'invoice_line' });
    });
  }
}

