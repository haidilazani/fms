// Minimal .env loader shared by all scripts (no dependency on dotenv).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ENV_FILE = path.join(ROOT, '.env');
export const DATA_DIR = path.join(ROOT, '.data');

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    out[key] = val;
  }
  return out;
}

export function loadEnv() {
  if (fs.existsSync(ENV_FILE)) {
    const parsed = parseEnv(fs.readFileSync(ENV_FILE, 'utf8'));
    for (const [k, v] of Object.entries(parsed)) if (process.env[k] === undefined) process.env[k] = v;
  }
  return config();
}

const rand = (n = 24) => crypto.randomBytes(n).toString('base64url');

/** Writes .env with freshly generated secrets if it does not exist yet. */
export function ensureEnvFile() {
  if (fs.existsSync(ENV_FILE)) return false;
  const tpl = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const filled = tpl
    .replace('PG_SUPERUSER_PASSWORD=change-me', `PG_SUPERUSER_PASSWORD=${rand()}`)
    .replace('FMS_APP_PASSWORD=change-me', `FMS_APP_PASSWORD=${rand()}`)
    .replace('FMS_READONLY_PASSWORD=change-me', `FMS_READONLY_PASSWORD=${rand()}`)
    .replace('FMS_RLS_SECRET=change-me', `FMS_RLS_SECRET=${crypto.randomBytes(32).toString('hex')}`)
    .replace('FMS_DATA_KEY=change-me', `FMS_DATA_KEY=${crypto.randomBytes(32).toString('base64')}`)
    .replace('ML_SERVICE_TOKEN=change-me', `ML_SERVICE_TOKEN=${rand()}`);
  fs.writeFileSync(ENV_FILE, filled, { mode: 0o600 });
  return true;
}

export function config() {
  const e = process.env;
  return {
    pg: {
      host: e.PGHOST || '127.0.0.1',
      port: Number(e.PGPORT || 54329),
      database: e.PGDATABASE || 'fms',
      superuser: e.PG_SUPERUSER || 'postgres',
      superuserPassword: e.PG_SUPERUSER_PASSWORD || '',
      appPassword: e.FMS_APP_PASSWORD || '',
      readonlyPassword: e.FMS_READONLY_PASSWORD || '',
      dataDir: path.join(DATA_DIR, 'pg'),
    },
    rlsSecret: e.FMS_RLS_SECRET || '',
    dataKey: e.FMS_DATA_KEY || '',
    mlToken: e.ML_SERVICE_TOKEN || '',
    ports: { api: Number(e.API_PORT || 4000), web: Number(e.WEB_PORT || 3000), ml: Number(e.ML_PORT || 8001) },
    demoPassword: e.DEMO_PASSWORD || 'Demo@12345',
  };
}

export function superuserConn(cfg, database = cfg.pg.database) {
  return { host: cfg.pg.host, port: cfg.pg.port, user: cfg.pg.superuser, password: cfg.pg.superuserPassword, database };
}
