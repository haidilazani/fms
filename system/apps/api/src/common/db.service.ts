import { Injectable, Logger, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResultRow, types } from 'pg';
import { config } from '../config';
import { ctxSignature } from './crypto';

// int8 -> number (ids and counts stay far below 2^53); date -> 'YYYY-MM-DD'; numeric stays a string (exact money)
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1082, (v) => v);

export interface TxContext {
  orgId: number;
  userId: number;
  periodOverride?: boolean;
}

/** Thin query helper bound to one transaction. */
export class Q {
  constructor(readonly client: PoolClient) {}
  async many<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query<T>(sql, params)).rows;
  }
  async maybe<T extends QueryResultRow = any>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (await this.client.query<T>(sql, params)).rows[0] ?? null;
  }
  async one<T extends QueryResultRow = any>(sql: string, params: unknown[] = [], notFound = 'Record not found'): Promise<T> {
    const row = (await this.client.query<T>(sql, params)).rows[0];
    if (!row) throw new NotFoundException(notFound);
    return row;
  }
  async exec(sql: string, params: unknown[] = []): Promise<number> {
    return (await this.client.query(sql, params)).rowCount ?? 0;
  }
}

@Injectable()
export class DbService implements OnModuleDestroy {
  private readonly log = new Logger('Db');
  /** fms_app: the API runtime role (RLS enforced). */
  readonly pool = new Pool({ host: config.pg.host, port: config.pg.port, database: config.pg.database, user: 'fms_app', password: config.pg.appPassword, max: 20, application_name: 'fms-api' });
  /** fms_readonly: Database Explorer (SELECT only, RLS enforced, secrets hidden). */
  readonly roPool = new Pool({ host: config.pg.host, port: config.pg.port, database: config.pg.database, user: 'fms_readonly', password: config.pg.readonlyPassword, max: 5, application_name: 'fms-db-explorer' });

  constructor() {
    for (const p of [this.pool, this.roPool]) p.on('error', (e) => this.log.error(`idle client error: ${e.message}`));
  }

  private async setContext(client: PoolClient, ctx: TxContext) {
    await client.query(
      `SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true), set_config('app.ctx_sig', $3, true),
              set_config('fms.period_override', $4, true)`,
      [String(ctx.orgId), String(ctx.userId), ctxSignature(ctx.orgId, ctx.userId), ctx.periodOverride ? 'on' : 'off'],
    );
  }

  /** Runs fn in one transaction with the signed tenant context (RLS) of ctx. */
  async tx<T>(ctx: TxContext, fn: (q: Q) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.setContext(client, ctx);
      const res = await fn(new Q(client));
      await client.query('COMMIT');
      return res;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  /** No tenant context: only the narrowly scoped SECURITY DEFINER auth/outbox functions are usable. */
  async raw<T>(fn: (q: Q) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try { return await fn(new Q(client)); } finally { client.release(); }
  }

  /** Read-only transaction as fms_readonly within the tenant (Database Explorer). Always rolled back. */
  async readonly<T>(ctx: TxContext, fn: (q: Q) => Promise<T>, timeoutMs = 5000): Promise<T> {
    const client = await this.roPool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(`SELECT set_config('statement_timeout', $1, true)`, [String(timeoutMs)]);
      await this.setContext(client, ctx);
      return await fn(new Q(client));
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  async onModuleDestroy() {
    await Promise.all([this.pool.end(), this.roPool.end()]);
  }
}
