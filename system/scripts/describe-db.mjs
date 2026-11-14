// Writes the table/function inventory used in docs/DATABASE.md (run while the database is up).
import fs from 'node:fs';
import pg from 'pg';
import { loadEnv, superuserConn } from './lib/env.mjs';

const cfg = loadEnv();
const c = new pg.Client(superuserConn(cfg));
await c.connect();
const t = (await c.query(`select c.relname n, case c.relkind when 'v' then 'view' else 'table' end k, c.relrowsecurity rls,
  (select count(*) from pg_trigger g where g.tgrelid = c.oid and not g.tgisinternal)::int trig, obj_description(c.oid) cm
  from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relkind in ('r','v') order by c.relkind desc, c.relname`)).rows;
const f = (await c.query(`select p.proname, p.prosecdef, obj_description(p.oid) cm from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proowner = (select oid from pg_roles where rolname = 'fms_owner') and p.prorettype <> 'trigger'::regtype order by 1`)).rows;
await c.end();
const ERD = new Set(['organization', 'app_user', 'role', 'user_role', 'audit_log', 'account', 'journal_entry', 'journal_line', 'tax_code', 'fx_rate', 'contact', 'invoice',
  'invoice_line', 'payment', 'document', 'bank_account', 'bank_transaction', 'reconciliation_match', 'expense', 'budget', 'budget_line', 'ml_model', 'ai_prediction']);
let s = '| Object | Kind | Thesis ERD | RLS | Triggers | Notes |\n|---|---|:-:|:-:|:-:|---|\n'
  + t.map((r) => `| \`${r.n}\` | ${r.k} | ${ERD.has(r.n) ? '✓' : ''} | ${r.rls ? '✓' : ''} | ${r.trig || ''} | ${r.cm ?? ''} |`).join('\n');
s += '\n\n**Functions owned by `fms_owner`**\n\n' + f.map((x) => `- \`${x.proname}()\`${x.prosecdef ? ' — SECURITY DEFINER' : ''}${x.cm ? ` — ${x.cm}` : ''}`).join('\n') + '\n';
fs.writeFileSync(process.argv[2] ?? 'db-inventory.md', s);
console.log(`${t.length} tables/views, ${f.length} functions`);
