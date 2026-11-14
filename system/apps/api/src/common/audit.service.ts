import { Injectable } from '@nestjs/common';
import { ReqCtx } from './auth';
import { Q } from './db.service';

/**
 * Writes audit records in the same transaction as the change they describe (thesis Figure 5.3:
 * "the journal entry and its audit record commit or fail together"). The hash chain itself is
 * computed by the database trigger.
 */
@Injectable()
export class AuditService {
  async log(q: Q, ctx: Pick<ReqCtx, 'orgId' | 'userId'> & Partial<ReqCtx>, action: string, entity: string, entityId: string | number | null,
            after?: unknown, before?: unknown) {
    await q.exec(
      `INSERT INTO audit_log (org_id, user_id, action, entity, entity_id, before, after, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [ctx.orgId, ctx.userId, action, entity, entityId === null ? null : String(entityId),
        before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after),
        ctx.ip ?? null, ctx.userAgent ?? null],
    );
  }

  /** Transactional outbox: domain events committed atomically with the state change. */
  async emit(q: Q, ctx: { orgId: number }, eventType: string, aggregate: string, aggregateId: string | number, payload: unknown = {}) {
    await q.exec(`INSERT INTO outbox_event (org_id, event_type, aggregate, aggregate_id, payload) VALUES ($1, $2, $3, $4, $5)`,
      [ctx.orgId, eventType, aggregate, String(aggregateId), JSON.stringify(payload)]);
  }
}
