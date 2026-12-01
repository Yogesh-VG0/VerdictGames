-- Operator-only rollback after routing has returned to the incumbent, capture
-- clients have closed and outstanding withdrawals have been reconciled.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';

DO $rollback$
DECLARE installed record;
BEGIN
  IF current_setting('verdict.capture_rollback', true) IS DISTINCT FROM 'edge-disabled-and-receipts-drained' THEN
    RAISE EXCEPTION 'Confirm the incumbent route and reconciled withdrawal receipts before rollback';
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'catalogue_projection_capture') THEN
    ALTER ROLE catalogue_projection_capture NOLOGIN;
    REVOKE catalogue_projection_reader FROM catalogue_projection_capture;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'catalogue_mutation_worker') THEN
    ALTER ROLE catalogue_mutation_worker NOLOGIN;
    REVOKE catalogue_mutation_bridge FROM catalogue_mutation_worker;
  END IF;
  IF to_regclass('catalogue_dirty.source_authority') IS NOT NULL THEN
    UPDATE catalogue_dirty.source_authority SET authority = gen_random_uuid() WHERE singleton;
  END IF;
  FOR installed IN
    SELECT relation.relname AS table_name, trigger.tgname AS trigger_name
    FROM pg_catalog.pg_trigger trigger
    JOIN pg_catalog.pg_class relation ON relation.oid = trigger.tgrelid
    JOIN pg_catalog.pg_namespace targets ON targets.oid = relation.relnamespace
    JOIN pg_catalog.pg_proc handler ON handler.oid = trigger.tgfoid
    JOIN pg_catalog.pg_namespace namespaces ON namespaces.oid = handler.pronamespace
    WHERE NOT trigger.tgisinternal AND targets.nspname = 'public'
      AND namespaces.nspname IN ('catalogue_source','catalogue_dirty','catalogue_mutation')
      AND trigger.tgname IN ('catalogue_capture_change','catalogue_capture_observation_insert','catalogue_capture_game_update','catalogue_reject_truncate',
        'dirty_projected_games_update','dirty_projected_games_membership','dirty_player_observation_update',
        'dirty_player_observation_membership','dirty_verified_store_update','dirty_verified_store_insert',
        'dirty_verified_store_delete','dirty_truncate_games','dirty_truncate_observations','dirty_truncate_stores',
        'preserve_game_slug_ownership','guarded_game_delete','guarded_game_update','guarded_verified_store_delete','guarded_verified_store_update',
        'guarded_game_truncate','guarded_store_truncate')
    ORDER BY relation.relname, trigger.tgname
  LOOP
    EXECUTE format('ALTER TABLE public.%I DISABLE TRIGGER %I', installed.table_name, installed.trigger_name);
  END LOOP;
  IF to_regnamespace('catalogue_mutation') IS NOT NULL THEN
    REVOKE USAGE ON SCHEMA catalogue_mutation FROM catalogue_mutation_bridge, catalogue_mutation_automation;
  END IF;
  IF to_regprocedure('public.apply_reserved_catalogue_ingest(uuid,uuid,text,uuid,text,timestamptz,jsonb,text)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.apply_reserved_catalogue_ingest(uuid,uuid,text,uuid,text,timestamptz,jsonb,text) FROM service_role;
  END IF;
  IF to_regprocedure('public.read_certified_sitemap()') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.read_certified_sitemap() FROM service_role;
  END IF;
END;
$rollback$;
COMMIT;
