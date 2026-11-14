-- 0003  Accounting core: chart of accounts, periods, FX, tax codes, journals and the posting engine.
--       Implements FR-01..FR-05 and the invariants of thesis Table 5.3 / Appendix B:
--         * money is NUMERIC(19,4) + ISO-4217 currency, never floating point
--         * a posted entry balances (deferred constraint trigger, checked at COMMIT)
--         * posted entries are immutable; corrections only by reversal (SECURITY DEFINER function)
--         * postings respect accounting-period status (open / soft-closed / hard-closed)

CREATE TABLE account (
  account_id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id             BIGINT NOT NULL REFERENCES organization(org_id),
  parent_id          BIGINT,
  code               TEXT NOT NULL,
  name               TEXT NOT NULL,
  type               CHAR(1) NOT NULL CHECK (type IN ('A', 'L', 'E', 'R', 'X')),  -- asset, liability, equity, revenue, expense
  subtype            TEXT,  -- bank, cash, ar_control, ap_control, tax_output, claims_payable, retained_earnings, fixed_asset, bank_fees ...
  cash_flow_category TEXT NOT NULL DEFAULT 'operating' CHECK (cash_flow_category IN ('cash', 'operating', 'investing', 'financing')),
  is_postable        BOOLEAN NOT NULL DEFAULT true,   -- header accounts group children and cannot be posted to
  is_active          BOOLEAN NOT NULL DEFAULT true,
  description        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, code),
  UNIQUE (account_id, org_id),
  FOREIGN KEY (parent_id, org_id) REFERENCES account(account_id, org_id)
);
CREATE INDEX account_parent_idx ON account (parent_id);

CREATE TABLE accounting_period (
  period_id  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id     BIGINT NOT NULL REFERENCES organization(org_id),
  name       TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date   DATE NOT NULL,
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'hard_closed')),
  closed_by  BIGINT,
  closed_at  TIMESTAMPTZ,
  CHECK (end_date >= start_date),
  UNIQUE (org_id, name),
  UNIQUE (period_id, org_id),
  FOREIGN KEY (closed_by, org_id) REFERENCES app_user(user_id, org_id),
  EXCLUDE USING gist (org_id WITH =, daterange(start_date, end_date, '[]') WITH &&)
);

CREATE TABLE fx_rate (
  org_id    BIGINT NOT NULL REFERENCES organization(org_id),
  currency  CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_date DATE NOT NULL,
  rate      NUMERIC(19,8) NOT NULL CHECK (rate > 0),   -- base-currency units per 1 unit of currency
  source    TEXT NOT NULL DEFAULT 'manual',
  PRIMARY KEY (org_id, currency, rate_date)
);

CREATE TABLE tax_code (
  tax_code_id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id            BIGINT NOT NULL REFERENCES organization(org_id),
  code              TEXT NOT NULL,
  name              TEXT NOT NULL,
  rate              NUMERIC(7,4) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  jurisdiction      CHAR(2) NOT NULL DEFAULT 'MY',
  applies_to        TEXT NOT NULL CHECK (applies_to IN ('sales', 'purchases', 'both')),
  einvoice_tax_type TEXT NOT NULL DEFAULT '06',   -- MyInvois tax type: 01 sales tax, 02 service tax, E exempt, 06 not applicable
  account_id        BIGINT,                       -- GL account receiving the tax amount
  is_active         BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (org_id, code),
  UNIQUE (tax_code_id, org_id),
  FOREIGN KEY (account_id, org_id) REFERENCES account(account_id, org_id)
);

CREATE TABLE journal_entry (
  entry_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      BIGINT NOT NULL REFERENCES organization(org_id),
  entry_no    TEXT,
  entry_date  DATE NOT NULL,
  memo        TEXT,
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  source_type TEXT NOT NULL DEFAULT 'manual',   -- manual, ap_bill, ar_invoice, payment, bank, expense, reimbursement, reversal, opening, adjustment
  source_id   BIGINT,
  reversal_of BIGINT,
  reversed_by BIGINT,
  currency    CHAR(3) NOT NULL,
  total       NUMERIC(19,4) NOT NULL DEFAULT 0,
  created_by  BIGINT,
  posted_by   BIGINT,
  posted_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (entry_id, org_id),
  UNIQUE (org_id, entry_no),
  FOREIGN KEY (reversal_of, org_id) REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (reversed_by, org_id) REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (created_by, org_id)  REFERENCES app_user(user_id, org_id),
  FOREIGN KEY (posted_by, org_id)   REFERENCES app_user(user_id, org_id),
  CHECK (status = 'draft' OR (entry_no IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL))
);
CREATE INDEX journal_entry_date_idx   ON journal_entry (org_id, entry_date);
CREATE INDEX journal_entry_source_idx ON journal_entry (org_id, source_type, source_id);

CREATE TABLE journal_line (
  line_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      BIGINT NOT NULL,
  entry_id    BIGINT NOT NULL,
  line_no     INT NOT NULL,
  account_id  BIGINT NOT NULL,
  description TEXT,
  debit       NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (debit  >= 0),
  credit      NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  currency    CHAR(3) NOT NULL,
  fx_rate     NUMERIC(19,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  base_debit  NUMERIC(19,4) GENERATED ALWAYS AS (round(debit  * fx_rate, 4)) STORED,
  base_credit NUMERIC(19,4) GENERATED ALWAYS AS (round(credit * fx_rate, 4)) STORED,
  contact_id  BIGINT,
  tax_code_id BIGINT,
  CHECK ((debit = 0) <> (credit = 0)),            -- exactly one side per line (Appendix B)
  UNIQUE (entry_id, line_no),
  FOREIGN KEY (entry_id, org_id)    REFERENCES journal_entry(entry_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, org_id)  REFERENCES account(account_id, org_id),
  FOREIGN KEY (tax_code_id, org_id) REFERENCES tax_code(tax_code_id, org_id)
);
CREATE INDEX journal_line_account_idx ON journal_line (org_id, account_id);
CREATE INDEX journal_line_entry_idx   ON journal_line (entry_id);

-- =============================================================================================
-- Ledger rules enforced by triggers (independent of application code)
-- =============================================================================================

-- (1) Only the posting engine (functions owned by fms_owner) can move an entry out of draft,
--     and posted entries are immutable except for the posted -> reversed flag set by fms_reverse_entry().
CREATE FUNCTION trg_journal_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' AND current_user <> 'fms_owner' THEN
      RAISE EXCEPTION 'Journal entries are created as drafts; posting is done by the posting engine' USING ERRCODE = 'FM409';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Posted journal entry % is immutable; post a reversal instead', OLD.entry_no USING ERRCODE = 'FM409';
    END IF;
    RETURN OLD;
  END IF;
  -- UPDATE
  IF OLD.status IN ('posted', 'reversed') THEN
    IF current_user = 'fms_owner' AND OLD.status = 'posted' AND NEW.status = 'reversed' AND NEW.reversed_by IS NOT NULL
       AND (to_jsonb(NEW) - 'status' - 'reversed_by') = (to_jsonb(OLD) - 'status' - 'reversed_by') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Posted journal entry % is immutable; post a reversal instead', OLD.entry_no USING ERRCODE = 'FM409';
  END IF;
  IF NEW.status <> 'draft' AND current_user <> 'fms_owner' THEN
    RAISE EXCEPTION 'Only the posting engine can post journal entries' USING ERRCODE = 'FM409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entry_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION trg_journal_entry_guard();

-- (2) Lines can only be added/changed/removed while their entry is a draft.
CREATE FUNCTION trg_journal_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO st FROM journal_entry WHERE entry_id = OLD.entry_id;
    IF st IS NOT NULL AND st <> 'draft' THEN
      RAISE EXCEPTION 'Lines of posted entry % cannot be changed', OLD.entry_id USING ERRCODE = 'FM409';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  END IF;
  SELECT status INTO st FROM journal_entry WHERE entry_id = NEW.entry_id;
  IF st IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Lines can only be added to draft entries' USING ERRCODE = 'FM409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_line_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION trg_journal_line_guard();

-- (3) Balanced-entry invariant, checked at COMMIT (deferred constraint trigger, Appendix B).
CREATE FUNCTION trg_assert_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d NUMERIC; c NUMERIC; n INT; st TEXT;
BEGIN
  SELECT status INTO st FROM journal_entry WHERE entry_id = NEW.entry_id;
  IF st IN ('posted', 'reversed') THEN
    SELECT coalesce(sum(base_debit), 0), coalesce(sum(base_credit), 0), count(*)
      INTO d, c, n FROM journal_line WHERE entry_id = NEW.entry_id;
    IF n < 2 THEN
      RAISE EXCEPTION 'Entry % must have at least two lines', NEW.entry_id USING ERRCODE = 'FM422';
    END IF;
    IF d <> c THEN
      RAISE EXCEPTION 'Entry % is unbalanced: debit % <> credit %', NEW.entry_id, d, c USING ERRCODE = 'FM422';
    END IF;
    IF d = 0 THEN
      RAISE EXCEPTION 'Entry % has zero value', NEW.entry_id USING ERRCODE = 'FM422';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entry_balanced AFTER INSERT OR UPDATE ON journal_entry
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_assert_entry_balanced();
CREATE CONSTRAINT TRIGGER journal_line_balanced AFTER INSERT OR UPDATE ON journal_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_assert_entry_balanced();

-- (4) Period control: no posting outside a period, never into a hard-closed one,
--     into a soft-closed one only when the API has set fms.period_override (permission gl.period.override).
CREATE FUNCTION trg_journal_entry_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD;
BEGIN
  IF NEW.status = 'posted' AND (TG_OP = 'INSERT' OR OLD.status = 'draft') THEN
    SELECT name, status INTO p FROM accounting_period
     WHERE org_id = NEW.org_id AND NEW.entry_date BETWEEN start_date AND end_date;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No accounting period covers %', NEW.entry_date USING ERRCODE = 'FM409';
    END IF;
    IF p.status = 'hard_closed' THEN
      RAISE EXCEPTION 'Period % is hard-closed', p.name USING ERRCODE = 'FM409';
    END IF;
    IF p.status = 'soft_closed' AND coalesce(current_setting('fms.period_override', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Period % is soft-closed; posting requires the period-override permission', p.name USING ERRCODE = 'FM409';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entry_period BEFORE INSERT OR UPDATE OF status ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION trg_journal_entry_period();

-- (5) Period life-cycle: open <-> soft_closed -> hard_closed (terminal).
CREATE FUNCTION trg_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'hard_closed' OR EXISTS (SELECT 1 FROM journal_entry WHERE org_id = OLD.org_id
         AND status <> 'draft' AND entry_date BETWEEN OLD.start_date AND OLD.end_date) THEN
      RAISE EXCEPTION 'Period % has postings and cannot be deleted', OLD.name USING ERRCODE = 'FM409';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'hard_closed' THEN
    RAISE EXCEPTION 'Period % is hard-closed and cannot be changed', OLD.name USING ERRCODE = 'FM409';
  END IF;
  IF (NEW.start_date, NEW.end_date) IS DISTINCT FROM (OLD.start_date, OLD.end_date) AND EXISTS (
       SELECT 1 FROM journal_entry WHERE org_id = OLD.org_id AND status <> 'draft'
          AND entry_date BETWEEN OLD.start_date AND OLD.end_date) THEN
    RAISE EXCEPTION 'Dates of period % cannot change once it has postings', OLD.name USING ERRCODE = 'FM409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER accounting_period_guard BEFORE UPDATE OR DELETE ON accounting_period
  FOR EACH ROW EXECUTE FUNCTION trg_period_guard();

-- (6) Accounts with postings keep their type and stay postable.
CREATE FUNCTION trg_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.type <> OLD.type OR (OLD.is_postable AND NOT NEW.is_postable))
     AND EXISTS (SELECT 1 FROM journal_line WHERE account_id = OLD.account_id) THEN
    RAISE EXCEPTION 'Account % has postings: its type cannot change and it must stay postable', OLD.code USING ERRCODE = 'FM409';
  END IF;
  IF NEW.parent_id = NEW.account_id THEN
    RAISE EXCEPTION 'An account cannot be its own parent' USING ERRCODE = 'FM422';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_guard BEFORE UPDATE ON account FOR EACH ROW EXECUTE FUNCTION trg_account_guard();

-- =============================================================================================
-- Posting engine (shared kernel). SECURITY DEFINER: the only code path able to post or reverse.
-- Tenant and user come from the signed context, never from parameters.
-- =============================================================================================
CREATE FUNCTION fms__finalize_entry(p_entry_id BIGINT) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_org  BIGINT := fms_require_ctx();
  v_user BIGINT := fms_ctx_user();
  v_status TEXT; bad RECORD; v_d NUMERIC; v_c NUMERIC; v_n INT;
BEGIN
  SELECT status INTO v_status FROM journal_entry WHERE entry_id = p_entry_id AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % not found', p_entry_id USING ERRCODE = 'FM404';
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'Journal entry % is already %', p_entry_id, v_status USING ERRCODE = 'FM409';
  END IF;
  SELECT a.code, a.name INTO bad FROM journal_line l JOIN account a ON a.account_id = l.account_id
   WHERE l.entry_id = p_entry_id AND (NOT a.is_postable OR NOT a.is_active) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Account % % is a header or inactive account and cannot be posted to', bad.code, bad.name USING ERRCODE = 'FM422';
  END IF;
  SELECT coalesce(sum(base_debit), 0), coalesce(sum(base_credit), 0), count(*)
    INTO v_d, v_c, v_n FROM journal_line WHERE entry_id = p_entry_id;
  IF v_n < 2 THEN
    RAISE EXCEPTION 'A journal entry needs at least two lines' USING ERRCODE = 'FM422';
  END IF;
  IF v_d <> v_c THEN
    RAISE EXCEPTION 'Entry is unbalanced: debits % <> credits %', v_d, v_c USING ERRCODE = 'FM422';
  END IF;
  IF v_d = 0 THEN
    RAISE EXCEPTION 'A journal entry cannot have zero value' USING ERRCODE = 'FM422';
  END IF;
  UPDATE journal_entry
     SET status = 'posted', entry_no = next_doc_number(v_org, 'JE', 'JE-'), total = v_d,
         posted_by = v_user, posted_at = now()
   WHERE entry_id = p_entry_id;
END $$;

-- Create and post an entry in one call. p_lines: [{account_id, debit, credit, description, currency, fx_rate, contact_id, tax_code_id}]
CREATE FUNCTION fms_post_entry(p_entry_date DATE, p_memo TEXT, p_source_type TEXT, p_source_id BIGINT,
                               p_lines JSONB, p_currency CHAR(3) DEFAULT NULL)
RETURNS BIGINT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_org  BIGINT := fms_require_ctx();
  v_user BIGINT := fms_ctx_user();
  v_base CHAR(3); v_entry BIGINT; v_line JSONB; v_i INT := 0;
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) < 2 THEN
    RAISE EXCEPTION 'A journal entry needs at least two lines' USING ERRCODE = 'FM422';
  END IF;
  SELECT base_currency INTO v_base FROM organization WHERE org_id = v_org;
  INSERT INTO journal_entry (org_id, entry_date, memo, status, source_type, source_id, currency, created_by)
  VALUES (v_org, p_entry_date, p_memo, 'draft', coalesce(p_source_type, 'manual'), p_source_id, coalesce(p_currency, v_base), v_user)
  RETURNING entry_id INTO v_entry;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    v_i := v_i + 1;
    INSERT INTO journal_line (org_id, entry_id, line_no, account_id, description, debit, credit, currency, fx_rate, contact_id, tax_code_id)
    VALUES (v_org, v_entry, v_i, (v_line->>'account_id')::BIGINT, v_line->>'description',
            coalesce((v_line->>'debit')::NUMERIC, 0), coalesce((v_line->>'credit')::NUMERIC, 0),
            coalesce(v_line->>'currency', p_currency, v_base), coalesce((v_line->>'fx_rate')::NUMERIC, 1),
            (v_line->>'contact_id')::BIGINT, (v_line->>'tax_code_id')::BIGINT);
  END LOOP;
  PERFORM fms__finalize_entry(v_entry);
  RETURN v_entry;
END $$;

-- Post a draft created through the API (manual journals).
CREATE FUNCTION fms_post_draft(p_entry_id BIGINT) RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM fms__finalize_entry(p_entry_id);
  RETURN p_entry_id;
END $$;

-- Reverse a posted entry: creates the mirror entry (debits <-> credits) and flags the original.
CREATE FUNCTION fms_reverse_entry(p_entry_id BIGINT, p_date DATE DEFAULT NULL, p_memo TEXT DEFAULT NULL)
RETURNS BIGINT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_org  BIGINT := fms_require_ctx();
  v_user BIGINT := fms_ctx_user();
  e journal_entry; v_new BIGINT;
BEGIN
  SELECT * INTO e FROM journal_entry WHERE entry_id = p_entry_id AND org_id = v_org FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Journal entry % not found', p_entry_id USING ERRCODE = 'FM404';
  END IF;
  IF e.status <> 'posted' THEN
    RAISE EXCEPTION 'Only posted entries can be reversed (entry % is %)', coalesce(e.entry_no, e.entry_id::TEXT), e.status USING ERRCODE = 'FM409';
  END IF;
  IF e.reversal_of IS NOT NULL THEN
    RAISE EXCEPTION 'Entry % is itself a reversal and cannot be reversed', e.entry_no USING ERRCODE = 'FM409';
  END IF;
  INSERT INTO journal_entry (org_id, entry_date, memo, status, source_type, source_id, reversal_of, currency, created_by)
  VALUES (v_org, coalesce(p_date, e.entry_date), coalesce(p_memo, 'Reversal of ' || e.entry_no), 'draft',
          'reversal', e.entry_id, e.entry_id, e.currency, v_user)
  RETURNING entry_id INTO v_new;
  INSERT INTO journal_line (org_id, entry_id, line_no, account_id, description, debit, credit, currency, fx_rate, contact_id, tax_code_id)
  SELECT org_id, v_new, line_no, account_id, description, credit, debit, currency, fx_rate, contact_id, tax_code_id
    FROM journal_line WHERE entry_id = e.entry_id ORDER BY line_no;
  PERFORM fms__finalize_entry(v_new);
  UPDATE journal_entry SET status = 'reversed', reversed_by = v_new WHERE entry_id = e.entry_id;
  RETURN v_new;
END $$;
