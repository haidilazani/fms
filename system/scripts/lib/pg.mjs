// Embedded PostgreSQL lifecycle + migration runner.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import pg from 'pg';
import EmbeddedPostgres from 'embedded-postgres';
import { ROOT, superuserConn } from './env.mjs';

export const MIGRATIONS_DIR = path.join(ROOT, 'database', 'migrations');

export function portOpen(port, host = '127.0.0.1', timeout = 600) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

function clearStalePid(dataDir) {
  const pidFile = path.join(dataDir, 'postmaster.pid');
  if (!fs.existsSync(pidFile)) return;
  const pid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]);
  try { process.kill(pid, 0); } catch { fs.rmSync(pidFile); }
}

/**
 * Starts the embedded cluster (initialising it on first run) unless something already
 * listens on the configured port. Returns { cluster, external }.
 */
export async function startCluster(cfg, { log = () => {} } = {}) {
  if (await portOpen(cfg.pg.port, cfg.pg.host)) {
    await assertOurServer(cfg);
    return { cluster: null, external: true };
  }
  fs.mkdirSync(path.dirname(cfg.pg.dataDir), { recursive: true });
  clearStalePid(cfg.pg.dataDir);
  const cluster = new EmbeddedPostgres({
    databaseDir: cfg.pg.dataDir,
    port: cfg.pg.port,
    user: cfg.pg.superuser,
    password: cfg.pg.superuserPassword,
    authMethod: 'scram-sha-256',
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--no-locale'],
    postgresFlags: ['-c', `listen_addresses=${cfg.pg.host}`, '-c', 'timezone=UTC', '-c', 'log_timezone=UTC', '-c', 'max_connections=60'],
    onLog: (m) => log(String(m).trim()),
    onError: (m) => log(`[pg] ${m instanceof Error ? m.message : String(m)}`),
  });
  if (!fs.existsSync(path.join(cfg.pg.dataDir, 'PG_VERSION'))) {
    log('Initialising new PostgreSQL cluster in ' + cfg.pg.dataDir);
    await cluster.initialise();
  }
  await cluster.start();
  await ensureDatabase(cfg);
  return { cluster, external: false };
}

async function assertOurServer(cfg) {
  const c = new pg.Client(superuserConn(cfg, 'postgres'));
  try { await c.connect(); }
  catch (e) {
    throw new Error(`Port ${cfg.pg.port} is in use by a PostgreSQL server that rejected the FMS superuser credentials (${e.message}). Change PGPORT in .env.`);
  } finally { await c.end().catch(() => {}); }
}

export async function ensureDatabase(cfg) {
  const c = new pg.Client(superuserConn(cfg, 'postgres'));
  await c.connect();
  try {
    const { rowCount } = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [cfg.pg.database]);
    if (!rowCount) await c.query(`CREATE DATABASE ${pg.escapeIdentifier(cfg.pg.database)} TEMPLATE template0 ENCODING 'UTF8'`);
  } finally { await c.end(); }
}

export async function dropDatabase(cfg) {
  const c = new pg.Client(superuserConn(cfg, 'postgres'));
  await c.connect();
  try {
    await c.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()', [cfg.pg.database]);
    await c.query(`DROP DATABASE IF EXISTS ${pg.escapeIdentifier(cfg.pg.database)}`);
    for (const r of ['fms_app', 'fms_readonly', 'fms_owner']) {
      await c.query(`DROP ROLE IF EXISTS ${r}`).catch(() => {});
    }
  } finally { await c.end(); }
}

/** Applies pending migrations in order. Each file runs in its own transaction. */
export async function migrate(cfg, { log = console.log } = {}) {
  const c = new pg.Client(superuserConn(cfg));
  await c.connect();
  try {
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const applied = new Map((await c.query('SELECT version, checksum FROM schema_migrations')).rows.map((r) => [r.version, r.checksum]));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    let count = 0;
    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex').slice(0, 16);
      if (applied.has(file)) {
        if (applied.get(file) !== checksum) log(`  ! ${file} changed after it was applied (run "npm run db:reset" to rebuild)`);
        continue;
      }
      const asSuperuser = /^--\s*run-as:\s*superuser/m.test(sql.split('\n').slice(0, 3).join('\n'));
      await c.query('BEGIN');
      try {
        if (!asSuperuser) await c.query('SET LOCAL ROLE fms_owner');
        await c.query(sql);
        await c.query('RESET ROLE');
        await c.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [file, checksum]);
        await c.query('COMMIT');
        log(`  ✓ ${file}`);
        count++;
      } catch (e) {
        await c.query('ROLLBACK');
        const pos = e.position ? ` (at: ${sql.slice(Math.max(0, e.position - 80), Number(e.position) + 40).replace(/\s+/g, ' ')})` : '';
        throw new Error(`Migration ${file} failed: ${e.message}${pos}`);
      }
    }
    // Credentials and secrets live in .env, never in migration files.
    await c.query(`ALTER ROLE fms_app WITH LOGIN PASSWORD ${pg.escapeLiteral(cfg.pg.appPassword)}`);
    await c.query(`ALTER ROLE fms_readonly WITH LOGIN PASSWORD ${pg.escapeLiteral(cfg.pg.readonlyPassword)}`);
    await c.query('GRANT SELECT ON schema_migrations TO fms_readonly');
    await c.query(`INSERT INTO fms_secret (name, value) VALUES ('rls', $1) ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value`, [cfg.rlsSecret]);
    return count;
  } finally { await c.end(); }
}

/** HMAC signature over "org:user" that RLS policies verify (see fms_ctx_org()). */
export function ctxSignature(secret, orgId, userId) {
  return crypto.createHmac('sha256', secret).update(`${orgId}:${userId}`).digest('hex');
}
