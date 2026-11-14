-- 0009  Integration: transactional outbox (domain events), idempotency keys, webhooks (FR-22)
--       and the e-invoice submission log (FR-09).

CREATE TABLE outbox_event (
  event_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       BIGINT NOT NULL REFERENCES organization(org_id),
  event_type   TEXT NOT NULL,          -- EntryPosted, BillApproved, InvoiceIssued, PaymentMade, MatchConfirmed ...
  aggregate    TEXT NOT NULL,
  aggregate_id TEXT,
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  attempts     INT NOT NULL DEFAULT 0,
  last_error   TEXT
);
CREATE INDEX outbox_pending_idx ON outbox_event (event_id) WHERE processed_at IS NULL;

CREATE TABLE idempotency_key (
  org_id       BIGINT NOT NULL REFERENCES organization(org_id),
  key          TEXT NOT NULL,
  user_id      BIGINT,
  method       TEXT NOT NULL,
  path         TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code  INT,
  response     JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, key)
);

CREATE TABLE webhook_endpoint (
  webhook_id  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      BIGINT NOT NULL REFERENCES organization(org_id),
  url         TEXT NOT NULL CHECK (url ~ '^https?://'),
  secret      TEXT NOT NULL,                 -- HMAC-SHA256 signing secret for X-FMS-Signature
  events      TEXT[] NOT NULL DEFAULT '{}',  -- empty = all events
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_by  BIGINT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_status TEXT,
  last_sent_at TIMESTAMPTZ,
  FOREIGN KEY (created_by, org_id) REFERENCES app_user(user_id, org_id)
);

CREATE TABLE einvoice_submission (
  submission_id  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id         BIGINT NOT NULL REFERENCES organization(org_id),
  invoice_id     BIGINT NOT NULL,
  rule_version   TEXT NOT NULL,
  payload        JSONB NOT NULL,
  validation     JSONB NOT NULL DEFAULT '{}'::jsonb,   -- {errors:[], warnings:[]}
  status         TEXT NOT NULL CHECK (status IN ('invalid', 'valid', 'rejected', 'cancelled')),
  submission_uid TEXT,
  document_uuid  TEXT,
  long_id        TEXT,
  response       JSONB,
  submitted_by   BIGINT,
  submitted_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (invoice_id, org_id)   REFERENCES invoice(invoice_id, org_id),
  FOREIGN KEY (submitted_by, org_id) REFERENCES app_user(user_id, org_id)
);
CREATE INDEX einvoice_submission_invoice_idx ON einvoice_submission (invoice_id);

-- Outbox dispatcher: claims pending events across tenants (worker has no tenant context yet).
CREATE FUNCTION outbox_claim(p_limit INT DEFAULT 50)
RETURNS SETOF outbox_event LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_event SET attempts = attempts + 1
   WHERE event_id IN (SELECT event_id FROM outbox_event WHERE processed_at IS NULL AND attempts < 5
                       ORDER BY event_id LIMIT p_limit FOR UPDATE SKIP LOCKED)
  RETURNING *
$$;

CREATE FUNCTION outbox_complete(p_event_id BIGINT, p_error TEXT DEFAULT NULL) RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_event
     SET processed_at = CASE WHEN p_error IS NULL OR attempts >= 5 THEN now() END, last_error = p_error
   WHERE event_id = p_event_id
$$;
