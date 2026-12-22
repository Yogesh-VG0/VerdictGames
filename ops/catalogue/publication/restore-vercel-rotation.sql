-- Owner transaction only. No roles, grants, rows or trigger modes change.
BEGIN;
SET LOCAL lock_timeout='200ms';
SET LOCAL statement_timeout='1800ms';
SET LOCAL search_path=pg_catalog;
DO $verify$
BEGIN
 IF NOT catalogue_mutation.software_freeze_valid() OR
   (SELECT encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')
    FROM pg_proc WHERE oid='catalogue_mutation.software_freeze_valid()'::regprocedure)
   IS DISTINCT FROM 'a39dad3647c7758fd9f71fdeab1956d4d3980751cf5faaa0094d6aeedaf8b5c4' THEN
   RAISE EXCEPTION 'Unexpected publication guards';
 END IF;
END $verify$;
CREATE OR REPLACE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path='pg_catalog' AS $guard$
BEGIN
  IF current_user = 'catalogue_discovery_materializer' AND TG_OP = 'INSERT' AND TG_LEVEL = 'STATEMENT'
     AND TG_RELID IN ('public.games'::regclass, 'public.game_sources'::regclass, 'catalogue_mutation.slug_owner'::regclass) THEN
    RETURN NULL;
  END IF;
  IF current_user = 'catalogue_withdrawal_executor' AND TG_OP = 'UPDATE' AND TG_LEVEL = 'ROW'
     AND TG_RELID = 'public.games'::regclass AND NEW.is_adult IS TRUE
     AND (to_jsonb(OLD) - ARRAY['is_adult','updated_at']) = (to_jsonb(NEW) - ARRAY['is_adult','updated_at']) THEN
    RETURN NULL;
  END IF;
  IF current_user = 'catalogue_steam_score_executor' AND TG_OP='UPDATE' AND TG_LEVEL='ROW'
     AND TG_RELID='public.games'::regclass THEN
    IF (to_jsonb(OLD) - ARRAY['steam_positive_count','steam_total_count','review_count','user_score','score_source',
        'confidence','community_score','critic_score','critic_source_count','score','verdict_score','verdict_label','updated_at'])
     = (to_jsonb(NEW) - ARRAY['steam_positive_count','steam_total_count','review_count','user_score','score_source',
        'confidence','community_score','critic_score','critic_source_count','score','verdict_score','verdict_label','updated_at']) THEN
      RETURN NULL;
    END IF;
  END IF;
  RAISE EXCEPTION 'Catalogue changes require a closed publication window' USING ERRCODE='55000';
END;
$guard$;
CREATE OR REPLACE FUNCTION catalogue_mutation.software_freeze_valid() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $check$
  SELECT EXISTS (
    SELECT FROM pg_catalog.pg_proc WHERE oid='catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure
    AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.replace(prosrc,E'\r\n',E'\n'),'UTF8')),'hex')
      ='13ad09a589ac4cd21cd459c7e7bb19a8df2a44c14f4d689fe7f72ec4cf97f5b4'
  ) AND (SELECT count(*)=5 FROM pg_catalog.pg_trigger t
    JOIN (VALUES
      ('public.games'::regclass,'scoped_publication_games_membership',46),
      ('public.games'::regclass,'scoped_publication_games_update',17),
      ('public.game_sources'::regclass,'scoped_publication_provider',62),
      ('public.mobile_store_listings'::regclass,'scoped_publication_store',62),
      ('catalogue_mutation.slug_owner'::regclass,'scoped_publication_alias',62)
    ) expected(rel,name,kind) ON (t.tgrelid,t.tgname,t.tgtype)=(expected.rel,expected.name,expected.kind)
    WHERE t.tgfoid='catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure
      AND NOT t.tgisinternal AND t.tgenabled='A' AND t.tgattr=''::int2vector
      AND CASE WHEN t.tgname='scoped_publication_games_update' THEN
        -- The frozen production trigger compares 83 signed fields. Pin the
        -- complete definition, including the predicate and its ordering.
        t.tgqual IS NOT NULL AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
          pg_catalog.pg_get_triggerdef(t.oid,false),'UTF8')),'hex')
          ='7ae6f7d670af16d39fb7b35d9b16421cfb0eae09298396bd638f2e9ab372c31f'
      ELSE t.tgqual IS NULL END)
$check$;
DO $verify$
BEGIN
 IF NOT catalogue_mutation.software_freeze_valid() THEN RAISE EXCEPTION 'Guard readback failed'; END IF;
END $verify$;
COMMIT;
