import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { config } from '../../config';
import { AuditService } from '../../common/audit.service';
import { Ctx, ReqCtx, RequirePerm } from '../../common/auth';
import { DbService, Q } from '../../common/db.service';
import { ZodPipe } from '../../common/http';

/** Groups follow the ERD colour legend of thesis Figure 5.2. */
export const TABLE_GROUPS: Record<string, string[]> = {
  'Identity & security': ['organization', 'app_user', 'role', 'user_role', 'sod_rule', 'user_session'],
  'Accounting core': ['account', 'accounting_period', 'journal_entry', 'journal_line', 'fx_rate', 'tax_code', 'number_sequence'],
  'Sub-ledgers & documents': ['contact', 'invoice', 'invoice_line', 'payment', 'document', 'expense'],
  'Banking': ['bank_account', 'bank_import_batch', 'bank_transaction', 'reconciliation_match'],
  'Planning': ['budget', 'budget_line'],
  'AI governance': ['ml_model', 'ai_prediction'],
  'Immutable audit & integration': ['audit_log', 'outbox_event', 'idempotency_key', 'webhook_endpoint', 'einvoice_submission'],
  'Reporting views': ['v_ledger_lines', 'v_account_balances', 'v_open_items', 'v_ai_decision_log', 'v_app_user_public'],
  'System': ['schema_migrations', 'fms_secret'],
};
const ERD_ENTITIES = new Set(['organization', 'app_user', 'role', 'user_role', 'audit_log', 'account', 'journal_entry', 'journal_line', 'tax_code', 'fx_rate', 'contact', 'invoice',
  'invoice_line', 'payment', 'document', 'bank_account', 'bank_transaction', 'reconciliation_match', 'expense', 'budget', 'budget_line', 'ml_model', 'ai_prediction']);
const groupOf = (t: string) => Object.entries(TABLE_GROUPS).find(([, ts]) => ts.includes(t))?.[0] ?? 'Other';

const RowsQ = z.object({
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50),
  sort: z.string().max(63).optional(), dir: z.enum(['asc', 'desc']).default('desc'), col: z.string().max(63).optional(), val: z.string().max(200).optional(),
});
const QueryBody = z.object({ sql: z.string().min(1).max(10000) });

@Controller('v1/db')
export class DbExplorerController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  private async objects(q: Q) {
    return q.many(`
      SELECT c.relname AS name, CASE c.relkind WHEN 'v' THEN 'view' ELSE 'table' END AS kind, obj_description(c.oid) AS comment,
             c.relrowsecurity AS rls, c.relforcerowsecurity AS rls_forced, c.reltuples::bigint AS estimated_rows,
             has_table_privilege('fms_readonly', c.oid, 'SELECT') AS readable,
             EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                      AND has_column_privilege('fms_readonly', c.oid, a.attnum, 'SELECT')) AS some_columns_readable,
             (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)::int AS columns,
             pg_total_relation_size(c.oid) AS bytes
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v') ORDER BY c.relname`);
  }

  private async assertObject(q: Q, name: string) {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new BadRequestException('Invalid table name');
    const o = (await this.objects(q)).find((x) => x.name === name);
    if (!o) throw new NotFoundException(`No table or view "${name}"`);
    return o;
  }

  @RequirePerm('db.explorer.read')
  @Get('info')
  info(@Ctx() ctx: ReqCtx) {
    return this.db.readonly(ctx, async (q) => ({
      engine: (await q.one('SELECT version() AS v')).v,
      database: config.pg.database, host: config.pg.host, port: config.pg.port,
      size: (await q.one('SELECT pg_size_pretty(pg_database_size(current_database())) AS s')).s,
      session: await q.one(`SELECT current_user AS role, current_setting('transaction_read_only') AS read_only, fms_ctx_org() AS tenant`),
      roles: [
        { name: 'postgres', use: 'DBA / migrations (superuser — bypasses row-level security). Password: PG_SUPERUSER_PASSWORD in .env' },
        { name: 'fms_owner', use: 'Owns all objects; SECURITY DEFINER functions (posting engine, auth, audit chain) run as it. Cannot log in.' },
        { name: 'fms_app', use: 'API runtime role: DML only, row-level security enforced. Password: FMS_APP_PASSWORD' },
        { name: 'fms_readonly', use: 'This explorer: SELECT only, row-level security enforced, credential columns hidden. Password: FMS_READONLY_PASSWORD' },
      ],
      connectionString: `postgresql://postgres:<PG_SUPERUSER_PASSWORD>@${config.pg.host}:${config.pg.port}/${config.pg.database}`,
      tools: ['TablePlus', 'DBeaver', 'pgAdmin 4', 'DataGrip', 'psql', 'VS Code PostgreSQL extension', 'npm run db:sql -- "select ..." [--org 1]'],
    }));
  }

  /** Tables and views with tenant-scoped row counts (counted as fms_readonly inside the caller's tenant). */
  @RequirePerm('db.explorer.read')
  @Get('tables')
  tables(@Ctx() ctx: ReqCtx) {
    return this.db.readonly(ctx, async (q) => {
      const objs = await this.objects(q);
      const out = [];
      for (const o of objs) {
        let rows: number | null = null;
        if (o.readable || o.some_columns_readable) rows = (await q.one(`SELECT count(*)::int AS n FROM ${q.client.escapeIdentifier(o.name)}`)).n;
        out.push({ ...o, rows, group: groupOf(o.name), erdEntity: ERD_ENTITIES.has(o.name) });
      }
      return { groups: Object.keys(TABLE_GROUPS), tables: out };
    }, 15000);
  }

  @RequirePerm('db.explorer.read')
  @Get('tables/:name')
  table(@Ctx() ctx: ReqCtx, @Param('name') name: string) {
    return this.db.readonly(ctx, async (q) => {
      const o = await this.assertObject(q, name);
      const columns = await q.many(`
        SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
               pg_get_expr(d.adbin, d.adrelid) AS default, col_description(a.attrelid, a.attnum) AS comment,
               a.attgenerated <> '' AS generated, a.attidentity <> '' AS identity,
               has_column_privilege('fms_readonly', a.attrelid, a.attnum, 'SELECT') AS readable
          FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
         WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [name]);
      const constraints = await q.many(`SELECT conname AS name, CASE contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'f' THEN 'FOREIGN KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'c' THEN 'CHECK' WHEN 'x' THEN 'EXCLUDE' ELSE contype::text END AS type,
                                               pg_get_constraintdef(oid) AS definition, confrelid::regclass::text AS references
                                          FROM pg_constraint WHERE conrelid = $1::regclass ORDER BY contype, conname`, [name]);
      const referencedBy = await q.many(`SELECT conrelid::regclass::text AS table, conname AS name, pg_get_constraintdef(oid) AS definition
                                           FROM pg_constraint WHERE confrelid = $1::regclass AND contype = 'f' ORDER BY 1`, [name]);
      const indexes = await q.many(`SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1 ORDER BY indexname`, [name]);
      const triggers = await q.many(`SELECT t.tgname AS name, pg_get_triggerdef(t.oid) AS definition, p.proname AS function, obj_description(p.oid) AS comment,
                                            t.tgconstraint <> 0 AS constraint_trigger
                                       FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal ORDER BY t.tgname`, [name]);
      const policies = await q.many(`SELECT policyname AS name, cmd, roles::text[] AS roles, qual AS using, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [name]);
      const privileges = await q.many(`SELECT grantee, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges FROM information_schema.role_table_grants
                                        WHERE table_schema = 'public' AND table_name = $1 AND grantee IN ('fms_app', 'fms_readonly') GROUP BY grantee`, [name]);
      const definition = o.kind === 'view' ? (await q.one(`SELECT pg_get_viewdef($1::regclass, true) AS d`, [name])).d : null;
      return { ...o, group: groupOf(name), columns, constraints, referencedBy, indexes, triggers, policies, privileges, definition };
    });
  }

  @RequirePerm('db.explorer.read')
  @Get('tables/:name/rows')
  rows(@Ctx() ctx: ReqCtx, @Param('name') name: string, @Query(new ZodPipe(RowsQ)) f: z.infer<typeof RowsQ>) {
    return this.db.readonly(ctx, async (q) => {
      const o = await this.assertObject(q, name);
      if (!o.readable && !o.some_columns_readable) return { columns: [], hidden: ['(no access)'], rows: [], total: 0, note: 'This table holds secrets and is not readable by the explorer role.' };
      const cols = await q.many(`SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, has_column_privilege('fms_readonly', a.attrelid, a.attnum, 'SELECT') AS readable
                                   FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [name]);
      const visible = cols.filter((c) => c.readable);
      const id = (s: string) => q.client.escapeIdentifier(s);
      const params: unknown[] = [];
      let where = '';
      if (f.col && f.val !== undefined && f.val !== '') {
        if (!visible.some((c) => c.name === f.col)) throw new BadRequestException('Unknown filter column');
        params.push(`%${f.val}%`);
        where = `WHERE ${id(f.col)}::text ILIKE $1`;
      }
      const sortCol = f.sort && visible.some((c) => c.name === f.sort) ? f.sort : visible[0]?.name;
      const total = (await q.one(`SELECT count(*)::int AS n FROM ${id(name)} ${where}`, params)).n;
      params.push(f.pageSize, (f.page - 1) * f.pageSize);
      const rows = await q.many(`SELECT ${visible.map((c) => id(c.name)).join(', ')} FROM ${id(name)} ${where}
                                  ORDER BY ${id(sortCol)} ${f.dir === 'asc' ? 'ASC' : 'DESC'} NULLS LAST LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
      return { columns: visible, hidden: cols.filter((c) => !c.readable).map((c) => c.name), rows, total, page: f.page, pageSize: f.pageSize, sort: sortCol, dir: f.dir };
    }, 10000);
  }

  @RequirePerm('db.explorer.read')
  @Get('relationships')
  relationships(@Ctx() ctx: ReqCtx) {
    return this.db.readonly(ctx, (q) => q.many(`
      SELECT c.conrelid::regclass::text AS from_table, c.confrelid::regclass::text AS to_table, c.conname AS name,
             (SELECT string_agg(a.attname, ', ') FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k) AS columns
        FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE c.contype = 'f' AND n.nspname = 'public' ORDER BY 1, 2`));
  }

  /**
   * Read-only SQL console. Defence in depth: fms_readonly role (no write grants, no secrets),
   * READ ONLY transaction that is always rolled back, extended protocol (one statement only),
   * 5 s statement timeout, 500-row cap, and the HMAC-signed tenant context so RLS cannot be
   * bypassed with set_config(). Every query is written to the audit log.
   */
  @RequirePerm('db.explorer.query')
  @Post('query')
  async query(@Ctx() ctx: ReqCtx, @Body(new ZodPipe(QueryBody)) b: z.infer<typeof QueryBody>) {
    const sql = b.sql.trim().replace(/;+\s*$/, '');
    const t0 = Date.now();
    let result: any;
    try {
      result = await this.db.readonly(ctx, async (q) => {
        const r = await q.client.query({ text: `SELECT * FROM (${sql}\n) AS fms_query LIMIT 501`, values: [], queryMode: 'extended' } as any);
        return { columns: r.fields.map((f: any) => f.name), rows: r.rows.slice(0, 500), truncated: r.rows.length > 500 };
      });
    } catch (e: any) {
      result = { error: e?.message ?? String(e), position: e?.position ? Number(e.position) : undefined, code: e?.code };
    }
    const ms = Date.now() - t0;
    await this.db.tx(ctx, (q) => this.audit.log(q, ctx, 'db.query', 'database', null, { sql: sql.slice(0, 2000), ok: !result.error, rows: result.rows?.length, ms, error: result.error }));
    return { ...result, ms, executedAs: 'fms_readonly (read-only transaction, tenant-scoped)', note: 'Only a single SELECT/WITH query is accepted; results are capped at 500 rows.' };
  }
}
