-- 0006  Expense claims (FR-16) and budgeting (FR-15).

CREATE TABLE expense (
  expense_id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id                 BIGINT NOT NULL REFERENCES organization(org_id),
  user_id                BIGINT NOT NULL,            -- claimant
  account_id             BIGINT,
  merchant               TEXT NOT NULL,
  description            TEXT,
  expense_date           DATE NOT NULL,
  amount                 NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  currency               CHAR(3) NOT NULL DEFAULT 'MYR',
  status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'reimbursed')),
  policy_flags           JSONB NOT NULL DEFAULT '[]'::jsonb,
  submitted_at           TIMESTAMPTZ,
  approved_by            BIGINT,
  approved_at            TIMESTAMPTZ,
  rejected_by            BIGINT,
  rejected_at            TIMESTAMPTZ,
  reject_reason          TEXT,
  entry_id               BIGINT,
  reimbursement_entry_id BIGINT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (expense_id, org_id),
  FOREIGN KEY (user_id, org_id)                REFERENCES app_user(user_id, org_id),
  FOREIGN KEY (account_id, org_id)             REFERENCES account(account_id, org_id),
  FOREIGN KEY (approved_by, org_id)            REFERENCES app_user(user_id, org_id),
  FOREIGN KEY (entry_id, org_id)               REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (reimbursement_entry_id, org_id) REFERENCES journal_entry(entry_id, org_id),
  CHECK (approved_by IS NULL OR approved_by <> user_id)          -- SoD: nobody approves their own claim
);
CREATE INDEX expense_org_status_idx ON expense (org_id, status);
CREATE INDEX expense_user_idx ON expense (user_id);

CREATE FUNCTION trg_expense_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed CONSTANT JSONB := '{"draft":["submitted"],"submitted":["approved","rejected","draft"],"rejected":["draft"],"approved":["reimbursed"],"reimbursed":[]}';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Only draft claims can be deleted' USING ERRCODE = 'FM409';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.status <> OLD.status AND NOT (allowed -> OLD.status) ? NEW.status THEN
    RAISE EXCEPTION 'Invalid claim transition % -> %', OLD.status, NEW.status USING ERRCODE = 'FM409';
  END IF;
  IF OLD.status NOT IN ('draft', 'rejected') AND (NEW.amount, NEW.expense_date, NEW.user_id) IS DISTINCT FROM (OLD.amount, OLD.expense_date, OLD.user_id) THEN
    RAISE EXCEPTION 'Submitted claims cannot be edited' USING ERRCODE = 'FM409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expense_guard BEFORE UPDATE OR DELETE ON expense FOR EACH ROW EXECUTE FUNCTION trg_expense_guard();

ALTER TABLE payment  ADD FOREIGN KEY (expense_id, org_id) REFERENCES expense(expense_id, org_id);
ALTER TABLE document ADD FOREIGN KEY (expense_id, org_id) REFERENCES expense(expense_id, org_id) ON DELETE SET NULL (expense_id);

CREATE TABLE budget (
  budget_id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      BIGINT NOT NULL REFERENCES organization(org_id),
  name        TEXT NOT NULL,
  fiscal_year INT NOT NULL CHECK (fiscal_year BETWEEN 2000 AND 2100),
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, name, fiscal_year),
  UNIQUE (budget_id, org_id),
  FOREIGN KEY (created_by, org_id) REFERENCES app_user(user_id, org_id)
);

CREATE TABLE budget_line (
  line_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id     BIGINT NOT NULL,
  budget_id  BIGINT NOT NULL,
  account_id BIGINT NOT NULL,
  period     SMALLINT NOT NULL CHECK (period BETWEEN 1 AND 12),   -- month number within the fiscal year
  amount     NUMERIC(19,4) NOT NULL DEFAULT 0,
  UNIQUE (budget_id, account_id, period),
  FOREIGN KEY (budget_id, org_id)  REFERENCES budget(budget_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, org_id) REFERENCES account(account_id, org_id)
);
