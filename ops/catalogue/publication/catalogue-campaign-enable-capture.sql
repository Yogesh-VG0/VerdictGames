-- Capture-only is private. Reservation enforcement and publication remain unavailable.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;

DO $capture$
DECLARE saved record;
BEGIN
  LOCK TABLE catalogue_mutation.dormant_triggers IN SHARE MODE;
  IF EXISTS (SELECT FROM catalogue_dirty.source_authority)
    OR EXISTS (SELECT FROM catalogue_dirty.publisher_checkpoint)
    OR NOT EXISTS (SELECT FROM catalogue_mutation.dormant_triggers WHERE handler_schema = 'catalogue_source')
    OR NOT EXISTS (SELECT FROM catalogue_mutation.dormant_triggers WHERE handler_schema = 'catalogue_dirty')
    OR NOT EXISTS (SELECT FROM catalogue_mutation.dormant_triggers WHERE handler_schema = 'catalogue_mutation')
    OR EXISTS (SELECT FROM pg_roles WHERE rolname = 'catalogue_projection_capture' AND rolcanlogin) THEN
    RAISE EXCEPTION 'Expected dormant capture and a closed reader';
  END IF;
  FOR saved IN
    SELECT DISTINCT relation_name FROM catalogue_mutation.dormant_triggers
    WHERE handler_schema IN ('catalogue_source','catalogue_dirty') ORDER BY relation_name
  LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE', saved.relation_name);
  END LOOP;
  FOR saved IN SELECT * FROM catalogue_mutation.dormant_triggers
    WHERE handler_schema IN ('catalogue_source','catalogue_dirty') ORDER BY relation_name, trigger_name
  LOOP
    EXECUTE saved.definition;
  END LOOP;
END;
$capture$;
