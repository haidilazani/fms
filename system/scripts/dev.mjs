#!/usr/bin/env node
// Starts the whole system: PostgreSQL (embedded) -> migrations/seed -> ML sidecar -> API -> web.
//   node scripts/dev.mjs            development (API and web with hot reload)
//   node scripts/dev.mjs --prod     run the built API and web (after `npm run build`)
//   node scripts/dev.mjs --no-web   database + ML + API only
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { ROOT, loadEnv, ensureEnvFile, superuserConn } from './lib/env.mjs';
import { startCluster, migrate, portOpen } from './lib/pg.mjs';

ensureEnvFile();
const cfg = loadEnv();
const args = new Set(process.argv.slice(2));
const PROD = args.has('--prod');
const COLORS = { db: 36, ml: 35, api: 33, web: 32, fms: 37 };
const log = (tag, msg) => {
  for (const line of String(msg).split(/\r?\n/)) if (line.trim()) process.stdout.write(`\x1b[${COLORS[tag] ?? 37}m${tag.padEnd(4)}\x1b[0m ${line}\n`);
};

const children = [];
function run(tag, cmd, argv, opts) {
  const p = spawn(cmd, argv, { stdio: ['ignore', 'pipe', 'pipe'], ...opts, env: { ...process.env, ...opts.env, FORCE_COLOR: '1' } });
  p.stdout.on('data', (d) => log(tag, d));
  p.stderr.on('data', (d) => log(tag, d));
  p.on('exit', (code) => { if (!stopping) log('fms', `${tag} exited with code ${code}`); });
  children.push(p);
  return p;
}

async function waitFor(port, label, timeoutMs = 120000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await portOpen(port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  log('fms', `${label} did not open port ${port} within ${timeoutMs / 1000}s`);
  return false;
}

let stopping = false, cluster = null;
async function stop() {
  if (stopping) return;
  stopping = true;
  log('fms', 'Shutting down ...');
  for (const c of children) c.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 1500));
  if (cluster) await cluster.stop().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

try {
  log('db', `Starting PostgreSQL on ${cfg.pg.host}:${cfg.pg.port} (data: .data/pg) ...`);
  ({ cluster } = await startCluster(cfg, { log: (m) => /FATAL|ERROR/.test(m) && log('db', m) }));
  const n = await migrate(cfg, { log: (m) => log('db', m) });
  log('db', `PostgreSQL ready${n ? ` (${n} migrations applied)` : ''}`);
  const c = new pg.Client(superuserConn(cfg));
  await c.connect();
  const { rows } = await c.query('SELECT count(*)::int AS n FROM organization');
  await c.end();
  if (!rows[0].n) {
    log('db', 'Empty database: loading demo data ...');
    const { seedDatabase } = await import('../database/seed/seed.mjs');
    await seedDatabase(cfg, { log: (m) => log('db', m) });
  }

  const py = path.join(ROOT, 'ml', '.venv', 'bin', 'python');
  if (fs.existsSync(py)) {
    run('ml', py, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(cfg.ports.ml), '--log-level', 'warning'],
      { cwd: path.join(ROOT, 'ml'), env: { ML_SERVICE_TOKEN: cfg.mlToken, FMS_MODELS_DIR: path.join(ROOT, '.data', 'models') } });
  } else {
    log('ml', 'Python environment missing (run "npm run setup"); AI features will report themselves unavailable.');
  }

  const apiDir = path.join(ROOT, 'apps', 'api');
  if (PROD) run('api', process.execPath, ['dist/main.js'], { cwd: apiDir, env: { NODE_ENV: 'production' } });
  else run('api', 'npx', ['nest', 'start', '--watch', '--preserveWatchOutput'], { cwd: apiDir, env: {} });
  await waitFor(cfg.ports.api, 'API', 180000);

  if (!args.has('--no-web')) {
    const webDir = path.join(ROOT, 'apps', 'web');
    run('web', 'npx', ['next', PROD ? 'start' : 'dev', '-p', String(cfg.ports.web), '-H', '127.0.0.1'], { cwd: webDir, env: { API_URL: `http://127.0.0.1:${cfg.ports.api}` } });
    await waitFor(cfg.ports.web, 'Web', 180000);
    log('fms', `\n  FMS is running →  http://localhost:${cfg.ports.web}\n  Sign in with e.g. owner@nusantara.my / ${cfg.demoPassword}   (all demo users: see README)\n  Database: ${cfg.pg.host}:${cfg.pg.port}/${cfg.pg.database}  (npm run db:info)\n`);
  }
} catch (e) {
  log('fms', `Startup failed: ${e.message}`);
  await stop();
}
