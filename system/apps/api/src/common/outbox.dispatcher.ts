import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import crypto from 'node:crypto';
import { DbService } from './db.service';

/**
 * Delivers domain events from the transactional outbox (thesis §7.2: "transactional outbox keeps
 * DB and events consistent"). RabbitMQ is replaced by this in-process poller for the single-node
 * deployment; subscribers here are tenant webhooks signed with HMAC-SHA256 (FR-22).
 */
@Injectable()
export class OutboxDispatcher implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Outbox');
  private timer?: NodeJS.Timeout;
  private running = false;
  private serviceUsers = new Map<number, number>();

  constructor(private readonly db: DbService) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.tick(), 5000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      if (!this.serviceUsers.size) {
        for (const r of await this.db.raw((q) => q.many('SELECT * FROM auth_service_users()'))) this.serviceUsers.set(r.org_id, r.user_id);
      }
      const events = await this.db.raw((q) => q.many('SELECT * FROM outbox_claim(50)'));
      for (const ev of events) {
        let error: string | null = null;
        try { await this.deliver(ev); } catch (e: any) { error = String(e?.message ?? e).slice(0, 500); }
        await this.db.raw((q) => q.exec('SELECT outbox_complete($1, $2)', [ev.event_id, error]));
      }
    } catch (e: any) {
      if (!String(e?.message).includes('ECONNREFUSED')) this.log.warn(`dispatch failed: ${e?.message}`);
    } finally {
      this.running = false;
    }
  }

  private async deliver(ev: any) {
    const uid = this.serviceUsers.get(ev.org_id);
    if (!uid) return;
    const hooks = await this.db.tx({ orgId: ev.org_id, userId: uid }, (q) =>
      q.many(`SELECT webhook_id, url, secret FROM webhook_endpoint WHERE is_active AND (cardinality(events) = 0 OR $1 = ANY(events))`, [ev.event_type]));
    for (const h of hooks) {
      const body = JSON.stringify({ id: ev.event_id, type: ev.event_type, aggregate: ev.aggregate, aggregate_id: ev.aggregate_id, payload: ev.payload, created_at: ev.created_at });
      const sig = crypto.createHmac('sha256', h.secret).update(body).digest('hex');
      let status = 'error';
      try {
        const res = await fetch(h.url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-fms-event': ev.event_type, 'x-fms-signature': `sha256=${sig}` }, signal: AbortSignal.timeout(5000) });
        status = String(res.status);
      } catch (e: any) { status = `error: ${e?.message ?? e}`.slice(0, 120); }
      await this.db.tx({ orgId: ev.org_id, userId: uid }, (q) => q.exec('UPDATE webhook_endpoint SET last_status = $2, last_sent_at = now() WHERE webhook_id = $1', [h.webhook_id, status]));
    }
  }
}
