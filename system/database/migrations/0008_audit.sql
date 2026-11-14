-- 0008  Append-only, hash-chained audit log (FR-20, thesis Table 5.3 and Appendix B).
--
--   hash(n) = SHA-256( prev_hash(n) || canonical_json(record(n)) ),  prev_hash(n) = hash(n-1) per tenant.
--   The chain is computed by a trigger, so every writer (API, seed, a DBA) produces chained rows.
--   UPDATE / DELETE / TRUNCATE are rejected; audit_verify() recomputes the chain and reports the first break.

CREATE TABLE audit_log (
  log_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id     BIGINT NOT NULL REFERENCES organization(org_id),
  seq        BIGINT NOT NULL,
  user_id    BIGINT,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT,
  before     JSONB,
  after      JSONB,
  ip         TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  prev_hash  TEXT NOT NULL,
  hash       TEXT NOT NULL,
  UNIQUE (org_id, seq)
);
CREATE INDEX audit_log_entity_idx ON audit_log (org_id, entity, entity_id);
CREATE INDEX audit_log_time_idx   ON audit_log (org_id, created_at);

CREATE FUNCTION audit_canonical(a audit_log) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'seq', a.seq, 'org_id', a.org_id, 'user_id', a.user_id, 'action', a.action,
    'entity', a.entity, 'entity_id', a.entity_id, 'before', a.before, 'after', a.after,
    'ip', a.ip, 'user_agent', a.user_agent,
    'created_at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  )::TEXT
$$;

CREATE FUNCTION audit_hash(a audit_log) RETURNS TEXT LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(a.prev_hash || audit_canonical(a), 'UTF8')), 'hex')
$$;

CREATE FUNCTION trg_audit_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_prev TEXT; v_seq BIGINT;
BEGIN
  -- serialise appends per tenant so the chain has no forks
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_log:' || NEW.org_id, 0));
  SELECT hash, seq INTO v_prev, v_seq FROM audit_log WHERE org_id = NEW.org_id ORDER BY seq DESC LIMIT 1;
  NEW.seq        := coalesce(v_seq, 0) + 1;
  NEW.prev_hash  := coalesce(v_prev, repeat('0', 64));
  NEW.created_at := date_trunc('milliseconds', clock_timestamp());
  NEW.hash       := audit_hash(NEW);
  RETURN NEW;
END $$;
CREATE TRIGGER audit_log_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_audit_chain();

CREATE FUNCTION trg_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% rejected)', TG_OP USING ERRCODE = 'FM409';
END $$;
CREATE TRIGGER audit_log_no_change   BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION trg_audit_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION trg_audit_append_only();

-- Recomputes the chain for the current tenant between two sequence numbers.
CREATE FUNCTION audit_verify(p_from BIGINT DEFAULT 1, p_to BIGINT DEFAULT NULL)
RETURNS TABLE (checked BIGINT, ok BOOLEAN, first_broken_seq BIGINT, reason TEXT, head_seq BIGINT, head_hash TEXT)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_org BIGINT := fms_require_ctx();
  r audit_log; v_prev TEXT; v_expected_seq BIGINT; n BIGINT := 0;
BEGIN
  p_from := greatest(coalesce(p_from, 1), 1);
  IF p_from = 1 THEN
    v_prev := repeat('0', 64);
  ELSE
    SELECT a.hash INTO v_prev FROM audit_log a WHERE a.org_id = v_org AND a.seq = p_from - 1;
    IF v_prev IS NULL THEN
      RETURN QUERY SELECT 0::BIGINT, false, p_from - 1, 'record preceding the range is missing', NULL::BIGINT, NULL::TEXT;
      RETURN;
    END IF;
  END IF;
  v_expected_seq := p_from;
  FOR r IN SELECT * FROM audit_log a WHERE a.org_id = v_org AND a.seq >= p_from AND (p_to IS NULL OR a.seq <= p_to) ORDER BY a.seq LOOP
    n := n + 1;
    IF r.seq <> v_expected_seq THEN
      RETURN QUERY SELECT n, false, v_expected_seq, format('records %s..%s are missing (deleted)', v_expected_seq, r.seq - 1), NULL::BIGINT, NULL::TEXT;
      RETURN;
    END IF;
    IF r.prev_hash <> v_prev THEN
      RETURN QUERY SELECT n, false, r.seq, 'prev_hash does not match the hash of the previous record', NULL::BIGINT, NULL::TEXT;
      RETURN;
    END IF;
    IF audit_hash(r) <> r.hash THEN
      RETURN QUERY SELECT n, false, r.seq, 'record content does not match its hash (modified after it was written)', NULL::BIGINT, NULL::TEXT;
      RETURN;
    END IF;
    v_prev := r.hash;
    v_expected_seq := r.seq + 1;
  END LOOP;
  RETURN QUERY SELECT n, true, NULL::BIGINT, NULL::TEXT, v_expected_seq - 1, v_prev;
END $$;
COMMENT ON FUNCTION audit_verify(BIGINT, BIGINT) IS 'GET /v1/audit/verify: recompute the hash chain and return the first break, if any';
