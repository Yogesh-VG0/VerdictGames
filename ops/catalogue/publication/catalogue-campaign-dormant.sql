-- App writers keep their existing triggers. No source authority or checkpoint exists yet.
SET LOCAL search_path = pg_catalog;

CREATE ROLE catalogue_mutation_worker NOLOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT catalogue_mutation_bridge TO catalogue_mutation_worker WITH INHERIT TRUE, SET FALSE;

CREATE TABLE catalogue_mutation.dormant_triggers (
  relation_name name NOT NULL,
  trigger_name name NOT NULL,
  handler_schema name NOT NULL,
  definition text NOT NULL,
  PRIMARY KEY (relation_name, trigger_name)
);
REVOKE ALL ON catalogue_mutation.dormant_triggers FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO catalogue_mutation.dormant_triggers
SELECT r.relname, t.tgname, h.nspname, pg_get_triggerdef(t.oid)
FROM pg_trigger t
JOIN pg_class r ON r.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = r.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
JOIN pg_namespace h ON h.oid = p.pronamespace
WHERE NOT t.tgisinternal AND n.nspname = 'public'
  AND h.nspname IN ('catalogue_source','catalogue_dirty','catalogue_mutation');

DO $dormant$
DECLARE saved record;
BEGIN
  FOR saved IN SELECT * FROM catalogue_mutation.dormant_triggers ORDER BY relation_name, trigger_name LOOP
    EXECUTE format('DROP TRIGGER %I ON public.%I', saved.trigger_name, saved.relation_name);
  END LOOP;
END;
$dormant$;

REVOKE EXECUTE ON FUNCTION public.apply_reserved_catalogue_ingest(uuid,uuid,text,uuid,text,timestamptz,jsonb,text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.read_certified_sitemap() FROM service_role;
