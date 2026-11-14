#!/usr/bin/env node
// One-time setup: .env with random secrets, Python environment for the ML sidecar,
// PostgreSQL cluster + migrations + demo data, sample files. Safe to re-run.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ensureEnvFile, loadEnv } from './lib/env.mjs';
import { migrate, startCluster } from './lib/pg.mjs';

const step = (m) => console.log(`\n▸ ${m}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });

step('Configuration');
console.log(ensureEnvFile() ? '  created .env with random secrets' : '  .env already exists (kept)');
const cfg = loadEnv();

step('Python environment for the ML sidecar (ml/.venv)');
const venvPy = path.join(ROOT, 'ml', '.venv', 'bin', 'python');
const python = ['python3.14', 'python3.13', 'python3.12', 'python3'].find((p) => { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } });
if (!python) throw new Error('Python 3.12+ is required for the ML sidecar');
if (!fs.existsSync(venvPy)) run(python, ['-m', 'venv', path.join('ml', '.venv')]);
run(venvPy, ['-m', 'pip', 'install', '-q', '--upgrade', 'pip']);
run(venvPy, ['-m', 'pip', 'install', '-q', '-r', path.join('ml', 'requirements.txt')]);
console.log('  ML dependencies installed');

step('Sample documents and bank statements (samples/)');
run(venvPy, [path.join('scripts', 'make-samples.py')]);

step('PostgreSQL (embedded) — initialise, migrate, seed');
const { cluster } = await startCluster(cfg);
try {
  await migrate(cfg, { log: (m) => console.log(m) });
  const { seedDatabase } = await import('../database/seed/seed.mjs');
  await seedDatabase(cfg, { log: (m) => console.log('  ' + m) });
} finally {
  if (cluster) await cluster.stop();
}

console.log(`
✓ Setup complete.

  npm run dev        start everything (database, ML sidecar, API, web) → http://localhost:${cfg.ports.web}
  npm run db:info    connection details for TablePlus / DBeaver / pgAdmin
  npm test           database invariant tests + API end-to-end tests (needs "npm run dev" running)

  Demo users (password ${cfg.demoPassword}): owner@, accountant@, clerk@, employee@, auditor@, admin@, mlsteward@nusantara.my, owner@teratai.my
`);
