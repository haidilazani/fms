import { ForbiddenException, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { AuthUser, has, limitFor } from './auth';
import { Q } from './db.service';
import { fmtMoney } from './money';

export interface SodRule { rule_id: number; code: string; name: string; description: string; kind: 'dynamic' | 'static'; config: any; enabled: boolean }

/** Attribute-based checks (amount limits) and segregation-of-duties rules (thesis Table 5.5, FR-07). */
@Injectable()
export class AccessService {
  assertPerm(user: AuthUser, perm: string) {
    if (!has(user, perm)) throw new ForbiddenException({ message: `Requires permission: ${perm}`, code: 'RBAC_DENIED', required: [perm] });
  }

  /** ABAC: amount (base currency) must not exceed the user's limit for the permission. */
  assertLimit(user: AuthUser, perm: string, amount: Decimal.Value, what = 'This amount') {
    const lim = limitFor(user, perm);
    if (lim !== null && new Decimal(amount).gt(lim)) {
      throw new ForbiddenException({
        code: 'ABAC_LIMIT',
        message: `${what} (${fmtMoney(amount, user.baseCurrency)}) exceeds your limit of ${fmtMoney(lim, user.baseCurrency)} for ${perm}. Ask a user with a higher limit.`,
        permission: perm, limit: lim,
      });
    }
  }

  withinLimit(user: AuthUser, perm: string, amount: Decimal.Value): boolean {
    const lim = limitFor(user, perm);
    return has(user, perm) && (lim === null || new Decimal(amount).lte(lim));
  }

  async rules(q: Q): Promise<SodRule[]> {
    return q.many<SodRule>('SELECT * FROM sod_rule ORDER BY code');
  }

  async rule(q: Q, code: string): Promise<SodRule | null> {
    return q.maybe<SodRule>('SELECT * FROM sod_rule WHERE code = $1 AND enabled', [code]);
  }

  /** Dynamic SoD: actor must not be one of the users who already acted on the record. */
  async assertNotSame(q: Q, code: string, actorId: number, others: (number | null | undefined)[], message: string) {
    const r = await this.rule(q, code);
    if (r && others.some((o) => o === actorId)) {
      throw new ForbiddenException({ code: 'SOD_VIOLATION', rule: r.code, message: `${message} (${r.code}: ${r.name})` });
    }
  }

  /** Returns a reason string if the SoD rule would block the actor, otherwise null (used to show disabled actions). */
  async sodBlock(q: Q, code: string, actorId: number, others: (number | null | undefined)[]): Promise<string | null> {
    const r = await this.rule(q, code);
    return r && others.some((o) => o === actorId) ? `${r.code}: ${r.name}` : null;
  }

  /** Static SoD: which enabled conflict rules does a permission set violate? */
  async staticConflicts(q: Q, permissions: Iterable<string>) {
    const set = new Set(permissions);
    const rules = (await this.rules(q)).filter((r) => r.kind === 'static' && r.enabled);
    return rules.filter((r) => (r.config?.conflicts ?? []).every((p: string) => set.has(p)))
      .map((r) => ({ code: r.code, name: r.name, description: r.description, conflicts: r.config.conflicts as string[] }));
  }
}
