#!/usr/bin/env node
// Database CLI.
//   node scripts/db.mjs start     run PostgreSQL in the foreground (Ctrl+C to stop)
//   node scripts/db.mjs migrate   apply pending migrations
//   node scripts/db.mjs seed      load demo data (only into an empty database)
//   node scripts/db.mjs reset     drop + recreate + migrate + seed  (destroys all data!)
//   node scripts/db.mjs info      connection details for GUI tools (TablePlus, DBeaver, pgAdmin, psql)
//   node scripts/db.mjs sql "<query>" [--org <id>]   run one query as superuser, or as fms_readonly within a tenant
import pg from 'pg';
import { loadEnv, ensureEnvFile, superuserConn } from './lib/env.mjs';
import { startCluster, migrate, dropDatabase, ensureDatabase, ctxSignature } from './lib/pg.mjs';

ensureEnvFile();
const cfg = loadEnv();
const [cmd = 'help', ...args] = process.argv.slice(2);
const log = (...m) => console.log(...m);

async function withCluster(fn) {
  const { cluster } = await startCluster(cfg);
  try { return await fn(); } finally { if (cluster) await cluster.stop(); }
}

async function seed() {
  const { seedDatabase } = await import('../database/seed/seed.mjs');
  return seedDatabase(cfg, { log });
}

function info() {
  const { host, port, database, superuser } = cfg.pg;
  log(`
PostgreSQL connection details (server must be running: "npm run dev" or "npm run db"):

  Host      ${host}
  Port      ${port}
  Database  ${database}

  Role          Password (.env key)        Use
  ${superuser.padEnd(13)} PG_SUPERUSER_PASSWORD      DBA: sees every tenant (row-level security bypassed)
  fms_app       FMS_APP_PASSWORD           API runtime role: RLS enforced
  fms_readonly  FMS_READONLY_PASSWORD      SELECT only, RLS enforced, secret columns hidden

  URL (DBA): postgresql://${superuser}:<PG_SUPERUSER_PASSWORD>@${host}:${port}/${database}

The fms_* roles see rows only inside a signed tenant context, which the API sets per request.
To browse one tenant as fms_readonly from the terminal:  npm run db:sql -- "select * from account" --org 1
`);
}

async function sql() {
  const orgIdx = args.indexOf('--org');
  const org = orgIdx >= 0 ? args[orgIdx + 1] : null;
  const text = (orgIdx >= 0 ? args.filter((_, i) => i !== orgIdx && i !== orgIdx + 1) : args).join(' ');
  if (!text) throw new Error('usage: npm run db:sql -- "<query>" [--org <id>]');
  const conn = org
    ? { host: cfg.pg.host, port: cfg.pg.port, database: cfg.pg.database, user: 'fms_readonly', password: cfg.pg.readonlyPassword }
    : superuserConn(cfg);
  const c = new pg.Client(conn);
  await c.connect();
  try {
    if (org) {
      await c.query('BEGIN READ ONLY');
      const su = new pg.Client(superuserConn(cfg));
      await su.connect();
      const { rows } = await su.query('SELECT min(user_id) AS uid FROM app_user WHERE org_id = $1 AND is_service', [org]);
      await su.end();
      const uid = String(rows[0]?.uid ?? 0);
      await c.query(`SELECT set_config('app.org_id',$1,true), set_config('app.user_id',$2,true), set_config('app.ctx_sig',$3,true)`,
        [String(org), uid, ctxSignature(cfg.rlsSecret, org, uid)]);
    }
    const res = await c.query(text);
    const rows = Array.isArray(res) ? res.at(-1).rows : res.rows;
    if (rows?.length) console.table(rows.slice(0, 200));
    else log(`OK (${(Array.isArray(res) ? res.at(-1) : res).rowCount ?? 0} rows)`);
    if (org) await c.query('ROLLBACK');
  } finally { await c.end(); }
}

try {
  switch (cmd) {
    case 'start': {
      const { cluster, external } = await startCluster(cfg, { log: (m) => /ready to accept|error|FATAL/i.test(m) && log('[pg]', m) });
      if (external) { log(`PostgreSQL is already running on port ${cfg.pg.port}.`); break; }
      const n = await migrate(cfg, { log });
      log(`PostgreSQL ${cfg.pg.host}:${cfg.pg.port}/${cfg.pg.database} is running (${n} new migrations). Ctrl+C to stop.`);
      const stop = async () => { await cluster.stop(); process.exit(0); };
      process.on('SIGINT', stop); process.on('SIGTERM', stop);
      setInterval(() => {}, 1 << 30);
      break;
    }
    case 'migrate':
      await withCluster(async () => { const n = await migrate(cfg, { log }); log(`${n} migration(s) applied.`); });
      break;
    case 'seed':
      await withCluster(async () => { await migrate(cfg, { log }); await seed(); });
      break;
    case 'reset':
      await withCluster(async () => {
        log('Dropping database and FMS roles ...');
        await dropDatabase(cfg);
        await ensureDatabase(cfg);
        await migrate(cfg, { log });
        await seed();
      });
      break;
    case 'info':
      info();
      break;
    case 'sql':
      await withCluster(sql);
      break;
    default:
      log('Commands: start | migrate | seed | reset | info | sql "<query>" [--org <id>]');
  }
} catch (e) {
  console.error('\n✗', e.message);
  process.exit(1);
}
