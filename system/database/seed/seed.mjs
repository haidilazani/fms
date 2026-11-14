// Demo data: two tenants. "Nusantara Digital Sdn Bhd" gets ~3 years of consistent books
// (AR/AP, payroll, bank lines, claims, budgets, AI labels); "Teratai Café Sdn Bhd" is a small
// second tenant used to demonstrate row-level isolation.
// Every journal entry is created through the database posting engine (fms_post_entry), so the
// seed obeys the same invariants as the API: balanced entries, periods, immutability, audit chain.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { ROOT, superuserConn } from '../../scripts/lib/env.mjs';
import { ctxSignature } from '../../scripts/lib/pg.mjs';
import { hashPassword, encryptField, bankFingerprint } from '../../scripts/lib/crypto.mjs';
import { CHART, MERCHANTS, AMBIGUOUS, PREFIXES, CITIES } from './reference.mjs';

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/api/src/rbac/catalog.json'), 'utf8'));

// ------------------------------------------------------------------------------- utilities
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const DAY = 86400000;
const toD = (s) => new Date(`${s}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(toD(s).getTime() + n * DAY));
const dow = (s) => toD(s).getUTCDay();
const daysBetween = (a, b) => Math.round((toD(b) - toD(a)) / DAY);
const monthEnd = (y, m) => iso(new Date(Date.UTC(y, m, 0)));          // m: 1..12
const ymd = (y, m, d) => iso(new Date(Date.UTC(y, m - 1, d)));
const businessDay = (s, dir = 1) => { let d = s; while ([0, 6].includes(dow(d))) d = addDays(d, dir); return d; };
const money = (cents) => (cents / 100).toFixed(2);
const money4 = (u) => (u / 10000).toFixed(4);
// base-currency value in 1/10000 units, rounded half-up exactly like PostgreSQL round(numeric, 4)
const base4 = (cents, fx) => Math.floor((cents * Math.round(fx * 10000) + 50) / 100);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export async function seedDatabase(cfg, { log = console.log } = {}) {
  const client = new pg.Client(superuserConn(cfg));
  await client.connect();
  const q = (text, params) => client.query(text, params);
  try {
    const { rows } = await q('SELECT count(*)::int AS n FROM organization');
    if (rows[0].n > 0) { log('Database already contains data — seed skipped (use "npm run db:reset" to rebuild).'); return; }
    const today = iso(new Date());
    const t0 = Date.now();
    const s = new Seeder(q, cfg, log, today);
    await s.nusantara();
    await s.teratai();
    const counts = await q(`SELECT (SELECT count(*) FROM journal_entry) je, (SELECT count(*) FROM invoice) inv,
      (SELECT count(*) FROM bank_transaction) bank, (SELECT count(*) FROM audit_log) audit`);
    const c = counts.rows[0];
    log(`Seed complete in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${c.je} journal entries, ${c.inv} bills/invoices, ${c.bank} bank lines, ${c.audit} audit records.`);
  } finally {
    await client.end();
  }
}

class Seeder {
  constructor(q, cfg, log, today) {
    this.q = q; this.cfg = cfg; this.log = log; this.today = today;
    this.rng = mulberry32(20261008);
  }
  r() { return this.rng(); }
  int(a, b) { return a + Math.floor(this.r() * (b - a + 1)); }
  pick(arr) { return arr[Math.floor(this.r() * arr.length)]; }
  chance(p) { return this.r() < p; }
  cents(a, b) { return Math.round((a + this.r() * (b - a)) * 100); }

  // ---------------------------------------------------------------- context + primitives
  async ctx(userId) {
    await this.q(`SELECT set_config('app.org_id',$1,true), set_config('app.user_id',$2,true), set_config('app.ctx_sig',$3,true)`,
      [String(this.org), String(userId), ctxSignature(this.cfg.rlsSecret, this.org, userId)]);
  }
  async one(text, params) { return (await this.q(text, params)).rows[0]; }
  async audit(userId, action, entity, entityId, after, before = null) {
    await this.q(`INSERT INTO audit_log (org_id, user_id, action, entity, entity_id, before, after, ip, user_agent)
                  VALUES ($1,$2,$3,$4,$5,$6,$7,'127.0.0.1','seed-script')`,
      [this.org, userId, action, entity, String(entityId), before && JSON.stringify(before), after && JSON.stringify(after)]);
  }
  async post(userId, date, memo, sourceType, sourceId, lines, currency = null) {
    await this.ctx(userId);
    const r = await this.one('SELECT fms_post_entry($1,$2,$3,$4,$5::jsonb,$6) AS id',
      [date, memo, sourceType, sourceId, JSON.stringify(lines), currency]);
    return r.id;
  }
  async number(key, prefix) { return (await this.one('SELECT next_doc_number($1,$2,$3) AS n', [this.org, key, prefix])).n; }
  ts(date, hh, mm = this.int(0, 59)) { return `${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+08:00`; }
  workTs(date) { return this.ts(date, this.int(9, 17)); }

  // ---------------------------------------------------------------- tenant bootstrap
  async createOrg(o) {
    const row = await this.one(`INSERT INTO organization (name, legal_name, base_currency, tax_id, brn, sst_no, msic_code, address, email, phone, fiscal_year_start, settings)
      VALUES ($1,$2,'MYR',$3,$4,$5,$6,$7,$8,$9,1,$10) RETURNING org_id`,
      [o.name, o.legal, o.tin, o.brn, o.sst, o.msic, JSON.stringify(o.address), o.email, o.phone, JSON.stringify({
        ai: { categoriserAutoApplyThreshold: 0.9, autoApplyEnabled: false, anomalyAlertThreshold: 0.8, reconMinScore: 0.62, reconAutoConfirm: false },
        expensePolicy: { receiptRequiredAbove: 50, maxPerClaim: 2000, flagWeekend: true },
        locale: { language: 'en', dateFormat: 'dd MMM yyyy' },
      })]);
    this.org = row.org_id;
    // roles from the shared catalogue
    this.roles = {};
    for (const r of catalog.roles) {
      const x = await this.one(`INSERT INTO role (org_id, name, display_name, description, permissions, limits, is_system)
        VALUES ($1,$2,$3,$4,$5,$6,true) RETURNING role_id`, [this.org, r.name, r.display_name, r.description, JSON.stringify(r.permissions), JSON.stringify(r.limits)]);
      this.roles[r.name] = x.role_id;
    }
    for (const sr of catalog.sod_rules) {
      await this.q('INSERT INTO sod_rule (org_id, code, name, description, kind, config) VALUES ($1,$2,$3,$4,$5,$6)',
        [this.org, sr.code, sr.name, sr.description, sr.kind, JSON.stringify(sr.config)]);
    }
    // users
    this.u = {};
    const demoHash = hashPassword(this.cfg.demoPassword);
    for (const [key, name, email, role] of o.users) {
      const x = await this.one(`INSERT INTO app_user (org_id, email, full_name, password_hash, is_service, status)
        VALUES ($1,$2,$3,$4,$5,'active') RETURNING user_id`,
        [this.org, email, name, role ? demoHash : hashPassword(crypto.randomBytes(24).toString('hex')), !role]);
      this.u[key] = x.user_id;
      if (role) await this.q('INSERT INTO user_role (user_id, role_id, org_id) VALUES ($1,$2,$3)', [x.user_id, this.roles[role], this.org]);
    }
    await this.audit(this.u.system, 'org.create', 'organization', this.org, { name: o.name });
    // chart of accounts
    this.acc = {};
    for (const a of CHART) {
      const x = await this.one(`INSERT INTO account (org_id, parent_id, code, name, type, subtype, cash_flow_category, is_postable)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING account_id`,
        [this.org, a.parent ? this.acc[a.parent] : null, a.code, a.name, a.type, a.subtype ?? null, a.cf ?? 'operating', !a.header]);
      this.acc[a.code] = x.account_id;
    }
    // tax codes (Malaysia: service tax 6% until Feb 2024, 8% from 1 Mar 2024; sales tax 10%)
    this.tax = {};
    for (const [code, name, rate, applies, type, accCode] of [
      ['SV6', 'Service tax 6% (until 29 Feb 2024)', 6, 'sales', '02', '2300'],
      ['SV8', 'Service tax 8%', 8, 'sales', '02', '2300'],
      ['ST10', 'Sales tax 10%', 10, 'sales', '01', '2300'],
      ['SVP8', 'Service tax on purchases 8% (not recoverable)', 8, 'purchases', '02', '6990'],
      ['EX', 'Exempt', 0, 'both', 'E', null],
      ['NT', 'Not taxable / not applicable', 0, 'both', '06', null],
    ]) {
      const x = await this.one(`INSERT INTO tax_code (org_id, code, name, rate, applies_to, einvoice_tax_type, account_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING tax_code_id`, [this.org, code, name, rate, applies, type, accCode ? this.acc[accCode] : null]);
      this.tax[code] = { id: x.tax_code_id, rate, account: accCode ? this.acc[accCode] : null };
    }
    for (const [k, p, pad] of [['JE', 'JE-', 6], ['BILL', 'BILL-', 6], ['INV', 'INV-', 6], ['CN', 'CN-', 6]]) {
      await this.q('INSERT INTO number_sequence (org_id, key, prefix, padding) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [this.org, k, p, pad]);
    }
  }

  async createPeriods(fromY, fromM, toY, toM) {
    this.periods = [];
    for (let y = fromY, m = fromM; y < toY || (y === toY && m <= toM); m === 12 ? (y++, m = 1) : m++) {
      const name = `${y}-${String(m).padStart(2, '0')}`;
      await this.q('INSERT INTO accounting_period (org_id, name, start_date, end_date) VALUES ($1,$2,$3,$4)', [this.org, name, ymd(y, m, 1), monthEnd(y, m)]);
      this.periods.push({ name, y, m });
    }
  }

  async closePeriods() {
    const [cy, cm] = this.today.split('-').map(Number);
    const idx = (y, m) => y * 12 + m;
    for (const p of this.periods) {
      const age = idx(cy, cm) - idx(p.y, p.m);
      const status = age >= 4 ? 'hard_closed' : age >= 2 ? 'soft_closed' : null;
      if (!status) continue;
      await this.q(`UPDATE accounting_period SET status = 'soft_closed', closed_by = $3, closed_at = now() WHERE org_id = $1 AND name = $2`, [this.org, p.name, this.u.accountant]);
      if (status === 'hard_closed') await this.q(`UPDATE accounting_period SET status = 'hard_closed' WHERE org_id = $1 AND name = $2`, [this.org, p.name]);
    }
    await this.audit(this.u.accountant, 'gl.period.close', 'accounting_period', 'bulk', { note: 'historical periods closed by seed' });
  }

  async createContact(c) {
    const x = await this.one(`INSERT INTO contact (org_id, type, name, tax_id, brn, sst_no, email, phone, address, currency, payment_terms_days, default_account_id, default_tax_code_id, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING contact_id`,
      [this.org, c.type, c.name, c.tin ?? null, c.brn ?? null, c.sst ?? null, c.email ?? null, c.phone ?? null,
        JSON.stringify(c.address ?? { city: 'Kuala Lumpur', state: 'Wilayah Persekutuan', country: 'MY' }), c.currency ?? 'MYR', c.terms ?? 30,
        c.account ? this.acc[c.account] : null, c.taxCode ? this.tax[c.taxCode].id : null, this.u.clerk ?? this.u.owner]);
    return { ...c, id: x.contact_id };
  }

  async createBankAccount(key, glCode, bank, accName, accNo) {
    const x = await this.one(`INSERT INTO bank_account (org_id, gl_account_id, bank_name, account_name, account_no_enc, account_no_last4)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING bank_account_id`, [this.org, this.acc[glCode], bank, accName, encryptField(accNo, this.cfg.dataKey), accNo.slice(-4)]);
    const b = await this.one(`INSERT INTO bank_import_batch (org_id, bank_account_id, filename, format, imported_by) VALUES ($1,$2,$3,'seed',$4) RETURNING batch_id`,
      [this.org, x.bank_account_id, 'historical-statements (seed)', this.u.accountant ?? this.u.owner]);
    this.bank[key] = { id: x.bank_account_id, gl: this.acc[glCode], batch: b.batch_id };
  }

  fxRate(currency, date) {
    if (currency === 'MYR') return 1;
    const list = this.fx[currency];
    let best = list[0];
    for (const e of list) { if (e.date <= date) best = e; else break; }
    return best.rate;
  }

  async createFxRates(start) {
    // weekly reference rates (synthetic, shaped like MYR 2023-2026: weaker in early 2024, stronger from Q3 2024)
    const anchors = { USD: [[0, 4.72], [20, 4.78], [44, 4.38], [70, 4.47], [100, 4.22], [130, 4.18], [170, 4.21]],
                      SGD: [[0, 3.45], [20, 3.53], [44, 3.36], [70, 3.31], [100, 3.27], [130, 3.25], [170, 3.27]] };
    this.fx = {};
    for (const [cur, pts] of Object.entries(anchors)) {
      this.fx[cur] = [];
      const weeks = Math.ceil(daysBetween(start, this.today) / 7) + 1;
      for (let w = 0; w <= weeks; w++) {
        let i = 0; while (i < pts.length - 2 && pts[i + 1][0] < w) i++;
        const [w0, r0] = pts[i], [w1, r1] = pts[i + 1];
        const rate = +(r0 + (r1 - r0) * Math.min(1, Math.max(0, (w - w0) / (w1 - w0))) + (this.r() - 0.5) * 0.03).toFixed(4);
        const date = addDays(start, w * 7);
        this.fx[cur].push({ date, rate });
        await this.q('INSERT INTO fx_rate (org_id, currency, rate_date, rate, source) VALUES ($1,$2,$3,$4,$5)', [this.org, cur, date, rate, 'BNM reference (synthetic)']);
      }
    }
  }

  // ---------------------------------------------------------------- documents
  async createDoc({ dir, contact, issue, due, lines, ref = null, createdBy, createdAt, currency = 'MYR', notes = null, kind = 'invoice' }) {
    const number = await this.number(kind === 'credit_note' ? 'CN' : dir === 'AP' ? 'BILL' : 'INV', kind === 'credit_note' ? 'CN-' : dir === 'AP' ? 'BILL-' : 'INV-');
    const fx = this.fxRate(currency, issue);
    let sub = 0, tax = 0;
    const L = lines.map((l, i) => {
      const qty = l.qty ?? 1;
      const amount = Math.round(qty * l.unit);
      const tc = l.tax ? this.tax[l.tax] : null;
      const t = tc ? Math.round(amount * tc.rate / 100) : 0;
      sub += amount; tax += t;
      return { ...l, qty, amount, taxAmount: t, lineNo: i + 1, taxCode: tc };
    });
    const total = sub + tax;
    const x = await this.one(`INSERT INTO invoice (org_id, direction, kind, contact_id, number, reference, issue_date, due_date, currency, fx_rate,
        subtotal, tax_total, total, notes, created_by, created_at, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16) RETURNING invoice_id`,
      [this.org, dir, kind, contact.id, number, ref, issue, due, currency, fx, money(sub), money(tax), money(total), notes, createdBy, createdAt]);
    for (const l of L) {
      await this.q(`INSERT INTO invoice_line (org_id, invoice_id, line_no, account_id, tax_code_id, description, qty, unit_price, amount, tax_amount)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [this.org, x.invoice_id, l.lineNo, l.account === null ? null : this.acc[l.account], l.taxCode?.id ?? null, l.desc, l.qty, money(l.unit), money(l.amount), money(l.taxAmount)]);
    }
    const doc = { id: x.invoice_id, number, dir, kind, contact, issue, due, currency, fx, sub, tax, total, lines: L, createdBy };
    await this.audit(createdBy, `${dir === 'AP' ? 'ap.bill' : 'ar.invoice'}.create`, 'invoice', doc.id, { number, total: money(total), currency });
    return doc;
  }
  async submit(doc, userId, at) {
    await this.q(`UPDATE invoice SET status='pending_approval', submitted_by=$2, submitted_at=$3 WHERE invoice_id=$1`, [doc.id, userId, at]);
    await this.audit(userId, `${doc.dir === 'AP' ? 'ap.bill' : 'ar.invoice'}.submit`, 'invoice', doc.id, { status: 'pending_approval' });
  }
  async approve(doc, userId, at) {
    await this.q(`UPDATE invoice SET status='approved', approved_by=$2, approved_at=$3 WHERE invoice_id=$1`, [doc.id, userId, at]);
    await this.audit(userId, `${doc.dir === 'AP' ? 'ap.bill' : 'ar.invoice'}.approve`, 'invoice', doc.id, { status: 'approved' });
  }
  async reject(doc, userId, at, reason) {
    await this.q(`UPDATE invoice SET status='rejected', rejected_by=$2, rejected_at=$3, reject_reason=$4 WHERE invoice_id=$1`, [doc.id, userId, at, reason]);
    await this.audit(userId, `${doc.dir === 'AP' ? 'ap.bill' : 'ar.invoice'}.reject`, 'invoice', doc.id, { status: 'rejected', reason });
  }
  async postDoc(doc, userId, at) {
    const ap = doc.dir === 'AP';
    const sign = (doc.kind === 'credit_note') !== ap;     // true => detail lines are debits
    const side = (debit, cents) => (debit ? { debit: money(cents) } : { credit: money(cents) });
    const lines = [];
    for (const l of doc.lines) {
      lines.push({ account_id: this.acc[l.account], ...side(sign, l.amount), description: l.desc, currency: doc.currency, fx_rate: doc.fx, tax_code_id: l.taxCode?.id ?? null });
      if (l.taxAmount > 0) lines.push({ account_id: l.taxCode.account, ...side(sign, l.taxAmount), description: `${l.taxCode === this.tax.SVP8 ? 'Service tax' : 'Tax'} on ${l.desc}`.slice(0, 120), currency: doc.currency, fx_rate: doc.fx, tax_code_id: l.taxCode.id });
    }
    lines.push({ account_id: this.acc[ap ? '2100' : '1200'], ...side(!sign, doc.total), description: `${doc.number} ${doc.contact.name}`, currency: doc.currency, fx_rate: doc.fx, contact_id: doc.contact.id });
    if (doc.fx !== 1) {            // per-line FX rounding can leave a sub-cent difference in base currency
      let net = 0;
      for (const l of lines) net += (l.debit ? 1 : -1) * base4(Math.round(Number(l.debit ?? l.credit) * 100), doc.fx);
      if (net !== 0) lines.push({ account_id: this.acc['6980'], [net > 0 ? 'credit' : 'debit']: money4(Math.abs(net)), currency: 'MYR', fx_rate: 1, description: 'FX rounding' });
    }
    const entry = await this.post(userId, doc.issue, `${ap ? 'Bill' : 'Invoice'} ${doc.number} – ${doc.contact.name}`, ap ? 'ap_bill' : 'ar_invoice', doc.id, lines, doc.currency);
    await this.q(`UPDATE invoice SET status='posted', entry_id=$2, posted_by=$3, posted_at=$4 WHERE invoice_id=$1`, [doc.id, entry, userId, at]);
    await this.audit(userId, `${ap ? 'ap.bill' : 'ar.invoice'}.post`, 'invoice', doc.id, { status: 'posted', entry_id: entry });
    doc.entry = entry;
    return entry;
  }

  // Records a payment in the ledger; creates the bank statement line (reconciled or not).
  async pay(doc, userId, payDate, { bankKey = 'main', reconcile = true, lag = this.int(0, 2), fee = 0 } = {}) {
    const ap = doc.dir === 'AP';
    const bank = this.bank[bankKey];
    const fxPay = this.fxRate(doc.currency, payDate);
    const bankCents = Math.round(doc.total * fxPay);
    const baseCtrl = base4(doc.total, doc.fx);
    const lines = [
      { account_id: this.acc[ap ? '2100' : '1200'], [ap ? 'debit' : 'credit']: money(doc.total), currency: doc.currency, fx_rate: doc.fx, contact_id: doc.contact.id, description: `Settle ${doc.number}` },
      { account_id: bank.gl, [ap ? 'credit' : 'debit']: money(bankCents), currency: 'MYR', fx_rate: 1, description: `${ap ? 'Payment to' : 'Receipt from'} ${doc.contact.name}` },
    ];
    const diff = ap ? baseCtrl - bankCents * 100 : bankCents * 100 - baseCtrl;   // 1/10000 units; positive = gain
    if (diff !== 0) lines.push({ account_id: this.acc['6980'], [diff > 0 ? 'credit' : 'debit']: money4(Math.abs(diff)), currency: 'MYR', fx_rate: 1, description: 'Realised FX difference' });
    const entry = await this.post(userId, payDate, `${ap ? 'Payment' : 'Receipt'} ${doc.number} – ${doc.contact.name}`, 'payment', doc.id, lines);
    const pay = await this.one(`INSERT INTO payment (org_id, invoice_id, bank_account_id, direction, amount, paid_date, method, reference, entry_id, created_by, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING payment_id`,
      [this.org, doc.id, bank.id, ap ? 'out' : 'in', money(doc.total), payDate, ap ? this.pick(['duitnow', 'bank_transfer', 'fpx', 'giro']) : 'bank_transfer',
        doc.number, entry, userId, this.workTs(payDate)]);
    await this.audit(userId, ap ? 'ap.payment.create' : 'ar.payment.record', 'payment', pay.payment_id, { invoice: doc.number, amount: money(doc.total), entry_id: entry });
    let bankDate = addDays(payDate, lag);
    if (bankDate > this.today) bankDate = this.today;
    const amount = (ap ? -1 : 1) * (bankCents - fee);
    const desc = ap ? this.outDesc(doc.contact) : this.inDesc(doc.contact, doc.number);
    const txn = await this.bankLine(bankKey, bankDate, amount, desc, `REF${this.int(100000, 999999)}`);
    if (reconcile && bankDate <= this.today) {
      await this.match(txn, entry, this.chance(0.7) ? 'ml' : 'rule', bankDate);
      await this.q('UPDATE payment SET bank_txn_id = $2 WHERE payment_id = $1', [pay.payment_id, txn]);
    }
    return { entry, txn };
  }

  outDesc(contact) {
    const n = contact.bankName ?? contact.name.toUpperCase();
    const style = this.pick(['DUITNOW TRF ', 'IBG DEBIT ', 'FPX PYMT ', 'GIRO TRF ', 'INSTANT TRF ']);
    let name = n.replace(/[^A-Z0-9 &]/g, '');
    if (this.chance(0.4)) name = name.replace(/ /g, '');
    return (style + name.slice(0, this.int(10, 22))).trim();
  }
  inDesc(contact, number) {
    const style = this.pick(['IBG CREDIT ', 'DUITNOW CR ', 'INSTANT TRF CR ', 'RENTAS CR ']);
    let name = contact.name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(' SDN BHD', '').replace(' BHD', '');
    if (this.chance(0.3)) name = name.replace(/ /g, '');
    return `${style}${name.slice(0, this.int(10, 20))}${this.chance(0.6) ? ' ' + number.replace('-', '') : ''}`;
  }
  async bankLine(bankKey, date, amountCents, desc, ref) {
    const bank = this.bank[bankKey];
    const x = await this.one(`INSERT INTO bank_transaction (org_id, bank_account_id, batch_id, txn_date, amount, description, reference, fingerprint, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING bank_txn_id`,
      [this.org, bank.id, bank.batch, date, money(amountCents), desc, ref, bankFingerprint(bank.id, date, amountCents / 100, desc, ref), this.ts(date, 23, 30)]);
    return x.bank_txn_id;
  }
  async match(txn, entry, method, date, score = null) {
    const sc = score ?? (method === 'manual' ? 1 : +(0.82 + this.r() * 0.17).toFixed(4));
    await this.q(`INSERT INTO reconciliation_match (org_id, bank_txn_id, entry_id, score, method, components, status, proposed_at, confirmed_by, confirmed_at)
      VALUES ($1,$2,$3,$4,$5,$6,'confirmed',$7,$8,$7)`,
      [this.org, txn, entry, sc, method, JSON.stringify(method === 'manual' ? { note: 'booked from bank line' } : { amount: 1, date: +(0.5 + this.r() * 0.5).toFixed(2), description: +(0.55 + this.r() * 0.45).toFixed(2) }),
        this.ts(addDays(date, 1), this.int(9, 17)), this.u.accountant]);
    await this.q(`UPDATE bank_transaction SET status='reconciled' WHERE bank_txn_id=$1`, [txn]);
  }
  // Bank-only line (fees, card spend, interest): optionally booked + reconciled.
  async bankOnly(bankKey, date, amountCents, desc, accountCode, book) {
    const txn = await this.bankLine(bankKey, date, amountCents, desc, null);
    if (!book) return txn;
    const bank = this.bank[bankKey];
    const out = amountCents < 0;
    const amt = money(Math.abs(amountCents));
    const entry = await this.post(this.u.accountant, date, desc, 'bank', txn, [
      { account_id: this.acc[accountCode], [out ? 'debit' : 'credit']: amt, description: desc },
      { account_id: bank.gl, [out ? 'credit' : 'debit']: amt, description: desc },
    ]);
    await this.match(txn, entry, 'manual', date);
    return txn;
  }

  async expenseClaim(userId, date, merchant, desc, accountCode, cents, { status = 'reimbursed', approver }) {
    const x = await this.one(`INSERT INTO expense (org_id, user_id, account_id, merchant, description, expense_date, amount, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING expense_id`, [this.org, userId, this.acc[accountCode], merchant, desc, date, money(cents), this.workTs(date)]);
    const id = x.expense_id;
    await this.audit(userId, 'expense.create', 'expense', id, { merchant, amount: money(cents) });
    if (status === 'draft') return { id };
    const flags = [];
    if ([0, 6].includes(dow(date))) flags.push({ code: 'WEEKEND', text: 'Expense dated on a weekend' });
    if (cents > 5000) flags.push({ code: 'RECEIPT_REQUIRED', text: 'Receipt required above RM 50.00' });
    await this.q(`UPDATE expense SET status='submitted', submitted_at=$2, policy_flags=$3 WHERE expense_id=$1`, [id, this.workTs(addDays(date, 1)), JSON.stringify(flags)]);
    if (status === 'submitted') return { id };
    let appDate = businessDay(addDays(date, this.int(1, 4)));
    if (appDate > this.today) appDate = this.today;
    const entry = await this.post(approver, appDate, `Expense claim – ${merchant}`, 'expense', id, [
      { account_id: this.acc[accountCode], debit: money(cents), description: `${merchant}: ${desc}` },
      { account_id: this.acc['2210'], credit: money(cents), description: 'Employee claims payable' },
    ]);
    await this.q(`UPDATE expense SET status='approved', approved_by=$2, approved_at=$3, entry_id=$4 WHERE expense_id=$1`, [id, approver, this.workTs(appDate), entry]);
    await this.audit(approver, 'expense.approve', 'expense', id, { entry_id: entry });
    return { id, cents, entry, approved: appDate };
  }

  async reimburse(userId, name, claims, date, reconcile) {
    const total = claims.reduce((a, c) => a + c.cents, 0);
    const entry = await this.post(this.u.accountant, date, `Reimbursement – ${name}`, 'reimbursement', claims[0].id, [
      { account_id: this.acc['2210'], debit: money(total), description: `Claims reimbursed to ${name}` },
      { account_id: this.bank.main.gl, credit: money(total), description: `Reimbursement ${name}` },
    ]);
    for (const c of claims) {
      await this.q(`INSERT INTO payment (org_id, expense_id, bank_account_id, direction, amount, paid_date, method, entry_id, created_by)
        VALUES ($1,$2,$3,'out',$4,$5,'bank_transfer',$6,$7)`, [this.org, c.id, this.bank.main.id, money(c.cents), date, entry, this.u.accountant]);
      await this.q(`UPDATE expense SET status='reimbursed', reimbursement_entry_id=$2 WHERE expense_id=$1`, [c.id, entry]);
    }
    await this.audit(this.u.accountant, 'expense.reimburse', 'expense', claims.map((c) => c.id).join(','), { total: money(total), entry_id: entry });
    const txn = await this.bankLine('main', date, -total, `IBG STAFF CLAIM ${name.toUpperCase()}`, `CLM${this.int(1000, 9999)}`);
    if (reconcile) await this.match(txn, entry, 'rule', date);
  }

  async anomalyLabel(doc, score, reasons, outcome, reviewer, at) {
    await this.q(`INSERT INTO ai_prediction (org_id, kind, target_type, target_id, label, score, explanation, outcome, final_label, reviewed_by, reviewed_at, created_at)
      VALUES ($1,'anomaly','invoice',$2,'anomaly',$3,$4,$5,$6,$7,$8,$9)`,
      [this.org, doc.id, score.toFixed(4), JSON.stringify({ reasons, source: 'historical alert (seed)' }), outcome,
        outcome === 'accepted' ? 'anomaly' : 'normal', reviewer, at, at]);
  }

  // =============================================================================================
  // Tenant 1 — Nusantara Digital Sdn Bhd (digital agency, Kuala Lumpur)
  // =============================================================================================
  async nusantara() {
    this.log('Seeding tenant 1: Nusantara Digital Sdn Bhd ...');
    await this.q('BEGIN');
    await this.createOrg({
      name: 'Nusantara Digital Sdn Bhd', legal: 'Nusantara Digital Sdn Bhd', tin: 'C2584563201', brn: '201901023456 (1334567-K)',
      sst: 'W10-1808-32000123', msic: '62010', email: 'finance@nusantara.my', phone: '+603-2201 8800',
      address: { line1: 'Level 12, Menara Hartanah', line2: 'Jalan Sultan Ismail', city: 'Kuala Lumpur', postcode: '50250', state: 'Wilayah Persekutuan', country: 'MY' },
      users: [
        ['owner', 'Aisyah Rahman', 'owner@nusantara.my', 'owner'],
        ['accountant', 'Daniel Tan', 'accountant@nusantara.my', 'accountant'],
        ['clerk', 'Priya Nair', 'clerk@nusantara.my', 'clerk'],
        ['employee', 'Hafiz Ismail', 'employee@nusantara.my', 'employee'],
        ['auditor', 'Mei Ling Wong', 'auditor@nusantara.my', 'auditor'],
        ['admin', 'Arjun Kumar', 'admin@nusantara.my', 'admin'],
        ['steward', 'Farah Aziz', 'mlsteward@nusantara.my', 'ml_steward'],
        ['system', 'FMS System', 'system@nusantara.my', null],
      ],
    });
    const START = '2023-10-01';
    const [ty, tm] = this.today.split('-').map(Number);
    await this.createPeriods(2023, 10, ty + (tm >= 10 ? 1 : 0), tm >= 10 ? tm - 9 : tm + 3);
    await this.createFxRates(START);
    this.bank = {};
    await this.createBankAccount('main', '1110', 'Maybank', 'Nusantara Digital – Current', '514011223344');
    await this.createBankAccount('savings', '1120', 'CIMB Bank', 'Nusantara Digital – Savings', '8600778899');

    // customers
    const cust = {};
    const custDefs = [
      ['retail', 'Petaling Retail Group Sdn Bhd', 'C1098765430', 15000, 30, 0.15],
      ['kenanga', 'Kenanga Mutual Advisory Bhd', 'C2233445566', 12500, 30, 0.10],
      ['borneo', 'Borneo Eco Resorts Sdn Bhd', 'C3344556677', 8000, 45, 0.45],
      ['medical', 'Selangor Medical Centre Sdn Bhd', 'C4455667788', 10000, 30, 0.30],
      ['harmoni', 'Harmoni Properties Bhd', 'C5566778899', 0, 30, 0.35],
      ['cendana', 'Cendana Foods Sdn Bhd', 'C6677889900', 0, 30, 0.55],
      ['lestari', 'Lestari Logistics Sdn Bhd', 'C7788990011', 0, 45, 0.40],
      ['arus', 'Arus Fintech Sdn Bhd', 'C8899001122', 0, 30, 0.20],
      ['seri', 'Seri Pinang Hotels Sdn Bhd', 'C9900112233', 0, 60, 0.50],
      ['tigabatu', 'Tiga Batu Engineering Sdn Bhd', 'C1011121314', 0, 30, 0.60],
      ['kampus', 'Kampus Digital Academy Sdn Bhd', 'C1213141516', 0, 30, 0.25],
      ['wira', 'Wira Motors Sdn Bhd', 'C1415161718', 0, 30, 0.45],
    ];
    for (const [k, name, tin, retainer, terms, late] of custDefs) {
      cust[k] = await this.createContact({ type: 'customer', name, tin, brn: `20${this.int(10, 22)}01${this.int(100000, 999999)}`, email: `accounts@${k}.com.my`, terms, account: '4100', taxCode: 'SV8' });
      Object.assign(cust[k], { retainer: retainer * 100, late });
    }
    // suppliers
    const ven = {};
    const venDefs = [
      ['rent', 'Menara Hartanah Sdn Bhd', '6200', 'NT', 7, 'MENARA HARTANAH'],
      ['tnb', 'Tenaga Nasional Berhad', '6300', 'NT', 21, 'TENAGA NASIONAL'],
      ['air', 'Pengurusan Air Selangor Sdn Bhd', '6300', 'NT', 21, 'AIR SELANGOR'],
      ['tm', 'Telekom Malaysia Berhad (Unifi)', '6300', 'SVP8', 21, 'TM UNIFI'],
      ['maxis', 'Maxis Broadband Sdn Bhd', '6300', 'SVP8', 21, 'MAXIS'],
      ['aws', 'Amazon Web Services, Inc.', '5200', 'NT', 30, 'AMAZON WEB SERVICES', 'USD'],
      ['atlassian', 'Atlassian Pty Ltd', '6400', 'NT', 30, 'ATLASSIAN', 'USD'],
      ['google', 'Google Asia Pacific Pte Ltd', '6400', 'NT', 30, 'GOOGLE ASIA PACIFIC'],
      ['meta', 'Meta Platforms Ireland Ltd', '6500', 'NT', 14, 'FACEBK ADS META'],
      ['kod', 'Kod Kreatif Enterprise', '5100', 'SVP8', 30, 'KOD KREATIF ENT'],
      ['pixel', 'Pixel Lab Studio Sdn Bhd', '5100', 'SVP8', 30, 'PIXEL LAB STUDIO'],
      ['airasia', 'AirAsia Berhad', '6600', 'NT', 7, 'AIRASIA BERHAD'],
      ['agoda', 'Agoda Company Pte Ltd', '6600', 'NT', 7, 'AGODA'],
      ['allianz', 'Allianz General Insurance Malaysia Berhad', '6800', 'NT', 30, 'ALLIANZ GENERAL'],
      ['audit', 'Tan & Partners PLT', '6850', 'SVP8', 30, 'TAN AND PARTNERS'],
      ['secpro', 'SecPro Corporate Services Sdn Bhd', '6850', 'SVP8', 30, 'SECPRO CORPORATE'],
      ['mrdiy', 'MR DIY Trading Sdn Bhd', '6750', 'NT', 14, 'MR DIY TRADING'],
      ['print', 'Print Zone Enterprise', '6500', 'NT', 30, 'PRINT ZONE ENT'],
    ];
    for (const [k, name, account, taxCode, terms, bankName, currency] of venDefs) {
      ven[k] = await this.createContact({ type: 'vendor', name, account, taxCode, terms, currency: currency ?? 'MYR', tin: `C${this.int(1000000000, 9999999999)}`, email: `billing@${k}.example.com` });
      ven[k].bankName = bankName;
    }
    this.cust = cust; this.ven = ven;

    // opening balances (1 Oct 2023)
    await this.post(this.u.accountant, START, 'Opening balances at system go-live', 'opening', null, [
      { account_id: this.acc['1110'], debit: '286500.00', description: 'Maybank current account' },
      { account_id: this.acc['1120'], debit: '60000.00', description: 'CIMB savings account' },
      { account_id: this.acc['1530'], debit: '48000.00', description: 'Computer equipment at cost' },
      { account_id: this.acc['1510'], debit: '22000.00', description: 'Office equipment at cost' },
      { account_id: this.acc['1540'], credit: '18500.00', description: 'Accumulated depreciation' },
      { account_id: this.acc['3100'], credit: '250000.00', description: 'Share capital' },
      { account_id: this.acc['3200'], credit: '148000.00', description: 'Retained earnings b/f' },
    ]);
    await this.audit(this.u.accountant, 'gl.journal.post', 'journal_entry', 'opening', { memo: 'Opening balances' });
    await this.q('COMMIT');

    // ----------------------------------------------------------------- monthly history
    const recentCut = addDays(this.today, -35);   // bank lines after this date are left for the user to reconcile
    const stat = [];                               // statutory payables from payroll
    let lastTnb = null; const kodHistory = [];
    let monthIdx = 0;
    for (let y = 2023, m = 10; ymd(y, m, 1) <= this.today; m === 12 ? (y++, m = 1) : m++, monthIdx++) {
      await this.q('BEGIN');
      const first = ymd(y, m, 1), last = monthEnd(y, m);
      const g = 1 + 0.014 * monthIdx;
      const season = ({ 11: 1.15, 12: 1.2, 1: 0.92, 4: 0.9 })[m] ?? 1;
      const svc = first >= '2024-03-01' ? 'SV8' : 'SV6';
      const inRange = (d) => d <= this.today;
      const isRecent = (d) => d > recentCut;
      const pendingCut = addDays(this.today, -6);

      // ---- AR: retainers + projects
      const arPlans = [];
      for (const c of Object.values(cust).filter((c) => c.retainer)) {
        const inc = 1 + 0.05 * Math.floor(monthIdx / 12);
        arPlans.push({ c, issue: businessDay(first), lines: [{ desc: `Monthly digital retainer – ${MONTHS[m - 1]} ${y}`, account: '4200', unit: Math.round(c.retainer * inc), tax: svc }] });
      }
      const projectCusts = Object.values(cust).filter((c) => !c.retainer);
      for (let i = 0, n = this.int(3, 6); i < n; i++) {
        const c = this.pick(projectCusts);
        const total = this.cents(8000, 52000) * g * season;
        const parts = this.pick([['Website redesign & UX'], ['Mobile app development', 'QA & release'], ['Data dashboard implementation', 'Consulting workshop'], ['Digital campaign build', 'Creative production', 'Analytics setup']]);
        const issue = businessDay(ymd(y, m, this.int(3, 26)));
        arPlans.push({ c, issue, lines: parts.map((p, j) => ({ desc: `${p} – phase ${this.int(1, 3)}`, account: '4100', unit: Math.round(total * (j === 0 ? 0.6 : 0.4 / (parts.length - 1 || 1))), tax: svc })) });
      }
      for (const p of arPlans.sort((a, b) => a.issue.localeCompare(b.issue))) {
        if (!inRange(p.issue)) continue;
        const createdAt = this.workTs(p.issue);
        const doc = await this.createDoc({ dir: 'AR', contact: p.c, issue: p.issue, due: addDays(p.issue, p.c.payment_terms_days ?? p.c.terms ?? 30), lines: p.lines, createdBy: this.u.clerk, createdAt });
        await this.submit(doc, this.u.clerk, createdAt);
        if (p.issue > pendingCut) { if (this.chance(0.5)) await this.approve(doc, this.u.accountant, this.workTs(p.issue)); continue; }
        const appD = businessDay(addDays(p.issue, 1));
        await this.approve(doc, this.u.accountant, this.workTs(appD));
        await this.postDoc(doc, this.u.accountant, this.workTs(appD));
        if (p.issue >= '2025-08-01' && p.issue < addDays(this.today, -21)) {
          await this.q(`UPDATE invoice SET einvoice_uuid=$2, einvoice_long_id=$3, einvoice_status='Valid', einvoice_validated_at=$4 WHERE invoice_id=$1`,
            [doc.id, crypto.randomBytes(13).toString('hex').toUpperCase().slice(0, 26), crypto.randomBytes(20).toString('hex').toUpperCase(), this.workTs(appD)]);
        }
        const late = this.chance(p.c.late);
        const payDate = addDays(p.issue, late ? this.int(40, 95) : this.int(14, 33));
        if (inRange(payDate)) await this.pay(doc, this.u.accountant, payDate, { reconcile: !isRecent(payDate), fee: isRecent(payDate) && this.chance(0.25) ? this.int(50, 1000) : 0 });
      }

      // ---- AP bills
      const bills = [];
      const bill = (v, day, lines, extra = {}) => bills.push({ v, issue: businessDay(ymd(y, m, Math.min(day, Number(last.slice(8))))), lines, ...extra });
      bill(ven.rent, 1, [{ desc: `Office rent – Level 12, Menara Hartanah (${MONTHS[m - 1]} ${y})`, account: '6200', unit: (monthIdx < 12 ? 18000 : monthIdx < 24 ? 18900 : 19800) * 100, tax: 'NT' }]);
      bill(ven.tnb, 8, [{ desc: `Electricity – account 220041178903 (${MONTHS[(m + 10) % 12]})`, account: '6300', unit: this.cents(1700, 3300), tax: 'NT' }]);
      bill(ven.air, 9, [{ desc: 'Water charges – meter 88213', account: '6300', unit: this.cents(140, 320), tax: 'NT' }]);
      bill(ven.tm, 10, [{ desc: 'Unifi Business 1Gbps fibre', account: '6300', unit: 39900, tax: 'SVP8' }]);
      bill(ven.maxis, 12, [{ desc: 'Mobile postpaid – 14 lines', account: '6300', unit: this.cents(600, 760), tax: 'SVP8' }]);
      bill(ven.aws, 3, [{ desc: `AWS cloud usage – ${MONTHS[(m + 10) % 12]} ${m === 1 ? y - 1 : y}`, account: '5200', unit: Math.round(this.cents(1700, 2900) * g), tax: 'NT' }], { currency: 'USD' });
      bill(ven.atlassian, 5, [{ desc: 'Jira & Confluence cloud – 25 users', account: '6400', unit: 34000, tax: 'NT' }], { currency: 'USD' });
      bill(ven.google, 4, [{ desc: 'Google Workspace Business Standard', account: '6400', unit: 72000 + monthIdx * 900, tax: 'NT' },
        { desc: 'Google Ads – search campaigns', account: '6500', unit: Math.round(this.cents(2800, 6200) * season), tax: 'NT' }]);
      bill(ven.meta, 6, [{ desc: 'Facebook & Instagram ads', account: '6500', unit: Math.round(this.cents(1800, 7800) * season), tax: 'NT' }]);
      bill(ven.mrdiy, this.int(10, 25), [{ desc: 'Office supplies & pantry items', account: '6750', unit: this.cents(180, 900), tax: 'NT' }]);
      if (this.chance(0.6)) { const amt = Math.round(this.cents(5000, 19000) * g); kodHistory.push(amt); bill(ven.kod, this.int(12, 26), [{ desc: 'Front-end development subcontract', account: '5100', unit: amt, tax: 'SVP8' }]); }
      if (this.chance(0.45)) bill(ven.pixel, this.int(12, 26), [{ desc: 'Motion graphics & video production', account: '5100', unit: Math.round(this.cents(6000, 21000) * g), tax: 'SVP8' }]);
      if (this.chance(0.35)) bill(ven.airasia, this.int(5, 25), [{ desc: `Flights KUL–${this.pick(['BKI', 'KCH', 'PEN', 'SIN', 'JHB'])} client visit`, account: '6600', unit: this.cents(600, 3800), tax: 'NT' }]);
      if (this.chance(0.3)) bill(ven.agoda, this.int(5, 25), [{ desc: 'Hotel accommodation – client workshop', account: '6600', unit: this.cents(500, 2600), tax: 'NT' }]);
      if (this.chance(0.25)) bill(ven.print, this.int(5, 25), [{ desc: 'Printing – brochures and banners', account: '6500', unit: this.cents(300, 2400), tax: 'NT' }]);
      if (m === 1) bill(ven.allianz, 10, [{ desc: `Office & equipment insurance – policy year ${y}`, account: '6800', unit: 960000, tax: 'NT' }]);
      if (m === 6) bill(ven.audit, 15, [{ desc: `Statutory audit FY${y - 1}`, account: '6850', unit: 1500000, tax: 'SVP8' }]);
      if (m % 3 === 0) bill(ven.secpro, 20, [{ desc: 'Company secretarial retainer (quarter)', account: '6850', unit: 180000, tax: 'SVP8' }]);

      for (const b of bills.sort((a, c) => a.issue.localeCompare(c.issue))) {
        const created = businessDay(addDays(b.issue, this.int(0, 3)));
        if (!inRange(created)) continue;
        const createdAt = this.workTs(created);
        const doc = await this.createDoc({ dir: 'AP', contact: b.v, issue: b.issue, due: addDays(b.issue, b.v.terms), lines: b.lines, currency: b.currency ?? 'MYR',
          ref: `${b.v.bankName.split(' ')[0].slice(0, 4)}-${y}${String(m).padStart(2, '0')}-${this.int(1000, 9999)}`, createdBy: this.u.clerk, createdAt });
        if (b.v === ven.tnb) lastTnb = doc;
        await this.submit(doc, this.u.clerk, createdAt);
        if (created > pendingCut) { if (this.chance(0.35)) await this.approve(doc, this.u.owner, this.workTs(created)); continue; }
        const appD = businessDay(addDays(created, this.int(0, 2)));
        await this.approve(doc, this.u.owner, this.workTs(appD));
        const poster = doc.total * doc.fx <= 500000 ? this.u.clerk : this.u.accountant;
        await this.postDoc(doc, poster, this.workTs(appD));
        if (this.chance(0.05) && doc.total > 400000) {        // historical false-positive alert, dismissed by a reviewer
          await this.anomalyLabel(doc, 0.8 + this.r() * 0.12, [{ code: 'VENDOR_ZSCORE', text: 'Amount higher than this supplier\'s usual range' }], 'rejected', this.u.accountant, this.workTs(appD));
        }
        const payDate = businessDay(addDays(doc.due, this.int(-3, 2)));
        if (inRange(payDate) && payDate >= appD) await this.pay(doc, this.u.accountant, payDate, { reconcile: !isRecent(payDate) });
      }

      // ---- historical anomalies (rejected at approval, labelled by reviewers) -> training labels for the hybrid detector
      if (ymd(y, m, 28) < pendingCut && this.chance(0.75)) {
        const kind = this.pick(['duplicate', 'inflated', 'offhours', 'sunday']);
        const v = kind === 'duplicate' ? ven.tnb : this.pick([ven.kod, ven.pixel, ven.meta, ven.print]);
        const day = businessDay(ymd(y, m, this.int(14, 26)));
        let unit = this.cents(5000, 15000), createdAt = this.workTs(day), reasons;
        if (kind === 'duplicate' && lastTnb) { unit = lastTnb.lines[0].unit; reasons = [{ code: 'DUPLICATE', text: `Same supplier and amount as ${lastTnb.number}` }]; }
        else if (kind === 'inflated') { unit = this.cents(38000, 70000); reasons = [{ code: 'VENDOR_ZSCORE', text: 'Amount far above this supplier\'s norm' }]; }
        else if (kind === 'offhours') { createdAt = this.ts(day, this.int(1, 4)); unit = this.cents(9000, 30000); reasons = [{ code: 'OFF_HOURS', text: 'Captured outside business hours' }]; }
        else { const sun = addDays(day, 7 - dow(day)); createdAt = this.ts(sun, this.int(10, 22)); unit = this.cents(20000, 48000); reasons = [{ code: 'WEEKEND', text: 'Large bill captured on a Sunday' }]; }
        const doc = await this.createDoc({ dir: 'AP', contact: v, issue: day, due: addDays(day, 30), createdBy: this.u.clerk, createdAt,
          lines: [{ desc: kind === 'duplicate' ? lastTnb?.lines[0].desc ?? 'Electricity' : 'Additional services rendered', account: v.account, unit, tax: 'NT' }],
          ref: `${v.bankName.split(' ')[0].slice(0, 4)}-${this.int(10000, 99999)}` });
        await this.submit(doc, this.u.clerk, createdAt);
        await this.anomalyLabel(doc, 0.86 + this.r() * 0.13, reasons, 'accepted', this.u.accountant, this.workTs(addDays(day, 1)));
        await this.reject(doc, this.u.owner, this.workTs(addDays(day, 1)), `Flagged by anomaly detector and confirmed: ${reasons[0].text}`);
      }

      // ---- payroll (last business day) and statutory payments (15th of next month)
      const payDay = businessDay(last, -1);
      for (const sp of stat.filter((x) => x.due <= last && x.due >= first && !x.done)) {
        if (!inRange(sp.due)) continue;
        for (const [label, cents, desc] of [['EPF/SOCSO/EIS', sp.epf, 'KWSP EPF SOCSO EIS CONTRIB'], ['PCB (MTD)', sp.pcb, 'LHDN PCB MTD PAYMENT']]) {
          const entry = await this.post(this.u.accountant, sp.due, `${label} remittance – ${sp.label}`, 'manual', null, [
            { account_id: this.acc['2400'], debit: money(cents), description: `${label} ${sp.label}` },
            { account_id: this.bank.main.gl, credit: money(cents), description: `${label} ${sp.label}` },
          ]);
          const txn = await this.bankLine('main', sp.due, -cents, `${desc} ${sp.label.toUpperCase()}`, `STAT${this.int(1000, 9999)}`);
          if (!isRecent(sp.due)) await this.match(txn, entry, 'rule', sp.due);
        }
        sp.done = true;
      }
      if (inRange(payDay)) {
        const gross = Math.round(7800000 * g * (m === 12 ? 1.5 : 1));    // December bonus
        const employer = Math.round(gross * 0.1475), empDed = Math.round(gross * 0.117), pcb = Math.round(gross * 0.06);
        const net = gross - empDed - pcb;
        const label = `${MONTHS[m - 1]} ${y}`;
        const entry = await this.post(this.u.accountant, payDay, `Payroll – ${label}`, 'manual', null, [
          { account_id: this.acc['6100'], debit: money(gross), description: `Gross salaries ${label}` },
          { account_id: this.acc['6110'], debit: money(employer), description: `Employer EPF/SOCSO/EIS ${label}` },
          { account_id: this.bank.main.gl, credit: money(net), description: `Net salaries ${label}` },
          { account_id: this.acc['2400'], credit: money(employer + empDed + pcb), description: `Statutory deductions ${label}` },
        ]);
        await this.audit(this.u.accountant, 'gl.journal.post', 'journal_entry', entry, { memo: `Payroll – ${label}` });
        const txn = await this.bankLine('main', payDay, -net, `SALARY BULK PAYMENT ${MONTHS[m - 1].toUpperCase()} ${y}`, `PAY${y}${m}`);
        if (!isRecent(payDay)) await this.match(txn, entry, 'rule', payDay);
        stat.push({ due: businessDay(ymd(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 15)), epf: employer + empDed, pcb, label, done: false });
      }

      // ---- bank-only lines: card spend, fees, interest (the categoriser learns from these)
      const cats = Object.keys(MERCHANTS);
      for (let i = 0, n = this.int(6, 11); i < n; i++) {
        const d = ymd(y, m, this.int(1, Number(last.slice(8))));
        if (!inRange(d)) continue;
        let cat = this.pick(cats), merchant;
        if (this.chance(0.12)) { const [mm, opts] = this.pick(Object.entries(AMBIGUOUS)); merchant = mm; cat = this.pick(opts); }
        else merchant = this.pick(MERCHANTS[cat].names);
        const noisy = (w) => { if (this.chance(0.25) && w.length > 4) { const k = this.int(1, w.length - 2); w = w.slice(0, k) + w.slice(k + 1); } if (this.chance(0.25)) w = w.replace(/ /g, ''); return w; };
        const desc = `${this.pick(PREFIXES)} ${noisy(merchant)} ${this.pick(CITIES)} ${this.int(100, 99999)}`.replace(/\s+/g, ' ').trim();
        const [lo, hi] = MERCHANTS[cat].range;
        await this.bankOnly('main', d, -this.cents(lo, hi), desc, MERCHANTS[cat].account, !isRecent(d));
      }
      if (inRange(last)) await this.bankOnly('main', last, -this.cents(12, 45), 'SERVICE CHARGE MONTHLY FEE', '6900', !isRecent(last));
      if (inRange(addDays(last, -3)) && this.chance(0.5)) await this.bankOnly('main', addDays(last, -3), -this.int(50, 300), 'DUITNOW/IBG TRANSFER CHARGES', '6900', !isRecent(addDays(last, -3)));
      if (m % 3 === 0 && inRange(last)) await this.bankOnly('savings', last, this.cents(90, 240), 'INTEREST CREDIT SAVINGS', '4300', !isRecent(last));

      // ---- depreciation (month end)
      if (inRange(last)) {
        await this.post(this.u.accountant, last, `Depreciation – ${MONTHS[m - 1]} ${y}`, 'adjustment', null, [
          { account_id: this.acc['6950'], debit: '1450.00', description: 'Monthly depreciation charge' },
          { account_id: this.acc['1540'], credit: '1450.00', description: 'Accumulated depreciation' },
        ]);
      }

      // ---- expense claims
      const claimants = [[this.u.employee, 'Hafiz Ismail'], [this.u.clerk, 'Priya Nair'], [this.u.accountant, 'Daniel Tan']];
      const approved = new Map();
      for (let i = 0, n = this.int(3, 7); i < n; i++) {
        const d = ymd(y, m, this.int(1, Number(last.slice(8))));
        if (!inRange(d)) continue;
        const [uid, name] = this.pick(claimants);
        const [merchant, desc, acc, lo, hi] = this.pick([
          ['Grab', 'Ride to client office', '6650', 12, 65], ['Petronas', 'Fuel – client visits', '6650', 50, 160],
          ['Parking KLCC', 'Parking during client meeting', '6650', 8, 30], ['Secret Recipe', 'Lunch meeting with client', '6700', 60, 280],
          ['Nando\'s', 'Team lunch – project kick-off', '6700', 90, 420], ['Popular Bookstore', 'Stationery', '6750', 15, 120],
          ['Touch \'n Go', 'Toll – site visit', '6650', 10, 45], ['AirAsia', 'Flight to Penang – client workshop', '6600', 280, 900]]);
        const recentClaim = d > addDays(this.today, -12);
        const approver = uid === this.u.accountant ? this.u.owner : this.u.accountant;
        const status = recentClaim ? this.pick(['submitted', 'submitted', 'draft', 'approved']) : 'reimbursed';
        const c = await this.expenseClaim(uid, d, merchant, desc, acc, this.cents(lo, hi), { status: status === 'reimbursed' ? 'approved' : status, approver });
        if (status === 'reimbursed') { if (!approved.has(uid)) approved.set(uid, { name, claims: [] }); approved.get(uid).claims.push(c); }
      }
      const reimbDate = businessDay(addDays(last, 5));
      for (const [uid, x] of approved) {
        const ready = x.claims.filter((c) => c.approved < reimbDate);
        if (ready.length && inRange(reimbDate)) await this.reimburse(uid, x.name, ready, reimbDate, !isRecent(reimbDate));
      }

      await this.q('COMMIT');
      if (m === 12 || ymd(y, m, 1) > addDays(this.today, -31)) this.log(`  … books generated through ${MONTHS[m - 1]} ${y}`);
    }

    // ----------------------------------------------------------------- current exceptions for the demo
    await this.q('BEGIN');
    const lastSunday = addDays(this.today, -((dow(this.today) + 7) % 7 || 7));
    if (lastTnb) {
      const d = await this.createDoc({ dir: 'AP', contact: ven.tnb, issue: addDays(this.today, -3), due: addDays(this.today, 18), lines: [{ ...lastTnb.lines[0], unit: lastTnb.lines[0].unit, tax: 'NT' }],
        ref: `TENA-${this.int(10000, 99999)}`, createdBy: this.u.clerk, createdAt: this.workTs(addDays(this.today, -2)), notes: 'Received by e-mail' });
      await this.submit(d, this.u.clerk, this.workTs(addDays(this.today, -2)));
    }
    const kodAvg = kodHistory.length ? kodHistory.reduce((a, b) => a + b, 0) / kodHistory.length : 1000000;
    const kd = await this.createDoc({ dir: 'AP', contact: ven.kod, issue: addDays(this.today, -2), due: addDays(this.today, 28), lines: [{ desc: 'Front-end development subcontract', account: '5100', unit: Math.round(kodAvg * 4.2 / 100) * 100, tax: 'SVP8' }],
      ref: `KOD-${this.int(10000, 99999)}`, createdBy: this.u.clerk, createdAt: this.workTs(addDays(this.today, -1)) });
    await this.submit(kd, this.u.clerk, this.workTs(addDays(this.today, -1)));
    const px = await this.createDoc({ dir: 'AP', contact: ven.pixel, issue: lastSunday, due: addDays(lastSunday, 30), lines: [{ desc: 'Video production – urgent campaign', account: '5100', unit: 4990000, tax: 'NT' }],
      ref: `PXL-${this.int(10000, 99999)}`, createdBy: this.u.clerk, createdAt: this.ts(lastSunday, 2, 13) });
    await this.submit(px, this.u.clerk, this.ts(lastSunday, 2, 17));
    // a draft bill still missing its expense account (for the AI categoriser)
    await this.createDoc({ dir: 'AP', contact: ven.print, issue: addDays(this.today, -1), due: addDays(this.today, 29), ref: `PZ-${this.int(1000, 9999)}`,
      lines: [{ desc: 'Roll-up banners and event backdrop printing', account: null, unit: 186000, tax: 'NT' }], createdBy: this.u.clerk, createdAt: this.workTs(this.today) });
    // claims waiting for approval (one dated on a weekend, one above the receipt threshold)
    await this.expenseClaim(this.u.employee, lastSunday, 'Grab', 'Ride to weekend product launch', '6650', 4850, { status: 'submitted' });
    await this.expenseClaim(this.u.employee, addDays(this.today, -4), 'Secret Recipe', 'Client lunch – Harmoni Properties', '6700', 26800, { status: 'submitted' });
    await this.expenseClaim(this.u.clerk, addDays(this.today, -3), 'Popular Bookstore', 'Notebooks and pens for workshop', '6750', 8640, { status: 'submitted' });
    await this.expenseClaim(this.u.employee, addDays(this.today, -1), 'Petronas', 'Fuel – Putrajaya client visit', '6650', 12000, { status: 'draft' });
    // AR draft
    await this.createDoc({ dir: 'AR', contact: cust.arus, issue: this.today, due: addDays(this.today, 30), lines: [{ desc: 'Mobile banking app – sprint 7', account: '4100', unit: 2450000, tax: 'SV8' }], createdBy: this.u.clerk, createdAt: this.workTs(this.today) });
    await this.q('COMMIT');

    // ----------------------------------------------------------------- budget FY(current) from last year's actuals +8%
    await this.q('BEGIN');
    const fy = Number(this.today.slice(0, 4));
    const b = await this.one(`INSERT INTO budget (org_id, name, fiscal_year, status, created_by) VALUES ($1,$2,$3,'published',$4) RETURNING budget_id`, [this.org, `Operating budget FY${fy}`, fy, this.u.owner]);
    await this.q(`INSERT INTO budget_line (org_id, budget_id, account_id, period, amount)
      SELECT $1, $2, l.account_id, extract(month FROM l.entry_date)::int, round(sum(CASE WHEN l.account_type = 'R' THEN l.base_credit - l.base_debit ELSE l.base_debit - l.base_credit END) * 1.08, -2)
        FROM v_ledger_lines l WHERE l.org_id = $1 AND l.account_type IN ('R','X') AND extract(year FROM l.entry_date) = $3
       GROUP BY l.account_id, extract(month FROM l.entry_date)`, [this.org, b.budget_id, fy - 1]);
    await this.audit(this.u.owner, 'budget.publish', 'budget', b.budget_id, { name: `Operating budget FY${fy}` });
    await this.closePeriods();
    await this.q('COMMIT');
  }

  // =============================================================================================
  // Tenant 2 — Teratai Café Sdn Bhd (small, used to demonstrate tenant isolation)
  // =============================================================================================
  async teratai() {
    this.log('Seeding tenant 2: Teratai Café Sdn Bhd ...');
    await this.q('BEGIN');
    await this.createOrg({
      name: 'Teratai Café Sdn Bhd', legal: 'Teratai Café Sdn Bhd', tin: 'C2099887766', brn: '202201009988 (1455667-W)', sst: null, msic: '56101',
      email: 'hello@teratai.my', phone: '+603-7955 1122', address: { line1: '18 Jalan SS2/24', city: 'Petaling Jaya', postcode: '47300', state: 'Selangor', country: 'MY' },
      users: [['owner', 'Lim Wei Jie', 'owner@teratai.my', 'owner'], ['accountant', 'Nurul Huda', 'accountant@teratai.my', 'accountant'], ['system', 'FMS System', 'system@teratai.my', null]],
    });
    this.u.clerk = this.u.accountant;
    const [ty, tm] = this.today.split('-').map(Number);
    const startM = tm - 3 <= 0 ? tm + 9 : tm - 3, startY = tm - 3 <= 0 ? ty - 1 : ty;
    await this.createPeriods(startY, startM, ty, 12);
    this.fx = { USD: [{ date: '2000-01-01', rate: 4.2 }] };
    this.bank = {};
    await this.createBankAccount('main', '1110', 'Public Bank', 'Teratai Café – Current', '3188776655');
    const start = ymd(startY, startM, 1);
    await this.post(this.u.accountant, start, 'Opening balances', 'opening', null, [
      { account_id: this.acc['1110'], debit: '42000.00' }, { account_id: this.acc['3100'], credit: '42000.00' }]);
    const caterer = await this.createContact({ type: 'customer', name: 'Damansara Corporate Catering Clients', terms: 14, account: '4100', taxCode: 'NT' });
    const supplier = await this.createContact({ type: 'vendor', name: 'Segar Fresh Produce Sdn Bhd', terms: 14, account: '5100', taxCode: 'NT' });
    supplier.bankName = 'SEGAR FRESH';
    for (let w = 0; addDays(start, w * 7) < addDays(this.today, -7); w++) {
      const d = businessDay(addDays(start, w * 7 + 1));
      const inv = await this.createDoc({ dir: 'AR', contact: caterer, issue: d, due: addDays(d, 14), lines: [{ desc: 'Weekly corporate catering', account: '4100', unit: this.cents(2500, 5200), tax: 'NT' }], createdBy: this.u.accountant, createdAt: this.workTs(d) });
      await this.submit(inv, this.u.accountant, this.workTs(d)); await this.approve(inv, this.u.owner, this.workTs(d)); await this.postDoc(inv, this.u.accountant, this.workTs(d));
      if (addDays(d, 12) <= this.today) await this.pay(inv, this.u.accountant, addDays(d, 12), { reconcile: true });
      const bill = await this.createDoc({ dir: 'AP', contact: supplier, issue: d, due: addDays(d, 14), lines: [{ desc: 'Vegetables, dairy and dry goods', account: '5100', unit: this.cents(900, 2100), tax: 'NT' }], ref: `SF-${this.int(1000, 9999)}`, createdBy: this.u.accountant, createdAt: this.workTs(d) });
      await this.submit(bill, this.u.accountant, this.workTs(d)); await this.approve(bill, this.u.owner, this.workTs(d)); await this.postDoc(bill, this.u.accountant, this.workTs(d));
      if (addDays(d, 13) <= this.today) await this.pay(bill, this.u.accountant, addDays(d, 13), { reconcile: true });
    }
    await this.q('COMMIT');
  }
}
