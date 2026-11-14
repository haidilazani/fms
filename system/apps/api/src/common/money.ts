import Decimal from 'decimal.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
/** Currency amounts are rounded to 2 dp (sen); base-currency conversions keep 4 dp like the database. */
export const r2 = (v: Decimal.Value) => D(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const r4 = (v: Decimal.Value) => D(v).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
export const s2 = (v: Decimal.Value) => r2(v).toFixed(2);
export const s4 = (v: Decimal.Value) => r4(v).toFixed(4);

export function fmtMoney(v: Decimal.Value, currency = 'MYR') {
  const n = D(v).toNumber();
  return `${currency === 'MYR' ? 'RM' : currency} ${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface PostingLine {
  account_id: number;
  debit?: string;
  credit?: string;
  description?: string | null;
  currency?: string;
  fx_rate?: string | number;
  contact_id?: number | null;
  tax_code_id?: number | null;
}

/**
 * Adds a base-currency rounding line when foreign-currency lines, each rounded to 4 dp by the
 * database (round(amount * fx, 4)), would otherwise leave a sub-cent imbalance.
 */
export function balanceFx(lines: PostingLine[], roundingAccountId: number, baseCurrency: string): PostingLine[] {
  let net = D(0);
  for (const l of lines) {
    const fx = D(l.fx_rate ?? 1);
    net = l.debit ? net.plus(r4(D(l.debit).times(fx))) : net.minus(r4(D(l.credit).times(fx)));
  }
  if (net.isZero()) return lines;
  return [...lines, {
    account_id: roundingAccountId, [net.gt(0) ? 'credit' : 'debit']: s4(net.abs()), currency: baseCurrency, fx_rate: 1, description: 'FX rounding',
  }];
}
