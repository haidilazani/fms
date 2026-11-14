-- 0011  Read models for reporting and the Database Explorer.
--       security_invoker = true: views run with the caller's privileges, so RLS still applies.

CREATE VIEW v_ledger_lines WITH (security_invoker = true) AS
SELECT l.line_id, l.org_id, e.entry_id, e.entry_no, e.entry_date, e.status AS entry_status, e.memo,
       e.source_type, e.source_id, e.reversal_of,
       a.account_id, a.code AS account_code, a.name AS account_name, a.type AS account_type,
       l.description, l.debit, l.credit, l.currency, l.fx_rate, l.base_debit, l.base_credit, l.contact_id
  FROM journal_line l
  JOIN journal_entry e ON e.entry_id = l.entry_id
  JOIN account a ON a.account_id = l.account_id
 WHERE e.status IN ('posted', 'reversed');
COMMENT ON VIEW v_ledger_lines IS 'Posted ledger lines with entry and account details (reversed entries and their reversals both count, so they net to zero)';

CREATE VIEW v_account_balances WITH (security_invoker = true) AS
SELECT a.org_id, a.account_id, a.code, a.name, a.type, a.subtype,
       coalesce(sum(l.base_debit), 0)  AS total_debit,
       coalesce(sum(l.base_credit), 0) AS total_credit,
       CASE WHEN a.type IN ('A', 'X') THEN coalesce(sum(l.base_debit - l.base_credit), 0)
            ELSE coalesce(sum(l.base_credit - l.base_debit), 0) END AS balance
  FROM account a
  LEFT JOIN (journal_line l JOIN journal_entry e ON e.entry_id = l.entry_id AND e.status IN ('posted', 'reversed'))
         ON l.account_id = a.account_id
 GROUP BY a.org_id, a.account_id, a.code, a.name, a.type, a.subtype;
COMMENT ON VIEW v_account_balances IS 'All-time balance per account in base currency (normal-balance sign)';

CREATE VIEW v_open_items WITH (security_invoker = true) AS
SELECT i.org_id, i.invoice_id, i.direction, i.number, i.reference, i.contact_id, c.name AS contact_name,
       i.issue_date, i.due_date, i.currency, i.total, i.amount_paid, (i.total - i.amount_paid) AS balance_due,
       greatest(0, current_date - i.due_date) AS days_overdue
  FROM invoice i JOIN contact c ON c.contact_id = i.contact_id
 WHERE i.status = 'posted' AND i.total > i.amount_paid;
COMMENT ON VIEW v_open_items IS 'Unpaid posted AP bills and AR invoices with days overdue (ageing)';

CREATE VIEW v_ai_decision_log WITH (security_invoker = true) AS
SELECT p.org_id, p.pred_id, p.kind, p.target_type, p.target_id, p.label, p.score, p.outcome, p.final_label,
       m.name AS model_name, m.version AS model_version, p.reviewed_by, p.reviewed_at, p.created_at
  FROM ai_prediction p LEFT JOIN ml_model m ON m.model_id = p.model_id;
COMMENT ON VIEW v_ai_decision_log IS 'AI suggestions with model version and the human outcome (FR-19)';

CREATE VIEW v_app_user_public WITH (security_invoker = true) AS
SELECT user_id, org_id, email, full_name, status, mfa_enabled, last_login_at, created_at FROM app_user;
COMMENT ON VIEW v_app_user_public IS 'Users without credential columns';

GRANT SELECT ON v_ledger_lines, v_account_balances, v_open_items, v_ai_decision_log, v_app_user_public TO fms_app, fms_readonly;
