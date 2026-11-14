import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { Q } from './db.service';
import { D, PostingLine, balanceFx } from './money';

/**
 * Shared kernel: thin wrapper over the database posting engine (fms_post_entry / fms_reverse_entry).
 * All sub-ledgers post through here; the database enforces balance, periods and immutability.
 */
@Injectable()
export class LedgerService {
  async org(q: Q): Promise<{ org_id: number; base_currency: string; timezone: string; settings: any; name: string }> {
    return q.one('SELECT org_id, name, base_currency, timezone, settings FROM organization');
  }

  async accountBySubtype(q: Q, subtype: string): Promise<number> {
    const r = await q.maybe<{ account_id: number }>(
      'SELECT account_id FROM account WHERE subtype = $1 AND is_postable AND is_active ORDER BY code LIMIT 1', [subtype]);
    if (!r) throw new UnprocessableEntityException(`No active account with subtype "${subtype}" in the chart of accounts`);
    return r.account_id;
  }

  async assertPostable(q: Q, accountIds: number[]) {
    const ids = [...new Set(accountIds)];
    const rows = await q.many('SELECT account_id, code, name, is_postable, is_active FROM account WHERE account_id = ANY($1)', [ids]);
    if (rows.length !== ids.length) throw new UnprocessableEntityException('Unknown account in posting');
    const bad = rows.find((r) => !r.is_postable || !r.is_active);
    if (bad) throw new UnprocessableEntityException(`Account ${bad.code} ${bad.name} is a header or inactive account`);
  }

  /** Units of base currency per unit of `currency` on `date` (latest rate on or before the date). */
  async fxRate(q: Q, currency: string, date: string): Promise<string> {
    const { base_currency } = await this.org(q);
    if (currency === base_currency) return '1';
    const r = await q.maybe<{ rate: string }>('SELECT rate FROM fx_rate WHERE currency = $1 AND rate_date <= $2 ORDER BY rate_date DESC LIMIT 1', [currency, date]);
    if (!r) throw new UnprocessableEntityException(`No ${currency} exchange rate on or before ${date}. Add one under Ledger → Exchange rates.`);
    return r.rate;
  }

  async post(q: Q, p: { date: string; memo: string; sourceType: string; sourceId?: number | null; lines: PostingLine[]; currency?: string }): Promise<number> {
    const { base_currency } = await this.org(q);
    let lines = p.lines.filter((l) => D(l.debit ?? l.credit).gt(0));
    if (lines.some((l) => D(l.fx_rate ?? 1).toString() !== '1')) {
      lines = balanceFx(lines, await this.accountBySubtype(q, 'fx_gain_loss'), base_currency);
    }
    const r = await q.one<{ id: number }>('SELECT fms_post_entry($1, $2, $3, $4, $5::jsonb, $6) AS id',
      [p.date, p.memo, p.sourceType, p.sourceId ?? null, JSON.stringify(lines), p.currency ?? null]);
    return r.id;
  }

  async reverse(q: Q, entryId: number, date?: string | null, memo?: string | null): Promise<number> {
    const r = await q.one<{ id: number }>('SELECT fms_reverse_entry($1, $2, $3) AS id', [entryId, date ?? null, memo ?? null]);
    return r.id;
  }

  async entryHeader(q: Q, entryId: number) {
    return q.one('SELECT entry_id, entry_no, entry_date, status, total FROM journal_entry WHERE entry_id = $1', [entryId]);
  }
}
