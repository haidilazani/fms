// End-to-end API tests against a running system (`npm run dev` or `npm start`), run with `npm test`.
// They exercise RBAC, ABAC limits, segregation of duties, tenant isolation and the main workflows
// with the seeded demo users. Tests create their own documents, so they can be re-run.
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.FMS_API ?? 'http://127.0.0.1:4000/api';
const PW = process.env.DEMO_PASSWORD ?? 'Demo@12345';
const today = new Date().toISOString().slice(0, 10);

class Client {
  constructor(email) { this.email = email; this.cookie = ''; }
  async login(password = PW) {
    const r = await fetch(`${BASE}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: this.email, password }) });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: r.status, body: await r.json() };
  }
  async req(method, path, body, { csrf = true, headers = {} } = {}) {
    const h = { cookie: this.cookie, ...headers };
    if (csrf) h['x-requested-with'] = 'fms-web';
    if (body !== undefined) h['content-type'] = 'application/json';
    const r = await fetch(`${BASE}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}, o) { return this.req('POST', p, b, o); }
  put(p, b = {}) { return this.req('PUT', p, b); }
}

const U = {};
const roles = { owner: 'owner@nusantara.my', accountant: 'accountant@nusantara.my', clerk: 'clerk@nusantara.my', employee: 'employee@nusantara.my',
  auditor: 'auditor@nusantara.my', admin: 'admin@nusantara.my', steward: 'mlsteward@nusantara.my', teratai: 'owner@teratai.my' };
let accounts, contacts, taxCodes, bankMain;
const acc = (code) => accounts.find((a) => a.code === code).account_id;

before(async () => {
  for (const [k, email] of Object.entries(roles)) {
    U[k] = new Client(email);
    const r = await U[k].login();
    assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.body)}`);
  }
  accounts = (await U.accountant.get('/v1/accounts')).body;
  contacts = (await U.accountant.get('/v1/contacts')).body;
  taxCodes = (await U.accountant.get('/v1/tax-codes')).body;
  bankMain = (await U.accountant.get('/v1/bank-accounts')).body[0];
});

const vendor = (name) => contacts.find((c) => c.name.startsWith(name)).contact_id;
async function newBill(client, { vendorName = 'Print Zone', amount = '1200.00', desc = 'Event signage printing', account = '6500' } = {}) {
  const r = await client.post('/v1/bills', { contactId: vendor(vendorName), issueDate: today, reference: `T-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    lines: [{ description: desc, accountId: acc(account), qty: '1', unitPrice: amount, taxCodeId: taxCodes.find((t) => t.code === 'NT').tax_code_id }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.invoiceId;
}

describe('authentication and access policy', () => {
  test('health endpoint is public', async () => {
    const r = await fetch(`${BASE}/health`);
    assert.equal(r.status, 200);
  });
  test('unauthenticated requests are rejected', async () => {
    const r = await new Client('x').get('/v1/dashboard');
    assert.equal(r.status, 401);
  });
  test('wrong password is rejected with a generic message', async () => {
    const r = await new Client('clerk@nusantara.my').login('wrong-password');
    assert.equal(r.status, 401);
    assert.match(r.body.message, /Invalid e-mail or password/);
  });
  test('each role gets exactly the permissions of the thesis actor table', async () => {
    const me = async (k) => (await U[k].get('/v1/auth/me')).body;
    assert.ok((await me('owner')).permissions.includes('ap.bill.approve'));
    assert.deepEqual((await me('employee')).permissions, ['expense.create']);
    const aud = await me('auditor');
    assert.ok(aud.permissions.includes('audit.verify') && !aud.permissions.some((p) => /create|post|approve|manage/.test(p)));
    assert.ok(!(await me('admin')).permissions.includes('gl.journal.post'));
    assert.deepEqual((await me('clerk')).limits, { 'ap.bill.post': 5000 });
  });
  test('state-changing requests without the CSRF header are refused', async () => {
    const r = await U.accountant.req('POST', '/v1/journal-entries', { date: today, memo: 'x', lines: [] }, { csrf: false });
    assert.equal(r.status, 403);
  });
});

describe('RBAC denials (deny by default)', () => {
  const cases = [
    ['employee', 'GET', '/v1/journal-entries'], ['employee', 'GET', '/v1/reports/trial-balance'], ['auditor', 'POST', '/v1/journal-entries'],
    ['admin', 'GET', '/v1/bills'], ['steward', 'GET', '/v1/contacts'], ['clerk', 'GET', '/v1/audit'], ['employee', 'GET', '/v1/db/tables'],
    ['accountant', 'POST', '/v1/db/query'], ['steward', 'POST', '/v1/ai/predictions/1/feedback'], ['owner', 'POST', '/v1/ai/models/categoriser/train'],
  ];
  for (const [who, method, path] of cases) {
    test(`${who} → ${method} ${path} is forbidden`, async () => {
      const r = await U[who].req(method, path, method === 'GET' ? undefined : {});
      assert.equal(r.status, 403, JSON.stringify(r.body));
      assert.equal(r.body.code, 'RBAC_DENIED');
    });
  }
});

describe('tenant isolation', () => {
  test('the second tenant sees only its own contacts', async () => {
    const r = await U.teratai.get('/v1/contacts');
    assert.equal(r.status, 200);
    assert.ok(r.body.length > 0 && r.body.every((c) => !contacts.some((n) => n.contact_id === c.contact_id)));
  });
  test('a document of another tenant is not found', async () => {
    const bills = (await U.accountant.get('/v1/bills?pageSize=1')).body.rows;
    const r = await U.teratai.get(`/v1/bills/${bills[0].invoice_id}`);
    assert.equal(r.status, 404);
  });
});

describe('accounts payable workflow with SoD and ABAC', () => {
  test('capture → approve → post (clerk below limit) → pay, with SOD-D1 and SOD-D3', async () => {
    const id = await newBill(U.clerk);
    assert.equal((await U.clerk.post(`/v1/bills/${id}/submit`)).status, 201);
    assert.equal((await U.clerk.post(`/v1/bills/${id}/approve`, {})).body.code, 'RBAC_DENIED');
    assert.equal((await U.accountant.post(`/v1/bills/${id}/approve`, { acknowledgeRisk: true })).status, 201);
    const post = await U.clerk.post(`/v1/bills/${id}/post`, {});
    assert.equal(post.status, 201, JSON.stringify(post.body));
    const blocked = await U.accountant.post(`/v1/bills/${id}/payments`, { date: today, bankAccountId: bankMain.bank_account_id });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.rule, 'SOD-D3');
    const pay = await U.owner.post(`/v1/bills/${id}/payments`, { date: today, bankAccountId: bankMain.bank_account_id });
    assert.equal(pay.status, 201, JSON.stringify(pay.body));
    const bill = (await U.accountant.get(`/v1/bills/${id}`)).body;
    assert.equal(bill.status, 'paid');
    const je = (await U.accountant.get(`/v1/journal-entries/${bill.entry_id}`)).body;
    const d = je.lines.reduce((s, l) => s + Number(l.base_debit), 0), c = je.lines.reduce((s, l) => s + Number(l.base_credit), 0);
    assert.equal(d.toFixed(2), c.toFixed(2));
  });
  test('SOD-D1: the submitter cannot approve their own bill', async () => {
    const id = await newBill(U.accountant);
    await U.accountant.post(`/v1/bills/${id}/submit`);
    const r = await U.accountant.post(`/v1/bills/${id}/approve`, {});
    assert.equal(r.status, 403);
    assert.equal(r.body.rule, 'SOD-D1');
  });
  test('ABAC: approval above the accountant limit (RM 50,000) is refused; the owner may approve', async () => {
    const id = await newBill(U.clerk, { vendorName: 'Pixel Lab', amount: '60000.00', desc: 'Annual video retainer', account: '5100' });
    await U.clerk.post(`/v1/bills/${id}/submit`);
    const r = await U.accountant.post(`/v1/bills/${id}/approve`, { acknowledgeRisk: true });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'ABAC_LIMIT');
    const ok = await U.owner.post(`/v1/bills/${id}/approve`, { acknowledgeRisk: true, note: 'retainer agreed' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const post = await U.clerk.post(`/v1/bills/${id}/post`, {});
    assert.equal(post.status, 403, 'clerk posting limit RM 5,000');
    assert.equal(post.body.code, 'ABAC_LIMIT');
  });
  test('a flagged bill needs explicit risk acknowledgement before approval', async () => {
    const list = (await U.owner.get('/v1/bills?status=pending_approval&pageSize=100')).body.rows;
    const flagged = list.find((b) => b.anomaly?.outcome === 'pending' && Number(b.total) <= 50000);
    assert.ok(flagged, 'seed should contain a flagged bill');
    const r = await U.owner.post(`/v1/bills/${flagged.invoice_id}/approve`, {});
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'RISK_ACK_REQUIRED');
  });
  test('the database refuses to edit a posted bill (status machine + immutability)', async () => {
    const paid = (await U.accountant.get('/v1/bills?status=paid&pageSize=1')).body.rows[0];
    const r = await U.accountant.put(`/v1/bills/${paid.invoice_id}`, { contactId: vendor('Print Zone'), issueDate: today, lines: [{ description: 'x', qty: '1', unitPrice: '1' }] });
    assert.equal(r.status, 409);
  });
});

describe('general ledger rules', () => {
  const lines = (amt, bank = '1110', exp = '6900') => [{ accountId: acc(exp), debit: amt }, { accountId: acc(bank), credit: amt }];
  test('posting with an Idempotency-Key is replay-safe', async () => {
    const key = `test-${Date.now()}`;
    const body = { date: today, memo: 'Idempotency test', lines: lines('12.34'), post: true };
    const a = await U.accountant.req('POST', '/v1/journal-entries', body, { headers: { 'idempotency-key': key } });
    const b = await U.accountant.req('POST', '/v1/journal-entries', body, { headers: { 'idempotency-key': key } });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    assert.equal(b.body.entryId, a.body.entryId);
    assert.equal(b.body.idempotentReplay, true);
    const c = await U.accountant.req('POST', '/v1/journal-entries', { ...body, memo: 'different' }, { headers: { 'idempotency-key': key } });
    assert.equal(c.status, 422);
  });
  test('unbalanced entries are rejected', async () => {
    const r = await U.accountant.post('/v1/journal-entries', { date: today, memo: 'bad', post: true, lines: [{ accountId: acc('6900'), debit: '10' }, { accountId: acc('1110'), credit: '9.99' }] });
    assert.equal(r.status, 422);
  });
  test('SOD-D4: a large manual journal needs a second person to post it', async () => {
    const r = await U.accountant.post('/v1/journal-entries', { date: today, memo: 'Accrual – large', lines: lines('25000.00', '2200', '6850'), post: true });
    assert.equal(r.status, 403);
    assert.equal(r.body.rule, 'SOD-D4');
    const draft = await U.accountant.post('/v1/journal-entries', { date: today, memo: 'Accrual – large', lines: lines('25000.00', '2200', '6850') });
    const posted = await U.owner.post(`/v1/journal-entries/${draft.body.entryId}/post`, {});
    assert.equal(posted.status, 201, JSON.stringify(posted.body));
  });
  test('soft-closed periods need the override permission; hard-closed never', async () => {
    const periods = (await U.accountant.get('/v1/periods')).body;
    const soft = periods.find((p) => p.status === 'soft_closed'), hard = periods.find((p) => p.status === 'hard_closed');
    const r1 = await U.accountant.post('/v1/journal-entries', { date: soft.start_date, memo: 'late adj', lines: lines('5.00'), post: true });
    assert.equal(r1.status, 409);
    const r2 = await U.accountant.post('/v1/journal-entries', { date: soft.start_date, memo: 'late adj', lines: lines('5.00'), post: true, periodOverride: true });
    assert.equal(r2.status, 201, JSON.stringify(r2.body));
    const r3 = await U.accountant.post('/v1/journal-entries', { date: hard.start_date, memo: 'too late', lines: lines('5.00'), post: true, periodOverride: true });
    assert.equal(r3.status, 409);
    assert.match(r3.body.message, /hard-closed/);
  });
  test('reversal creates a mirror entry and cannot be repeated', async () => {
    const e = await U.accountant.post('/v1/journal-entries', { date: today, memo: 'To be reversed', lines: lines('7.00'), post: true });
    const r = await U.accountant.post(`/v1/journal-entries/${e.body.entryId}/reverse`, {});
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const again = await U.accountant.post(`/v1/journal-entries/${e.body.entryId}/reverse`, {});
    assert.equal(again.status, 409);
  });
});

describe('expense claims', () => {
  test('claimant sees only own claims, cannot self-approve; approver posts; reimbursement pays', async () => {
    const c = await U.employee.post('/v1/expenses', { merchant: 'Grab', description: 'Ride to client', date: today, amount: '23.50', accountId: acc('6650') });
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const s = await U.employee.post(`/v1/expenses/${c.body.expenseId}/submit`);
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const mine = (await U.employee.get('/v1/expenses?scope=all')).body;
    assert.ok(mine.every((x) => x.claimant === 'Hafiz Ismail'));
    assert.equal((await U.employee.post(`/v1/expenses/${c.body.expenseId}/approve`, {})).status, 403);
    const a = await U.accountant.post(`/v1/expenses/${c.body.expenseId}/approve`, {});
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const p = await U.accountant.post('/v1/expenses/reimburse', { expenseIds: [c.body.expenseId], bankAccountId: bankMain.bank_account_id, date: today });
    assert.equal(p.status, 201, JSON.stringify(p.body));
  });
});

describe('banking and reconciliation', () => {
  test('matcher proposes matches; confirming one reconciles the bank line', async () => {
    const pr = await U.accountant.post('/v1/reconciliation/propose', { bankAccountId: bankMain.bank_account_id });
    assert.equal(pr.status, 201, JSON.stringify(pr.body));
    assert.ok(pr.body.proposals > 0, 'expected proposals for recent payments');
    const props = (await U.accountant.get(`/v1/reconciliation/proposals?bankAccountId=${bankMain.bank_account_id}`)).body;
    const c = await U.accountant.post(`/v1/reconciliation/matches/${props[0].match_id}/confirm`);
    assert.equal(c.status, 201, JSON.stringify(c.body));
  });
  test('an unmatched bank line can be booked to an account (AI feedback recorded)', async () => {
    const t = (await U.accountant.get(`/v1/bank-accounts/${bankMain.bank_account_id}/transactions?status=unmatched`)).body.rows.find((x) => Number(x.amount) < 0);
    assert.ok(t);
    const r = await U.accountant.post(`/v1/bank-transactions/${t.bank_txn_id}/book`, { accountId: t.suggestion?.top_k?.[0]?.accountId ?? acc('6900') });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  });
});

describe('reports', () => {
  test('trial balance and balance sheet balance; cash flow reconciles', async () => {
    assert.equal((await U.owner.get('/v1/reports/trial-balance')).body.balanced, true);
    const bs = (await U.owner.get('/v1/reports/balance-sheet')).body;
    assert.equal(bs.balanced, true, JSON.stringify(bs.totals));
    assert.equal((await U.owner.get(`/v1/reports/cash-flow?from=${today.slice(0, 4)}-01-01&to=${today}`)).body.reconciles, true);
  });
});

describe('audit trail', () => {
  test('the auditor verifies the hash chain and exports evidence', async () => {
    const v = await U.auditor.get('/v1/audit/verify');
    assert.equal(v.status, 200);
    assert.equal(v.body.ok, true, JSON.stringify(v.body));
    const csv = await U.auditor.get(`/v1/audit/export?type=journal&from=${today.slice(0, 7)}-01&to=${today}`);
    assert.equal(csv.status, 200);
    assert.match(String(csv.body), /^entry_no,/);
  });
});

describe('database explorer', () => {
  test('lists tables with RLS flags; credential columns are hidden', async () => {
    const t = (await U.auditor.get('/v1/db/tables')).body.tables;
    assert.ok(t.find((x) => x.name === 'journal_entry').rls);
    const rows = (await U.auditor.get('/v1/db/tables/app_user/rows')).body;
    assert.ok(rows.hidden.includes('password_hash') && !rows.columns.some((c) => c.name === 'password_hash'));
  });
  test('read-only SQL: selects work, writes, secrets and multiple statements do not', async () => {
    const ok = await U.admin.post('/v1/db/query', { sql: 'select count(*) as n from journal_entry' });
    assert.ok(Number(ok.body.rows[0].n) > 0, JSON.stringify(ok.body));
    assert.ok((await U.admin.post('/v1/db/query', { sql: `update account set name = 'x'` })).body.error);
    assert.match((await U.admin.post('/v1/db/query', { sql: 'select * from fms_secret' })).body.error, /permission denied/);
    assert.ok((await U.admin.post('/v1/db/query', { sql: 'select 1; select 2' })).body.error);
    const iso = await U.admin.post('/v1/db/query', { sql: `select count(*) as n from organization` });
    assert.equal(Number(iso.body.rows[0].n), 1, 'only the own tenant is visible');
  });
});

describe('administration', () => {
  test('static SoD conflicts require an override reason; nobody edits their own roles', async () => {
    const users = (await U.admin.get('/v1/admin/users')).body;
    const rolesList = (await U.admin.get('/v1/admin/roles')).body;
    const clerk = users.find((u) => u.email === 'clerk@nusantara.my');
    const rid = (n) => rolesList.find((r) => r.name === n).role_id;
    const r = await U.admin.put(`/v1/admin/users/${clerk.user_id}/roles`, { roleIds: [rid('clerk'), rid('accountant')] });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'SOD_CONFLICT');
    assert.ok(r.body.conflicts.some((c) => c.code === 'SOD-S2'));
    const self = (await U.admin.get('/v1/auth/me')).body;
    const s = await U.admin.put(`/v1/admin/users/${self.userId}/roles`, { roleIds: [rid('admin'), rid('owner')] });
    assert.equal(s.status, 403);
  });
});

describe('AI lifecycle', () => {
  test('ML steward trains a candidate and promotes it; a reviewer gives feedback', async () => {
    const t = await U.steward.post('/v1/ai/models/anomaly/train');
    assert.equal(t.status, 201, JSON.stringify(t.body));
    const p = await U.steward.post(`/v1/ai/models/${t.body.modelId}/promote`);
    assert.equal(p.status, 201);
    const rs = await U.steward.post('/v1/ai/anomaly/rescore');
    assert.equal(rs.status, 201, JSON.stringify(rs.body));
    const q = (await U.accountant.get('/v1/ai/queue')).body;
    assert.ok(Array.isArray(q));
    const alert = q.find((x) => x.kind === 'anomaly');
    if (alert) assert.equal((await U.accountant.post(`/v1/ai/predictions/${alert.pred_id}/feedback`, { action: 'accept', note: 'confirmed duplicate' })).status, 201);
  });
  test('assistant answers with citations and respects permissions', async () => {
    const r = await U.owner.post('/v1/assistant/query', { question: 'What is our cash balance?' });
    assert.equal(r.body.tool, 'cash_position');
    assert.ok(r.body.citations.length > 0);
    assert.equal((await U.employee.post('/v1/assistant/query', { question: 'cash?' })).status, 403);
  });
  test('cash forecast returns 13 weeks with intervals', async () => {
    const r = await U.owner.get('/v1/forecast/cash');
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.equal(r.body.weeks.length, 13);
    assert.ok(r.body.weeks[0].balance.p10 <= r.body.weeks[0].balance.p90);
  });
});

describe('e-invoicing (MyInvois sandbox simulator)', () => {
  test('an issued invoice validates and receives a UUID', async () => {
    const list = (await U.accountant.get('/v1/invoices?status=posted&pageSize=100')).body.rows.filter((i) => !i.einvoice_status);
    assert.ok(list.length);
    const r = await U.accountant.post(`/v1/invoices/${list[0].invoice_id}/einvoice/submit`);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.uuid.length, 26);
  });
});
