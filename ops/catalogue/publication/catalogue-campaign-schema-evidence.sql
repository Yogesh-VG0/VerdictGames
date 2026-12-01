-- Pre-install schema-only recovery evidence. Never issue a table data dump.
BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';

WITH scope AS (
  SELECT relation.oid, relation.relname, relation.relowner, relation.relacl,
    relation.relrowsecurity, relation.relforcerowsecurity
  FROM pg_catalog.pg_class relation JOIN pg_catalog.pg_namespace ns ON ns.oid = relation.relnamespace
  WHERE ns.nspname = 'public' AND relation.relname IN ('games','lists','profiles','editorial_reviews','explore_inputs',
    'game_sources','list_items','maintenance_item_due_state','mobile_store_listings','player_snapshots','reviews',
    'steam_review_refresh_state','steam_reviews','user_games','admin_audit_log')
)
SELECT jsonb_build_object(
  'tables', (SELECT jsonb_agg(to_jsonb(scope) - 'oid' ORDER BY relname) FROM scope),
  'columnGrants', (SELECT jsonb_agg(jsonb_build_array(relname,attname,attacl) ORDER BY relname,attname)
    FROM scope JOIN pg_catalog.pg_attribute ON attrelid=scope.oid WHERE attacl IS NOT NULL AND attnum>0),
  'triggers', (SELECT jsonb_agg(jsonb_build_array(relname,tgname,tgenabled,pg_get_triggerdef(trigger.oid)) ORDER BY relname,tgname)
    FROM scope JOIN pg_catalog.pg_trigger trigger ON tgrelid=scope.oid WHERE NOT tgisinternal),
  'policies', (SELECT jsonb_agg(jsonb_build_array(relname,polname,polcmd,polpermissive,polroles,
      pg_get_expr(polqual,polrelid),pg_get_expr(polwithcheck,polrelid)) ORDER BY relname,polname)
    FROM scope JOIN pg_catalog.pg_policy ON polrelid=scope.oid),
  'reservedSchemas', (SELECT coalesce(jsonb_agg(nspname ORDER BY nspname), '[]'::jsonb) FROM pg_catalog.pg_namespace
    WHERE nspname IN ('catalogue_source','catalogue_dirty','catalogue_mutation')),
  'reservedRoles', (SELECT coalesce(jsonb_agg(rolname ORDER BY rolname), '[]'::jsonb) FROM pg_catalog.pg_roles
    WHERE rolname IN ('catalogue_projection_reader','catalogue_projection_capture','catalogue_mutation_bridge','catalogue_mutation_automation','catalogue_mutation_worker')),
  'reservedRpcs', (SELECT coalesce(jsonb_agg(proname ORDER BY proname), '[]'::jsonb) FROM pg_catalog.pg_proc
    JOIN pg_catalog.pg_namespace ns ON ns.oid=pronamespace WHERE ns.nspname='public'
    AND proname IN ('apply_reserved_catalogue_ingest','read_certified_sitemap'))
);
COMMIT;
