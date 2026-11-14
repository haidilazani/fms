-- 0005  Banking and reconciliation (FR-10, FR-11) and payments.

CREATE TABLE bank_account (
  bank_account_id  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id           BIGINT NOT NULL REFERENCES organization(org_id),
  gl_account_id    BIGINT NOT NULL,
  bank_name        TEXT NOT NULL,
  account_name     TEXT NOT NULL,
  account_no_enc   TEXT NOT NULL,     -- AES-256-GCM ciphertext (field-level encryption, NFR-06)
  account_no_last4 TEXT NOT NULL,
  currency         CHAR(3) NOT NULL DEFAULT 'MYR',
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (bank_account_id, org_id),
  UNIQUE (org_id, gl_account_id),
  FOREIGN KEY (gl_account_id, org_id) REFERENCES account(account_id, org_id)
);

CREATE TABLE bank_import_batch (
  batch_id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id          BIGINT NOT NULL REFERENCES organization(org_id),
  bank_account_id BIGINT NOT NULL,
  filename        TEXT NOT NULL,
  format          TEXT NOT NULL CHECK (format IN ('csv', 'ofx', 'camt053', 'seed')),
  rows_imported   INT NOT NULL DEFAULT 0,
  rows_skipped    INT NOT NULL DEFAULT 0,
  imported_by     BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (batch_id, org_id),
  FOREIGN KEY (bank_account_id, org_id) REFERENCES bank_account(bank_account_id, org_id),
  FOREIGN KEY (imported_by, org_id)     REFERENCES app_user(user_id, org_id)
);

CREATE TABLE bank_transaction (
  bank_txn_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id          BIGINT NOT NULL REFERENCES organization(org_id),
  bank_account_id BIGINT NOT NULL,
  batch_id        BIGINT,
  txn_date        DATE NOT NULL,
  amount          NUMERIC(19,4) NOT NULL CHECK (amount <> 0),   -- positive = money in, negative = money out
  description     TEXT NOT NULL,
  reference       TEXT,
  status          TEXT NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'proposed', 'reconciled', 'excluded')),
  fingerprint     TEXT NOT NULL,      -- de-duplication key for repeated imports
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (bank_txn_id, org_id),
  UNIQUE (org_id, bank_account_id, fingerprint),
  FOREIGN KEY (bank_account_id, org_id) REFERENCES bank_account(bank_account_id, org_id),
  FOREIGN KEY (batch_id, org_id)        REFERENCES bank_import_batch(batch_id, org_id)
);
CREATE INDEX bank_txn_status_idx ON bank_transaction (org_id, bank_account_id, status, txn_date);

CREATE TABLE reconciliation_match (
  match_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id              BIGINT NOT NULL REFERENCES organization(org_id),
  bank_txn_id         BIGINT NOT NULL,
  entry_id            BIGINT NOT NULL,
  score               NUMERIC(6,4) NOT NULL CHECK (score BETWEEN 0 AND 1),
  method              TEXT NOT NULL CHECK (method IN ('rule', 'ml', 'manual')),
  components          JSONB NOT NULL DEFAULT '{}'::jsonb,   -- amount/date/description sub-scores
  status              TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'confirmed', 'rejected')),
  proposed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_by        BIGINT,
  confirmed_at        TIMESTAMPTZ,
  adjustment_entry_id BIGINT,         -- bank-fee adjustment posted on confirmation
  UNIQUE (match_id, org_id),
  FOREIGN KEY (bank_txn_id, org_id)         REFERENCES bank_transaction(bank_txn_id, org_id),
  FOREIGN KEY (entry_id, org_id)            REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (adjustment_entry_id, org_id) REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (confirmed_by, org_id)        REFERENCES app_user(user_id, org_id),
  CHECK (status <> 'confirmed' OR (confirmed_by IS NOT NULL AND confirmed_at IS NOT NULL))
);
-- One-to-one: a bank line and a ledger entry can each be in at most one confirmed match.
CREATE UNIQUE INDEX recon_one_bank_line   ON reconciliation_match (bank_txn_id) WHERE status = 'confirmed';
CREATE UNIQUE INDEX recon_one_ledger_item ON reconciliation_match (entry_id)    WHERE status = 'confirmed';
CREATE INDEX recon_status_idx ON reconciliation_match (org_id, status);

CREATE TABLE payment (
  payment_id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id          BIGINT NOT NULL REFERENCES organization(org_id),
  invoice_id      BIGINT,
  expense_id      BIGINT,
  bank_account_id BIGINT NOT NULL,
  bank_txn_id     BIGINT,
  direction       TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  amount          NUMERIC(19,4) NOT NULL CHECK (amount > 0),
  paid_date       DATE NOT NULL,
  method          TEXT NOT NULL DEFAULT 'bank_transfer' CHECK (method IN ('bank_transfer', 'duitnow', 'fpx', 'giro', 'cheque', 'cash', 'card')),
  reference       TEXT,
  entry_id        BIGINT,
  status          TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'void')),
  created_by      BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (payment_id, org_id),
  CHECK ((invoice_id IS NOT NULL) <> (expense_id IS NOT NULL)),
  FOREIGN KEY (invoice_id, org_id)      REFERENCES invoice(invoice_id, org_id),
  FOREIGN KEY (bank_account_id, org_id) REFERENCES bank_account(bank_account_id, org_id),
  FOREIGN KEY (bank_txn_id, org_id)     REFERENCES bank_transaction(bank_txn_id, org_id),
  FOREIGN KEY (entry_id, org_id)        REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (created_by, org_id)      REFERENCES app_user(user_id, org_id)
);
CREATE INDEX payment_invoice_idx ON payment (invoice_id);

-- Payments are immutable except for voiding.
CREATE FUNCTION trg_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Payments cannot be deleted; void them instead' USING ERRCODE = 'FM409';
  END IF;
  IF OLD.status = 'void' OR (to_jsonb(NEW) - 'status' - 'bank_txn_id') <> (to_jsonb(OLD) - 'status' - 'bank_txn_id') THEN
    RAISE EXCEPTION 'Payment % is immutable (only voiding or linking a bank line is allowed)', OLD.payment_id USING ERRCODE = 'FM409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_guard BEFORE UPDATE OR DELETE ON payment FOR EACH ROW EXECUTE FUNCTION trg_payment_guard();

-- Keep invoice.amount_paid and the posted <-> paid status in sync with its payments.
CREATE FUNCTION trg_payment_sync_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_paid NUMERIC; v_total NUMERIC; v_status TEXT;
BEGIN
  IF NEW.invoice_id IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM payment WHERE invoice_id = NEW.invoice_id AND status = 'posted';
  SELECT total, status INTO v_total, v_status FROM invoice WHERE invoice_id = NEW.invoice_id;
  IF v_status NOT IN ('posted', 'paid') THEN
    RAISE EXCEPTION 'Payments can only be recorded against posted documents (status %)', v_status USING ERRCODE = 'FM409';
  END IF;
  IF v_paid > v_total THEN
    RAISE EXCEPTION 'Payment exceeds the outstanding balance' USING ERRCODE = 'FM422';
  END IF;
  UPDATE invoice SET amount_paid = v_paid,
                     status = CASE WHEN v_paid = v_total THEN 'paid' ELSE 'posted' END
   WHERE invoice_id = NEW.invoice_id;
  RETURN NULL;
END $$;
CREATE TRIGGER payment_sync_invoice AFTER INSERT OR UPDATE OF status ON payment
  FOR EACH ROW EXECUTE FUNCTION trg_payment_sync_invoice();
