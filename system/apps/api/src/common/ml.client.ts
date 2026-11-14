import { Injectable, Logger, ServiceUnavailableException, HttpException } from '@nestjs/common';
import { config } from '../config';

/**
 * Client of the Python ML sidecar. The sidecar is optional at runtime: when it is down the
 * accounting core keeps working and AI features report themselves unavailable (graceful degradation).
 */
@Injectable()
export class MlClient {
  private readonly log = new Logger('ML');

  async post<T = any>(path: string, body: unknown, timeoutMs = 20000): Promise<T> {
    return this.request<T>(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, timeoutMs);
  }

  async upload<T = any>(path: string, file: Buffer, filename: string, mime: string, timeoutMs = 30000): Promise<T> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file)], { type: mime }), filename);
    form.append('mime', mime);
    return this.request<T>(path, { method: 'POST', body: form }, timeoutMs);
  }

  async health(): Promise<boolean> {
    try { await this.request('/health', { method: 'GET' }, 2000); return true; } catch { return false; }
  }

  private async request<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
    let res: Response;
    try {
      res = await fetch(config.ml.url + path, { ...init, headers: { ...(init.headers as any), 'x-ml-token': config.ml.token }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e: any) {
      this.log.warn(`ML service unreachable (${path}): ${e?.message}`);
      throw new ServiceUnavailableException({ code: 'ML_UNAVAILABLE', message: 'The AI service is not available right now. Core accounting is unaffected; try again later.' });
    }
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = typeof body?.detail === 'string' ? body.detail : JSON.stringify(body?.detail ?? body);
      throw new HttpException({ code: 'ML_ERROR', message: `AI service: ${detail}` }, res.status === 404 ? 404 : res.status === 422 ? 422 : 502);
    }
    return body as T;
  }
}
