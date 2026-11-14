-- 0007  AI governance: model registry and the AI decision log (FR-19, thesis §6.8).

CREATE TABLE ml_model (
  model_id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        BIGINT NOT NULL REFERENCES organization(org_id),
  name          TEXT NOT NULL CHECK (name IN ('categoriser', 'anomaly', 'forecaster', 'matcher')),
  version       INT NOT NULL CHECK (version > 0),
  algorithm     TEXT NOT NULL,
  params        JSONB NOT NULL DEFAULT '{}'::jsonb,
  metrics       JSONB NOT NULL DEFAULT '{}'::jsonb,
  card          JSONB NOT NULL DEFAULT '{}'::jsonb,      -- model card: data, intended use, limitations
  status        TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate', 'production', 'archived', 'rejected')),
  artifact_uri  TEXT,
  training_rows INT,
  trained_by    BIGINT,
  trained_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_by   BIGINT,
  approved_at   TIMESTAMPTZ,
  UNIQUE (org_id, name, version),
  UNIQUE (model_id, org_id),
  FOREIGN KEY (trained_by, org_id)  REFERENCES app_user(user_id, org_id),
  FOREIGN KEY (approved_by, org_id) REFERENCES app_user(user_id, org_id)
);
-- exactly one champion per model type and tenant
CREATE UNIQUE INDEX ml_model_one_production ON ml_model (org_id, name) WHERE status = 'production';

CREATE TABLE ai_prediction (
  pred_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id      BIGINT NOT NULL REFERENCES organization(org_id),
  model_id    BIGINT,
  kind        TEXT NOT NULL CHECK (kind IN ('categorisation', 'anomaly', 'forecast', 'reconciliation', 'extraction')),
  target_type TEXT NOT NULL,          -- invoice_line, bank_transaction, expense, invoice, document, organization
  target_id   BIGINT,
  label       TEXT,                   -- predicted label (account id, 'anomaly', ...)
  score       NUMERIC(6,4),           -- confidence or risk in [0,1]
  top_k       JSONB,
  explanation JSONB,                  -- reason codes shown to the reviewer
  outcome     TEXT NOT NULL DEFAULT 'pending'
              CHECK (outcome IN ('pending', 'accepted', 'corrected', 'rejected', 'auto_applied', 'superseded', 'info')),
  final_label TEXT,
  reviewed_by BIGINT,
  reviewed_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pred_id, org_id),
  FOREIGN KEY (model_id, org_id)    REFERENCES ml_model(model_id, org_id),
  FOREIGN KEY (reviewed_by, org_id) REFERENCES app_user(user_id, org_id)
);
CREATE INDEX ai_prediction_queue_idx  ON ai_prediction (org_id, kind, outcome);
CREATE INDEX ai_prediction_target_idx ON ai_prediction (org_id, target_type, target_id);

-- Reviewed AI decisions are evidence: they can be superseded but not rewritten or deleted.
CREATE FUNCTION trg_ai_prediction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AI decision records cannot be deleted' USING ERRCODE = 'FM409';
  END IF;
  IF OLD.outcome NOT IN ('pending') AND NOT (OLD.outcome IN ('auto_applied', 'info') AND NEW.outcome IN ('corrected', 'accepted', 'rejected', 'superseded')) THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'AI decision % has already been reviewed', OLD.pred_id USING ERRCODE = 'FM409';
    END IF;
  END IF;
  IF (NEW.model_id, NEW.kind, NEW.target_type, NEW.target_id, NEW.label, NEW.score, NEW.top_k, NEW.explanation, NEW.created_at)
     IS DISTINCT FROM (OLD.model_id, OLD.kind, OLD.target_type, OLD.target_id, OLD.label, OLD.score, OLD.top_k, OLD.explanation, OLD.created_at) THEN
    RAISE EXCEPTION 'The model output of AI decision % is immutable', OLD.pred_id USING ERRCODE = 'FM409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_prediction_guard BEFORE UPDATE OR DELETE ON ai_prediction FOR EACH ROW EXECUTE FUNCTION trg_ai_prediction_guard();
