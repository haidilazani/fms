export class ApiError extends Error {
  constructor(public status: number, message: string, public body: any) {
    super(message);
  }
  get code(): string | undefined { return this.body?.code; }
}

type Opts = { method?: string; body?: unknown; form?: FormData; headers?: Record<string, string> };

/** All calls go to /api (proxied to NestJS). The custom header is the CSRF defence the API requires. */
export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'fms-web', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body); }
  const res = await fetch(`/api${path}`, { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, credentials: 'same-origin', cache: 'no-store' });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/v1/auth/')) {
      const code = json?.code;
      window.location.href = code === 'MFA_REQUIRED' ? '/login?mfa=1' : `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    }
    const msg = Array.isArray(json?.message) ? json.message.join('; ') : json?.message ?? res.statusText;
    throw new ApiError(res.status, msg, json);
  }
  return json as T;
}

export const get = <T = any>(p: string) => api<T>(p);
export const post = <T = any>(p: string, body: unknown = {}, headers?: Record<string, string>) => api<T>(p, { method: 'POST', body, headers });
export const put = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'PUT', body });
export const patch = <T = any>(p: string, body: unknown = {}) => api<T>(p, { method: 'PATCH', body });
export const del = <T = any>(p: string) => api<T>(p, { method: 'DELETE' });
export const upload = <T = any>(p: string, file: File, extra: Record<string, string> = {}) => {
  const f = new FormData();
  f.append('file', file);
  for (const [k, v] of Object.entries(extra)) f.append(k, v);
  return api<T>(p, { method: 'POST', form: f });
};

export function qs(params: Record<string, unknown>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
}
