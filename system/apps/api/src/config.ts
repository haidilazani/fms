import fs from 'node:fs';
import path from 'node:path';

/** Repository root (system/). Works from src/ (ts) and dist/ (js). */
export const ROOT = path.resolve(__dirname, '..', '..', '..');

function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('=');
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (process.env[k] === undefined) process.env[k] = v;
  }
}
loadDotEnv();

const e = process.env;
function required(name: string): string {
  const v = e[name];
  if (!v) throw new Error(`Missing ${name} in .env (run "npm run setup")`);
  return v;
}

export const config = {
  production: e.NODE_ENV === 'production',
  port: Number(e.API_PORT || 4000),
  webOrigin: `http://localhost:${e.WEB_PORT || 3000}`,
  pg: {
    host: e.PGHOST || '127.0.0.1',
    port: Number(e.PGPORT || 54329),
    database: e.PGDATABASE || 'fms',
    appPassword: required('FMS_APP_PASSWORD'),
    readonlyPassword: required('FMS_READONLY_PASSWORD'),
  },
  rlsSecret: required('FMS_RLS_SECRET'),
  dataKey: required('FMS_DATA_KEY'),
  ml: { url: `http://127.0.0.1:${e.ML_PORT || 8001}`, token: required('ML_SERVICE_TOKEN') },
  sessionTtlHours: Number(e.SESSION_TTL_HOURS || 12),
  storageDir: path.join(ROOT, '.data', 'storage'),
  anchorFile: path.join(ROOT, '.data', 'audit-anchors.jsonl'),
};
