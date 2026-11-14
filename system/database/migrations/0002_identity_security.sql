-- 0002  Tenants, identity, RBAC catalogue, sessions and the signed tenant context
--       ERD group "Identity & security" (organization, app_user, role, user_role) + supporting tables.

CREATE TABLE fms_secret (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
COMMENT ON TABLE fms_secret IS 'Server-side secrets (HMAC key of the tenant context). Only fms_owner can read it.';

-- ---------------------------------------------------------------------------------------------
-- Signed tenant context.
-- At the start of every transaction the API sets (transaction-local):
--     app.org_id, app.user_id, app.ctx_sig = HMAC-SHA256(secret, '<org_id>:<user_id>')
-- Every RLS policy compares org_id with fms_ctx_org(), which returns NULL unless the signature
-- verifies. Arbitrary SQL (e.g. the read-only SQL console, or an injection bug) therefore cannot
-- switch tenants by calling set_config('app.org_id', ...).
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION fms__ctx_valid() RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_org  TEXT := current_setting('app.org_id', true);
  v_user TEXT := current_setting('app.user_id', true);
  v_sig  TEXT := current_setting('app.ctx_sig', true);
  v_key  TEXT;
BEGIN
  IF coalesce(v_org, '') = '' OR coalesce(v_user, '') = '' OR coalesce(v_sig, '') = '' THEN
    RETURN false;
  END IF;
  SELECT value INTO v_key FROM fms_secret WHERE name = 'rls';
  RETURN v_key IS NOT NULL AND encode(hmac(v_org || ':' || v_user, v_key, 'sha256'), 'hex') = v_sig;
END $$;

CREATE FUNCTION fms_ctx_org() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN fms__ctx_valid() THEN current_setting('app.org_id', true)::BIGINT END
$$;
COMMENT ON FUNCTION fms_ctx_org() IS 'Tenant of the current transaction, or NULL when the context signature is missing/invalid';

CREATE FUNCTION fms_ctx_user() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN fms__ctx_valid() THEN current_setting('app.user_id', true)::BIGINT END
$$;

-- Raises unless a valid context is present; returns the org id.
CREATE FUNCTION fms_require_ctx() RETURNS BIGINT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v BIGINT := fms_ctx_org();
BEGIN
  IF v IS NULL THEN
    RAISE EXCEPTION 'No valid tenant context for this transaction' USING ERRCODE = 'FM403';
  END IF;
  RETURN v;
END $$;

-- ---------------------------------------------------------------------------------------------
CREATE TABLE organization (
  org_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name              TEXT NOT NULL,
  legal_name        TEXT,
  base_currency     CHAR(3) NOT NULL DEFAULT 'MYR' CHECK (base_currency ~ '^[A-Z]{3}$'),
  tax_id            TEXT,                         -- TIN issued by LHDN
  brn               TEXT,                         -- SSM business registration number
  sst_no            TEXT,
  msic_code         TEXT,
  country           CHAR(2) NOT NULL DEFAULT 'MY',
  timezone          TEXT NOT NULL DEFAULT 'Asia/Kuala_Lumpur',
  address           JSONB NOT NULL DEFAULT '{}'::jsonb,
  email             TEXT,
  phone             TEXT,
  fiscal_year_start SMALLINT NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  settings          JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE organization IS 'Tenant. Every tenant-scoped table carries org_id and is protected by row-level security';

CREATE TABLE app_user (
  user_id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id         BIGINT NOT NULL REFERENCES organization(org_id),
  email          CITEXT NOT NULL UNIQUE,
  full_name      TEXT NOT NULL,
  password_hash  TEXT NOT NULL,                   -- scrypt$N$r$p$salt$hash
  mfa_enabled    BOOLEAN NOT NULL DEFAULT false,
  mfa_secret_enc TEXT,                            -- TOTP secret, AES-256-GCM encrypted (field-level encryption)
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'anonymised')),
  is_service     BOOLEAN NOT NULL DEFAULT false,  -- non-interactive identity for automated actions
  failed_logins  INT NOT NULL DEFAULT 0,
  locked_until   TIMESTAMPTZ,
  last_login_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, org_id)
);
CREATE INDEX app_user_org_idx ON app_user (org_id);

CREATE TABLE role (
  role_id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       BIGINT NOT NULL REFERENCES organization(org_id),
  name         TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]*$'),
  display_name TEXT NOT NULL,
  description  TEXT,
  permissions  JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(permissions) = 'array'),
  limits       JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(limits) = 'object'),
  is_system    BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, name),
  UNIQUE (role_id, org_id)
);
COMMENT ON COLUMN role.permissions IS 'RBAC: array of permission keys, e.g. ["ap.bill.approve","report.read"]';
COMMENT ON COLUMN role.limits IS 'ABAC: maximum amount (base currency) per permission, e.g. {"ap.bill.approve": 50000}';

CREATE TABLE user_role (
  user_id             BIGINT NOT NULL,
  role_id             BIGINT NOT NULL,
  org_id              BIGINT NOT NULL REFERENCES organization(org_id),
  granted_by          BIGINT,
  granted_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  sod_override_reason TEXT,
  PRIMARY KEY (user_id, role_id),
  FOREIGN KEY (user_id, org_id) REFERENCES app_user(user_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (role_id, org_id) REFERENCES role(role_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (granted_by, org_id) REFERENCES app_user(user_id, org_id)
);

CREATE TABLE sod_rule (
  rule_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      BIGINT NOT NULL REFERENCES organization(org_id),
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('dynamic', 'static')),
  config      JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled     BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (org_id, code)
);
COMMENT ON TABLE sod_rule IS 'Segregation-of-duties rules. dynamic = checked per transaction (maker/checker); static = conflicting permission pairs checked at role assignment';

CREATE TABLE user_session (
  session_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       BIGINT NOT NULL,
  user_id      BIGINT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,              -- SHA-256 of the cookie token; the token itself is never stored
  mfa_pending  BOOLEAN NOT NULL DEFAULT false,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ,
  FOREIGN KEY (user_id, org_id) REFERENCES app_user(user_id, org_id) ON DELETE CASCADE
);
CREATE INDEX user_session_user_idx ON user_session (user_id);

-- Gap-free document numbering per tenant (JE-000001, INV-000001, BILL-000001 ...)
CREATE TABLE number_sequence (
  org_id     BIGINT NOT NULL REFERENCES organization(org_id),
  key        TEXT NOT NULL,
  prefix     TEXT NOT NULL,
  next_value BIGINT NOT NULL DEFAULT 1 CHECK (next_value > 0),
  padding    SMALLINT NOT NULL DEFAULT 6,
  PRIMARY KEY (org_id, key)
);

CREATE FUNCTION next_doc_number(p_org BIGINT, p_key TEXT, p_prefix TEXT DEFAULT NULL) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE v_prefix TEXT; v_val BIGINT; v_pad SMALLINT;
BEGIN
  INSERT INTO number_sequence AS s (org_id, key, prefix, next_value)
  VALUES (p_org, p_key, coalesce(p_prefix, p_key || '-'), 2)
  ON CONFLICT (org_id, key) DO UPDATE SET next_value = s.next_value + 1
  RETURNING s.prefix, s.next_value - 1, s.padding INTO v_prefix, v_val, v_pad;
  RETURN v_prefix || lpad(v_val::TEXT, v_pad, '0');
END $$;

CREATE FUNCTION trg_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER app_user_touch BEFORE UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION trg_touch_updated_at();
