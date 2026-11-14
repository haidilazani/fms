// Database invariant tests: run with `npm run test:db` (starts the embedded server if needed).
// They execute the ledger, audit and isolation rules of thesis Chapter 5 / Appendix B against the
// real schema. Every mutating test runs inside a transaction that is rolled back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { loadEnv, superuserConn } from '../../scripts/lib/env.mjs';
import { startCluster, ctxSignature } from '../../scripts/lib/pg.mjs';

const cfg = loadEnv();
let cluster, su, app, ro, ORG1, ORG2, U1, U2;

const conn = (user, password) => ({ host: cfg.pg.host, port: cfg.pg.port, database: cfg.pg.database, user, password });
async function setCtx(c, org, user, sig = ctxSignature(cfg.rlsSecret, org, user)) {
  await c.query(`SELECT set_config('app.org_id',$1,true), set_config('app.user_id',$2,true), set_config('app.ctx_sig',$3,true)`, [String(org), String(user), sig]);
}
async function inTx(c, fn) {
  await c.query('BEGIN');
  try { return await fn(); } finally { await c.query('ROLLBACK'); }
}
async function rejects(promise, pattern) {
  await assert.rejects(promise, (e) => { assert.match(e.message, pattern); return true; });
}

before(async () => {
  ({ cluster } = await startCluster(cfg));
  su = new pg.Client(superuserConn(cfg)); await su.connect();
  app = new pg.Client(conn('fms_app', cfg.pg.appPassword)); await app.connect();
  ro = new pg.Client(conn('fms_readonly', cfg.pg.readonlyPassword)); await ro.connect();
  const orgs = (await su.query(`SELECT o.org_id, (SELECT user_id FROM app_user u WHERE u.org_id = o.org_id AND u.email LIKE 'accountant@%') AS uid FROM organization o ORDER BY org_id`)).rows;
  [ORG1, ORG2] = orgs.map((o) => o.org_id); [U1, U2] = orgs.map((o) => o.uid);
});
after(async () => { await su?.end(); await app?.end(); await ro?.end(); if (cluster) await cluster.stop(); });

test('trial balance: total base debits equal total base credits in every tenant', async () => {
  const { rows } = await su.query(`SELECT org_id, sum(base_debit) d, sum(base_credit) c FROM v_ledger_lines GROUP BY org_id`);
  assert.ok(rows.length >= 2);
  for (const r of rows) assert.equal(r.d, r.c, `org ${r.org_id}`);
});

test('every posted entry balances individually (NFR-04 nightly invariant)', async () => {
  const { rows } = await su.query(`SELECT e.entry_id FROM journal_entry e JOIN journal_line l USING (entry_id)
    WHERE e.status <> 'draft' GROUP BY e.entry_id HAVING sum(l.base_debit) <> sum(l.base_credit) OR count(*) < 2`);
  assert.equal(rows.length, 0);
});

test('audit hash chain verifies for each tenant', async () => {
  for (const [org, uid] of [[ORG1, U1], [ORG2, U2]]) {
    const r = await inTx(app, async () => { await setCtx(app, org, uid); return (await app.query('SELECT * FROM audit_verify()')).rows[0]; });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(Number(r.checked) > 0);
  }
});

test('RLS: no context, forged signature or wrong tenant => no rows', async () => {
  const count = async () => Number((await app.query('SELECT count(*) FROM account')).rows[0].count);
  await inTx(app, async () => assert.equal(await count(), 0));
  await inTx(app, async () => { await setCtx(app, ORG1, U1, 'forged'); assert.equal(await count(), 0); });
  await inTx(app, async () => {
    await setCtx(app, ORG2, U2);
    await app.query(`SELECT set_config('app.org_id', $1, true)`, [String(ORG1)]);   // try to switch tenant
    assert.equal(await count(), 0);
  });
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const { rows } = await app.query('SELECT DISTINCT org_id FROM journal_entry');
    assert.deepEqual(rows.map((r) => r.org_id), [ORG1]);
  });
});

test('RLS: cannot write rows into another tenant', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG2, U2);
    await rejects(app.query(`INSERT INTO contact (org_id, type, name) VALUES ($1, 'vendor', 'Intruder')`, [ORG1]), /row-level security/);
  });
});

test('composite tenant FKs: a document cannot reference another tenant\'s contact', async () => {
  const c1 = (await su.query('SELECT contact_id FROM contact WHERE org_id = $1 LIMIT 1', [ORG1])).rows[0].contact_id;
  await inTx(app, async () => {
    await setCtx(app, ORG2, U2);
    await rejects(app.query(`INSERT INTO invoice (org_id, direction, contact_id, number, issue_date, due_date, currency)
      VALUES ($1,'AP',$2,'X-1',current_date,current_date,'MYR')`, [ORG2, c1]), /foreign key/);
  });
});

test('read-only role: secret columns hidden, no writes, no definer functions', async () => {
  await inTx(ro, async () => {
    await setCtx(ro, ORG1, U1);
    await rejects(ro.query('SELECT password_hash FROM app_user'), /permission denied/);
  });
  await inTx(ro, async () => { await rejects(ro.query('SELECT * FROM fms_secret'), /permission denied/); });
  await inTx(ro, async () => { await setCtx(ro, ORG1, U1); await rejects(ro.query(`UPDATE account SET name = 'x'`), /permission denied/); });
  await inTx(ro, async () => { await rejects(ro.query(`SELECT * FROM auth_find_login('owner@nusantara.my')`), /permission denied/); });
  await inTx(ro, async () => {
    await setCtx(ro, ORG1, U1);
    const n = Number((await ro.query('SELECT count(*) FROM v_app_user_public')).rows[0].count);
    assert.ok(n > 0);
  });
});

test('posting engine rejects an unbalanced entry (FR-02)', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const acc = (await app.query(`SELECT account_id FROM account WHERE code IN ('6900','1110') ORDER BY code`)).rows.map((r) => r.account_id);
    await rejects(app.query(`SELECT fms_post_entry(current_date, 'bad', 'manual', NULL, $1::jsonb)`,
      [JSON.stringify([{ account_id: acc[1], debit: '100.00' }, { account_id: acc[0], credit: '99.99' }])]), /unbalanced/);
  });
});

test('posting engine rejects header accounts and needs two lines', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const hdr = (await app.query(`SELECT account_id FROM account WHERE code = '6000'`)).rows[0].account_id;
    const bank = (await app.query(`SELECT account_id FROM account WHERE code = '1110'`)).rows[0].account_id;
    await rejects(app.query(`SELECT fms_post_entry(current_date, 'hdr', 'manual', NULL, $1::jsonb)`,
      [JSON.stringify([{ account_id: hdr, debit: '10' }, { account_id: bank, credit: '10' }])]), /header or inactive/);
  });
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    await rejects(app.query(`SELECT fms_post_entry(current_date, 'one', 'manual', NULL, '[]'::jsonb)`), /at least two lines/);
  });
});

test('the API role cannot post or edit posted entries directly (FR-03)', async () => {
  const posted = (await su.query(`SELECT entry_id FROM journal_entry WHERE org_id = $1 AND status = 'posted' LIMIT 1`, [ORG1])).rows[0].entry_id;
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    await rejects(app.query(`INSERT INTO journal_entry (org_id, entry_date, status, currency, entry_no, posted_by, posted_at) VALUES ($1, current_date, 'posted', 'MYR', 'X', $2, now())`, [ORG1, U1]), /created as drafts/);
  });
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`UPDATE journal_entry SET memo = 'edited' WHERE entry_id = $1`, [posted]), /immutable/); });
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`DELETE FROM journal_entry WHERE entry_id = $1`, [posted]), /immutable/); });
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`UPDATE journal_line SET debit = debit + 1 WHERE entry_id = $1 AND debit > 0`, [posted]), /cannot be changed/); });
});

test('reversal creates a mirror entry and flags the original; double reversal is refused', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const e = (await app.query(`SELECT entry_id FROM journal_entry e WHERE status = 'posted' AND reversal_of IS NULL
       AND entry_date >= (SELECT min(start_date) FROM accounting_period WHERE status = 'open') ORDER BY entry_id DESC LIMIT 1`)).rows[0].entry_id;
    const rev = (await app.query('SELECT fms_reverse_entry($1, NULL, NULL) AS id', [e])).rows[0].id;
    const sums = (await app.query(`SELECT sum(base_debit - base_credit) s FROM journal_line WHERE entry_id IN ($1, $2)`, [e, rev])).rows[0].s;
    assert.equal(Number(sums), 0);
    const st = (await app.query('SELECT status, reversed_by FROM journal_entry WHERE entry_id = $1', [e])).rows[0];
    assert.deepEqual([st.status, st.reversed_by], ['reversed', rev]);
    await rejects(app.query('SELECT fms_reverse_entry($1)', [e]), /Only posted entries/);
  });
});

test('period control: hard-closed refused, soft-closed only with override (FR-04)', async () => {
  const hard = (await su.query(`SELECT start_date::text d FROM accounting_period WHERE org_id = $1 AND status = 'hard_closed' LIMIT 1`, [ORG1])).rows[0].d;
  const soft = (await su.query(`SELECT start_date::text d FROM accounting_period WHERE org_id = $1 AND status = 'soft_closed' LIMIT 1`, [ORG1])).rows[0].d;
  const lines = async () => {
    const a = (await app.query(`SELECT account_id FROM account WHERE code IN ('1110','6900') ORDER BY code`)).rows.map((r) => r.account_id);
    return JSON.stringify([{ account_id: a[1], debit: '5.00' }, { account_id: a[0], credit: '5.00' }]);
  };
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`SELECT fms_post_entry($1, 'x', 'manual', NULL, $2::jsonb)`, [hard, await lines()]), /hard-closed/); });
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`SELECT fms_post_entry($1, 'x', 'manual', NULL, $2::jsonb)`, [soft, await lines()]), /soft-closed/); });
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    await app.query(`SELECT set_config('fms.period_override', 'on', true)`);
    const r = await app.query(`SELECT fms_post_entry($1, 'x', 'manual', NULL, $2::jsonb) AS id`, [soft, await lines()]);
    assert.ok(r.rows[0].id);
  });
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    await rejects(app.query(`UPDATE accounting_period SET status = 'open' WHERE org_id = $1 AND status = 'hard_closed'`, [ORG1]), /hard-closed and cannot be changed/);
  });
});

test('audit log is append-only for every role', async () => {
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`UPDATE audit_log SET action = 'x'`), /permission denied|append-only/); });
  await inTx(app, async () => { await setCtx(app, ORG1, U1); await rejects(app.query(`DELETE FROM audit_log`), /permission denied|append-only/); });
  await inTx(su, async () => { await rejects(su.query(`UPDATE audit_log SET action = 'x' WHERE seq = 1`), /append-only/); });
  await inTx(su, async () => { await rejects(su.query(`TRUNCATE audit_log`), /append-only/); });
});

test('tampering with an audit record is detected by audit_verify()', async () => {
  await inTx(su, async () => {
    await su.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change');     // what a malicious DBA would do
    await su.query(`UPDATE audit_log SET after = '{"total":"1.00"}' WHERE org_id = $1 AND seq = 10`, [ORG1]);
    await setCtx(su, ORG1, U1);
    const r = (await su.query('SELECT * FROM audit_verify()')).rows[0];
    assert.equal(r.ok, false);
    assert.equal(Number(r.first_broken_seq), 10);
    assert.match(r.reason, /modified/);
  });
  await inTx(su, async () => {
    await su.query('ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_change');
    await su.query(`DELETE FROM audit_log WHERE org_id = $1 AND seq = 20`, [ORG1]);
    await setCtx(su, ORG1, U1);
    const r = (await su.query('SELECT * FROM audit_verify()')).rows[0];
    assert.equal(r.ok, false);
    assert.match(r.reason, /missing/);
  });
});

test('invoice state machine rejects skipping approval (Figure 5.4)', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const d = (await app.query(`SELECT invoice_id FROM invoice WHERE status = 'draft' LIMIT 1`)).rows[0].invoice_id;
    await rejects(app.query(`UPDATE invoice SET status = 'posted' WHERE invoice_id = $1`, [d]), /Invalid status transition/);
  });
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const p = (await app.query(`SELECT invoice_id FROM invoice WHERE status = 'posted' LIMIT 1`)).rows[0].invoice_id;
    await rejects(app.query(`UPDATE invoice SET total = total + 1, subtotal = subtotal + 1 WHERE invoice_id = $1`, [p]), /locked/);
  });
});

test('segregation of duties in the schema: nobody approves their own claim', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const e = (await app.query(`SELECT expense_id, user_id FROM expense WHERE status = 'submitted' LIMIT 1`)).rows[0];
    await rejects(app.query(`UPDATE expense SET status = 'approved', approved_by = $2, approved_at = now() WHERE expense_id = $1`, [e.expense_id, e.user_id]), /check constraint/);
  });
});

test('one-to-one reconciliation: a bank line cannot have two confirmed matches', async () => {
  await inTx(app, async () => {
    await setCtx(app, ORG1, U1);
    const m = (await app.query(`SELECT bank_txn_id FROM reconciliation_match WHERE status = 'confirmed' LIMIT 1`)).rows[0];
    const e = (await app.query(`SELECT entry_id FROM journal_entry WHERE status = 'posted' ORDER BY entry_id DESC LIMIT 1`)).rows[0];
    await rejects(app.query(`INSERT INTO reconciliation_match (org_id, bank_txn_id, entry_id, score, method, status, confirmed_by, confirmed_at)
      VALUES ($1,$2,$3,0.9,'manual','confirmed',$4,now())`, [ORG1, m.bank_txn_id, e.entry_id, U1]), /duplicate key/);
  });
});
