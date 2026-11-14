-- 0010  Tenant isolation (row-level security), least-privilege grants and authentication functions.
--       FR-21 "role- and attribute-based access control with tenant isolation" — the database half.
--       (Permission checks per action live in the API; the database guarantees tenant isolation
--        and ledger invariants even if the API has a bug.)

-- ---------------------------------------------------------------------------------------------
-- Row-level security on every tenant-scoped table. FORCE makes it apply to the table owner too;
-- only fms_owner (BYPASSRLS, used by SECURITY DEFINER functions) and superusers bypass it.
-- (SELECT fms_ctx_org()) is evaluated once per query (InitPlan), not once per row.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'organization', 'app_user', 'role', 'user_role', 'sod_rule', 'user_session', 'number_sequence',
    'account', 'accounting_period', 'fx_rate', 'tax_code', 'journal_entry', 'journal_line',
    'contact', 'invoice', 'invoice_line', 'document',
    'bank_account', 'bank_import_batch', 'bank_transaction', 'reconciliation_match', 'payment',
    'expense', 'budget', 'budget_line', 'ml_model', 'ai_prediction', 'audit_log',
    'outbox_event', 'idempotency_key', 'webhook_endpoint', 'einvoice_submission'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = (SELECT fms_ctx_org())) WITH CHECK (org_id = (SELECT fms_ctx_org()))', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- fms_app: DML on business tables. Ledger posting happens only through the posting engine
-- functions; the triggers in 0003 reject any other attempt to post or edit posted data.
-- ---------------------------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  app_user, role, user_role, sod_rule, user_session, number_sequence,
  account, accounting_period, fx_rate, tax_code, journal_entry, journal_line,
  contact, invoice, invoice_line, document,
  bank_account, bank_import_batch, bank_transaction, reconciliation_match,
  expense, budget, budget_line, ml_model,
  idempotency_key, webhook_endpoint
TO fms_app;
GRANT SELECT, UPDATE ON organization TO fms_app;
GRANT SELECT, INSERT, UPDATE ON payment, ai_prediction, einvoice_submission TO fms_app;
GRANT SELECT, INSERT ON audit_log, outbox_event TO fms_app;   -- append-only for the application

-- ---------------------------------------------------------------------------------------------
-- fms_readonly: SELECT everywhere except secrets. Column-level grants hide credentials.
-- ---------------------------------------------------------------------------------------------
GRANT SELECT ON
  organization, role, user_role, sod_rule, number_sequence,
  account, accounting_period, fx_rate, tax_code, journal_entry, journal_line,
  contact, invoice, invoice_line, document,
  bank_import_batch, bank_transaction, reconciliation_match, payment,
  expense, budget, budget_line, ml_model, ai_prediction, audit_log,
  outbox_event, idempotency_key, einvoice_submission
TO fms_readonly;
GRANT SELECT (user_id, org_id, email, full_name, mfa_enabled, status, is_service, failed_logins, locked_until, last_login_at, created_at, updated_at)
  ON app_user TO fms_readonly;
GRANT SELECT (session_id, org_id, user_id, mfa_pending, ip, user_agent, created_at, last_seen_at, expires_at, revoked_at)
  ON user_session TO fms_readonly;
GRANT SELECT (bank_account_id, org_id, gl_account_id, bank_name, account_name, account_no_last4, currency, is_active, created_at)
  ON bank_account TO fms_readonly;
GRANT SELECT (webhook_id, org_id, url, events, is_active, created_by, created_at, last_status, last_sent_at)
  ON webhook_endpoint TO fms_readonly;
-- fms_secret: no grants at all.

-- ---------------------------------------------------------------------------------------------
-- Function privileges (default for fms_owner functions is: nobody may execute).
-- ---------------------------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION fms_ctx_org(), fms_ctx_user(), fms_require_ctx() TO fms_app, fms_readonly;
GRANT EXECUTE ON FUNCTION audit_verify(BIGINT, BIGINT), audit_canonical(audit_log), audit_hash(audit_log) TO fms_app, fms_readonly;
GRANT EXECUTE ON FUNCTION next_doc_number(BIGINT, TEXT, TEXT) TO fms_app;
GRANT EXECUTE ON FUNCTION fms_post_entry(DATE, TEXT, TEXT, BIGINT, JSONB, CHAR), fms_post_draft(BIGINT),
                          fms_reverse_entry(BIGINT, DATE, TEXT) TO fms_app;
GRANT EXECUTE ON FUNCTION outbox_claim(INT), outbox_complete(BIGINT, TEXT) TO fms_app;

-- ---------------------------------------------------------------------------------------------
-- Authentication helpers. Before login there is no tenant context, so these narrowly scoped
-- SECURITY DEFINER functions are the only way the API can look up a user or a session.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION auth_find_login(p_email TEXT)
RETURNS TABLE (user_id BIGINT, org_id BIGINT, full_name TEXT, password_hash TEXT, status TEXT,
               mfa_enabled BOOLEAN, mfa_secret_enc TEXT, failed_logins INT, locked_until TIMESTAMPTZ, is_service BOOLEAN)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.user_id, u.org_id, u.full_name, u.password_hash, u.status, u.mfa_enabled, u.mfa_secret_enc,
         u.failed_logins, u.locked_until, u.is_service
    FROM app_user u WHERE u.email = p_email::citext
$$;

-- Records a failed attempt (locks the account for 15 minutes after 5 failures) and audits it.
CREATE FUNCTION auth_record_failure(p_user_id BIGINT, p_ip TEXT, p_user_agent TEXT, p_reason TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_org BIGINT; v_fails INT;
BEGIN
  UPDATE app_user SET failed_logins = failed_logins + 1,
         locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
   WHERE user_id = p_user_id RETURNING org_id, failed_logins INTO v_org, v_fails;
  IF FOUND THEN
    INSERT INTO audit_log (org_id, user_id, action, entity, entity_id, after, ip, user_agent)
    VALUES (v_org, p_user_id, 'auth.login_failed', 'app_user', p_user_id::TEXT,
            jsonb_build_object('reason', p_reason, 'failed_logins', v_fails, 'locked', v_fails >= 5), p_ip, p_user_agent);
  END IF;
END $$;

CREATE FUNCTION auth_record_success(p_user_id BIGINT) RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE app_user SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE user_id = p_user_id
$$;

-- Resolves a session token hash to the user, tenant and effective RBAC grants (one round trip per request).
CREATE FUNCTION auth_session_get(p_token_hash TEXT)
RETURNS TABLE (session_id UUID, user_id BIGINT, org_id BIGINT, mfa_pending BOOLEAN, expires_at TIMESTAMPTZ,
               email TEXT, full_name TEXT, mfa_enabled BOOLEAN, org_name TEXT, base_currency TEXT, timezone TEXT, roles JSONB)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.session_id, u.user_id, u.org_id, s.mfa_pending, s.expires_at, u.email::TEXT, u.full_name, u.mfa_enabled,
         o.name, o.base_currency::TEXT, o.timezone,
         coalesce((SELECT jsonb_agg(jsonb_build_object('role_id', r.role_id, 'name', r.name, 'display_name', r.display_name,
                                                      'permissions', r.permissions, 'limits', r.limits) ORDER BY r.name)
                     FROM user_role ur JOIN role r ON r.role_id = ur.role_id WHERE ur.user_id = u.user_id), '[]'::jsonb)
    FROM user_session s
    JOIN app_user u ON u.user_id = s.user_id
    JOIN organization o ON o.org_id = u.org_id
   WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
     AND u.status = 'active' AND NOT u.is_service
$$;

CREATE FUNCTION auth_session_touch(p_session_id UUID) RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE user_session SET last_seen_at = now() WHERE session_id = p_session_id AND last_seen_at < now() - interval '1 minute'
$$;

-- Service identities used by background jobs (bootstrap training, outbox dispatch).
CREATE FUNCTION auth_service_users()
RETURNS TABLE (org_id BIGINT, user_id BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT org_id, min(user_id) FROM app_user WHERE is_service GROUP BY org_id
$$;

GRANT EXECUTE ON FUNCTION auth_find_login(TEXT), auth_record_failure(BIGINT, TEXT, TEXT, TEXT), auth_record_success(BIGINT),
                          auth_session_get(TEXT), auth_session_touch(UUID), auth_service_users() TO fms_app;
