export function money(v: unknown, currency = 'MYR', opts: { sign?: boolean; dp?: number } = {}) {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '—';
  const dp = opts.dp ?? 2;
  const s = Math.abs(n).toLocaleString('en-MY', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  const sym = currency === 'MYR' ? 'RM' : currency;
  return `${n < 0 ? '−' : opts.sign && n > 0 ? '+' : ''}${sym} ${s}`;
}

/** Plain number with thousands separators (for tables where the currency is in the header). */
export function num(v: unknown, dp = 2) {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-MY', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function compact(v: unknown) {
  const n = Number(v ?? 0);
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(0)}k` : a.toFixed(0);
  return `${n < 0 ? '−' : ''}${s}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function date(v: unknown) {
  if (!v) return '—';
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function dateTime(v: unknown) {
  if (!v) return '—';
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return `${date(d.toISOString())} ${d.toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

export const monthLabel = (ym: string) => { const [y, m] = ym.split('-'); return `${MONTHS[Number(m) - 1]} ${y.slice(2)}`; };
export const pct = (v: unknown, dp = 0) => `${(Number(v ?? 0) * 100).toFixed(dp)}%`;
export const today = () => new Date().toISOString().slice(0, 10);
export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
