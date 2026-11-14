-- run-as: superuser
-- 0001  Database roles, extensions and schema ownership (thesis §5.4, Table 5.5 "least-privilege DB roles")
--
--   fms_owner     NOLOGIN, BYPASSRLS  owns every object; SECURITY DEFINER functions (posting engine,
--                                     auth lookups, audit chain) execute as this role.
--   fms_app       LOGIN               runtime role of the API. DML only, row-level security enforced.
--   fms_readonly  LOGIN               Database Explorer role. SELECT only, RLS enforced, secret columns hidden.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fms_owner') THEN
    CREATE ROLE fms_owner NOLOGIN BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fms_app') THEN
    CREATE ROLE fms_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'fms_readonly') THEN
    CREATE ROLE fms_readonly LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END $$;

COMMENT ON ROLE fms_owner    IS 'FMS schema owner; SECURITY DEFINER functions run as this role';
COMMENT ON ROLE fms_app      IS 'FMS API runtime role: DML only, row-level security enforced';
COMMENT ON ROLE fms_readonly IS 'FMS Database Explorer role: SELECT only, RLS enforced, secrets hidden';

CREATE EXTENSION IF NOT EXISTS pgcrypto;    -- hmac() for the signed tenant context
CREATE EXTENSION IF NOT EXISTS citext;      -- case-insensitive e-mail addresses
CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- fuzzy search on names and descriptions
CREATE EXTENSION IF NOT EXISTS btree_gist;  -- exclusion constraint: no overlapping accounting periods

ALTER SCHEMA public OWNER TO fms_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO fms_app, fms_readonly;

-- Functions created by fms_owner are not executable by PUBLIC unless explicitly granted.
ALTER DEFAULT PRIVILEGES FOR ROLE fms_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO fms_owner, fms_app', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO fms_readonly', current_database());
END $$;
