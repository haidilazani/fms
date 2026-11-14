-- 0004  Sub-ledgers: contacts, invoices (AP bills and AR invoices share one table), lines, documents.
--       Invoice life-cycle of thesis Figure 5.4 is enforced as a state machine in the database.

CREATE TABLE contact (
  contact_id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id              BIGINT NOT NULL REFERENCES organization(org_id),
  type                TEXT NOT NULL CHECK (type IN ('customer', 'vendor', 'both')),
  name                TEXT NOT NULL,
  tax_id              TEXT,               -- TIN
  brn                 TEXT,
  sst_no              TEXT,
  email               TEXT,
  phone               TEXT,
  address             JSONB NOT NULL DEFAULT '{}'::jsonb,
  currency            CHAR(3) NOT NULL DEFAULT 'MYR',
  payment_terms_days  INT NOT NULL DEFAULT 30 CHECK (payment_terms_days BETWEEN 0 AND 365),
  default_account_id  BIGINT,
  default_tax_code_id BIGINT,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  created_by          BIGINT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (contact_id, org_id),
  FOREIGN KEY (default_account_id, org_id)  REFERENCES account(account_id, org_id),
  FOREIGN KEY (default_tax_code_id, org_id) REFERENCES tax_code(tax_code_id, org_id),
  FOREIGN KEY (created_by, org_id)          REFERENCES app_user(user_id, org_id)
);
CREATE INDEX contact_org_type_idx ON contact (org_id, type);
CREATE INDEX contact_name_trgm ON contact USING gin (name gin_trgm_ops);

ALTER TABLE journal_line ADD FOREIGN KEY (contact_id, org_id) REFERENCES contact(contact_id, org_id);

CREATE TABLE invoice (
  invoice_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id                BIGINT NOT NULL REFERENCES organization(org_id),
  direction             TEXT NOT NULL CHECK (direction IN ('AP', 'AR')),
  kind                  TEXT NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'credit_note')),
  contact_id            BIGINT NOT NULL,
  number                TEXT NOT NULL,
  reference             TEXT,             -- supplier's invoice number (AP) / customer PO (AR)
  issue_date            DATE NOT NULL,
  due_date              DATE NOT NULL,
  currency              CHAR(3) NOT NULL,
  fx_rate               NUMERIC(19,8) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  subtotal              NUMERIC(19,4) NOT NULL DEFAULT 0,
  tax_total             NUMERIC(19,4) NOT NULL DEFAULT 0,
  total                 NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  amount_paid           NUMERIC(19,4) NOT NULL DEFAULT 0,
  status                TEXT NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'pending_approval', 'approved', 'rejected', 'posted', 'paid', 'void')),
  original_invoice_id   BIGINT,
  entry_id              BIGINT,
  void_entry_id         BIGINT,
  einvoice_uuid         TEXT,
  einvoice_long_id      TEXT,
  einvoice_status       TEXT,
  einvoice_validated_at TIMESTAMPTZ,
  notes                 TEXT,
  created_by            BIGINT,
  submitted_by          BIGINT,
  submitted_at          TIMESTAMPTZ,
  approved_by           BIGINT,
  approved_at           TIMESTAMPTZ,
  rejected_by           BIGINT,
  rejected_at           TIMESTAMPTZ,
  reject_reason         TEXT,
  posted_by             BIGINT,
  posted_at             TIMESTAMPTZ,
  voided_by             BIGINT,
  voided_at             TIMESTAMPTZ,
  void_reason           TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, org_id),
  UNIQUE (org_id, direction, number),
  CHECK (due_date >= issue_date),
  CHECK (amount_paid >= 0 AND amount_paid <= total),
  CHECK (total = subtotal + tax_total),
  FOREIGN KEY (contact_id, org_id)          REFERENCES contact(contact_id, org_id),
  FOREIGN KEY (entry_id, org_id)            REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (void_entry_id, org_id)       REFERENCES journal_entry(entry_id, org_id),
  FOREIGN KEY (original_invoice_id, org_id) REFERENCES invoice(invoice_id, org_id),
  FOREIGN KEY (created_by, org_id)          REFERENCES app_user(user_id, org_id),
  FOREIGN KEY (approved_by, org_id)         REFERENCES app_user(user_id, org_id),
  FOREIGN KEY (posted_by, org_id)           REFERENCES app_user(user_id, org_id)
);
CREATE INDEX invoice_org_status_idx  ON invoice (org_id, direction, status);
CREATE INDEX invoice_contact_idx     ON invoice (org_id, contact_id);
CREATE INDEX invoice_due_idx         ON invoice (org_id, due_date) WHERE status = 'posted';

CREATE TABLE invoice_line (
  line_id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id              BIGINT NOT NULL,
  invoice_id          BIGINT NOT NULL,
  line_no             INT NOT NULL,
  account_id          BIGINT,             -- may be empty on a draft until categorised (FR-12)
  tax_code_id         BIGINT,
  description         TEXT NOT NULL,
  qty                 NUMERIC(19,4) NOT NULL DEFAULT 1 CHECK (qty > 0),
  unit_price          NUMERIC(19,4) NOT NULL CHECK (unit_price >= 0),
  amount              NUMERIC(19,4) NOT NULL CHECK (amount >= 0),
  tax_amount          NUMERIC(19,4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  classification_code TEXT NOT NULL DEFAULT '022',   -- MyInvois product classification ("Others")
  UNIQUE (invoice_id, line_no),
  UNIQUE (line_id, org_id),
  FOREIGN KEY (invoice_id, org_id)  REFERENCES invoice(invoice_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, org_id)  REFERENCES account(account_id, org_id),
  FOREIGN KEY (tax_code_id, org_id) REFERENCES tax_code(tax_code_id, org_id)
);

-- Invoice state machine (Figure 5.4) and immutability of approved/posted financial data.
CREATE FUNCTION trg_invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  allowed CONSTANT JSONB := '{
    "draft":            ["pending_approval"],
    "pending_approval": ["approved", "rejected", "draft"],
    "rejected":         ["draft"],
    "approved":         ["posted"],
    "posted":           ["paid", "void"],
    "paid":             ["posted"],
    "void":             []
  }';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Only draft documents can be deleted (% is %)', OLD.number, OLD.status USING ERRCODE = 'FM409';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'Documents are created as drafts' USING ERRCODE = 'FM409';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> OLD.status AND NOT (allowed -> OLD.status) ? NEW.status THEN
    RAISE EXCEPTION 'Invalid status transition % -> % for %', OLD.status, NEW.status, OLD.number USING ERRCODE = 'FM409';
  END IF;
  IF OLD.status NOT IN ('draft', 'rejected') AND
     (NEW.contact_id, NEW.issue_date, NEW.currency, NEW.fx_rate, NEW.subtotal, NEW.tax_total, NEW.total, NEW.direction, NEW.kind)
     IS DISTINCT FROM
     (OLD.contact_id, OLD.issue_date, OLD.currency, OLD.fx_rate, OLD.subtotal, OLD.tax_total, OLD.total, OLD.direction, OLD.kind) THEN
    RAISE EXCEPTION 'Financial fields of % are locked once it is submitted', OLD.number USING ERRCODE = 'FM409';
  END IF;
  IF NEW.status = 'posted' AND OLD.status = 'approved' AND NEW.entry_id IS NULL THEN
    RAISE EXCEPTION 'A posted document must reference its journal entry' USING ERRCODE = 'FM422';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice FOR EACH ROW EXECUTE FUNCTION trg_invoice_guard();

CREATE FUNCTION trg_invoice_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  SELECT status INTO st FROM invoice WHERE invoice_id = coalesce(NEW.invoice_id, OLD.invoice_id);
  IF st IS NOT NULL AND st NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'Lines can only change while the document is a draft (status %)', st USING ERRCODE = 'FM409';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER invoice_line_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_line FOR EACH ROW EXECUTE FUNCTION trg_invoice_line_guard();

CREATE TABLE document (
  doc_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id            BIGINT NOT NULL REFERENCES organization(org_id),
  invoice_id        BIGINT,
  expense_id        BIGINT,
  filename          TEXT NOT NULL,
  mime_type         TEXT NOT NULL,
  size_bytes        BIGINT NOT NULL CHECK (size_bytes >= 0),
  sha256            TEXT NOT NULL,
  storage_uri       TEXT NOT NULL,
  ocr_text          TEXT,
  extracted         JSONB,
  extraction_status TEXT NOT NULL DEFAULT 'none' CHECK (extraction_status IN ('none', 'pending', 'done', 'failed', 'unsupported')),
  uploaded_by       BIGINT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (doc_id, org_id),
  FOREIGN KEY (invoice_id, org_id)  REFERENCES invoice(invoice_id, org_id) ON DELETE SET NULL (invoice_id),
  FOREIGN KEY (uploaded_by, org_id) REFERENCES app_user(user_id, org_id)
);
CREATE INDEX document_invoice_idx ON document (invoice_id);
