-- Reviewed preparation for the frozen-source evidence reader. Enroll its
-- credential through the owner's protected mechanism after the grants check.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';

CREATE ROLE catalogue_publisher_probe
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION
  NOBYPASSRLS CONNECTION LIMIT 1;

ALTER ROLE catalogue_publisher_probe SET default_transaction_read_only = 'on';
ALTER ROLE catalogue_publisher_probe SET lock_timeout = '250ms';
ALTER ROLE catalogue_publisher_probe SET statement_timeout = '1500ms';
ALTER ROLE catalogue_publisher_probe SET transaction_timeout = '4500ms';
ALTER ROLE catalogue_publisher_probe SET search_path = 'pg_catalog';

DO $$
BEGIN
  -- A standalone role still inherits privileges granted to PUBLIC. Fail the
  -- whole provisioning operation if it can access application data or code.
  IF EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_%'
      AND has_schema_privilege('catalogue_publisher_probe', n.oid, 'USAGE')
      AND CASE
        WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f') THEN
          has_any_column_privilege('catalogue_publisher_probe', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES') OR
          has_table_privilege('catalogue_publisher_probe', c.oid, 'DELETE,TRUNCATE,TRIGGER')
        WHEN c.relkind = 'S' THEN has_sequence_privilege('catalogue_publisher_probe', c.oid, 'SELECT,UPDATE,USAGE')
        ELSE false
      END
  ) OR EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND has_schema_privilege('catalogue_publisher_probe', n.oid, 'USAGE')
      AND has_function_privilege('catalogue_publisher_probe', p.oid, 'EXECUTE')
      AND p.prosecdef
  ) OR EXISTS (
    SELECT 1 FROM pg_namespace n
    WHERE has_schema_privilege('catalogue_publisher_probe', n.oid, 'CREATE')
  ) THEN
    RAISE EXCEPTION 'Publisher probe would inherit application access. Review effective PUBLIC grants.';
  END IF;
END
$$;

COMMIT;
