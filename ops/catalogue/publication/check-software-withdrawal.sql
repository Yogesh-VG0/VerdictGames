\set ON_ERROR_STOP on
\ir check-scoped-withdrawal.sql
ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_membership;
ALTER TABLE public.game_sources ENABLE ALWAYS TRIGGER scoped_publication_provider;
ALTER TABLE public.mobile_store_listings ENABLE ALWAYS TRIGGER scoped_publication_store;
ALTER TABLE catalogue_mutation.slug_owner ENABLE ALWAYS TRIGGER scoped_publication_alias;
-- Local fixture only. Exact guard from install-scoped-steam-score-correction.sql.
-- The add-on installer checks this definition and never replaces the production guard.
CREATE OR REPLACE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = 'pg_catalog' AS $guard$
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

-- Reconstruct the conditional production freeze in this disposable fixture.
DO $fixture$
DECLARE col text; old_fields text; new_fields text;
BEGIN
  FOREACH col IN ARRAY string_to_array(
    'id,slug,title,subtitle,cover_image,header_image,screenshots,platforms,genres,tags,developer,pub' ||
    'lisher,release_date,description,score,verdict_label,verdict_summary,pros,cons,monetization,perf' ||
    'ormance_notes,monetization_notes,steam_url,play_store_url,review_count,user_score,featured,rawg' ||
    '_id,steam_app_id,created_at,price_current,price_currency,price_lowest,price_deal_url,is_free,pe' ||
    'ak_players_24h,trailer_url,trailer_thumbnail,igdb_id,igdb_url,igdb_rating,igdb_summary,wikipedi' ||
    'a_url,wikipedia_excerpt,metacritic_url,website_url,reddit_url,cheapshark_id,last_enriched_at,en' ||
    'richment_sources,steam_rating_label,rawg_metacritic,rawg_rating,score_source,hltb_main,hltb_ext' ||
    'ras,hltb_completionist,hltb_last_fetched,franchise,is_featured_manual,is_trending_manual,manual' ||
    '_score,is_refreshing,refresh_started_at,steam_positive_count,steam_total_count,community_score,' ||
    'critic_score,critic_source_count,confidence,verdict_score,is_provisional,release_status,media_s' ||
    'ource,completeness_score,is_adult,explore_title_key,explore_year_suffix,explore_franchise_key,e' ||
    'xplore_developer_key,explore_publisher_key,explore_primary_safe,explore_early_access', ',')
  LOOP
    IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.games'::regclass AND attname=col) THEN
      EXECUTE format('ALTER TABLE public.games ADD COLUMN %I text',col);
    END IF;
    old_fields := concat_ws(',',old_fields,format('OLD.%I',col));
    new_fields := concat_ws(',',new_fields,format('NEW.%I',col));
  END LOOP;
  EXECUTE format('CREATE OR REPLACE TRIGGER scoped_publication_games_update AFTER UPDATE ON public.games
    FOR EACH ROW WHEN (ROW(%s) IS DISTINCT FROM ROW(%s))
    EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation()',old_fields,new_fields);
END $fixture$;
ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_update;

\ir install-software-withdrawal.sql
BEGIN;
CREATE OR REPLACE TRIGGER scoped_publication_games_update AFTER UPDATE ON public.games
  FOR EACH ROW WHEN (OLD.slug IS DISTINCT FROM NEW.slug)
  EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_update;
DO $$ BEGIN
  IF catalogue_mutation.software_freeze_valid() IS NOT FALSE THEN RAISE EXCEPTION 'Partial freeze accepted'; END IF;
END $$;
ROLLBACK;

DO $check$
DECLARE principal text;
BEGIN
  FOREACH principal IN ARRAY ARRAY['anon','authenticated','service_role','catalogue_mutation_bridge','catalogue_mutation_automation','catalogue_mutation_worker'] LOOP
    IF has_table_privilege(principal,'catalogue_mutation.reviewed_software','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
      OR has_function_privilege(principal,'catalogue_mutation.reviewed_software_ready(uuid,uuid,uuid,text,bigint)','EXECUTE')
        IS DISTINCT FROM (principal='catalogue_mutation_worker')
      OR has_function_privilege(principal,'catalogue_mutation.withdraw_reviewed_software(uuid,uuid,text,bigint)','EXECUTE')
        IS DISTINCT FROM (principal='catalogue_mutation_worker') THEN
      RAISE EXCEPTION 'Unexpected software grant for %', principal;
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM catalogue_mutation.reviewed_software)
     OR has_any_column_privilege('catalogue_software_executor','public.games','UPDATE')
     OR has_table_privilege('catalogue_software_executor','public.games','DELETE') THEN
    RAISE EXCEPTION 'Install enabled a write outside the scoped denial';
  END IF;
END;
$check$;

BEGIN;
INSERT INTO catalogue_mutation.receipts
SELECT ('00000000-0000-4000-8000-0000000000'||n)::uuid,
  CASE WHEN n=82 THEN '00000000-0000-4000-8000-000000000005'::uuid ELSE '00000000-0000-4000-8000-000000000001'::uuid END,
  pg_current_xact_id(),
  CASE WHEN n=83 THEN '{"games":["00000000-0000-4000-8000-000000000031","00000000-0000-4000-8000-000000000040"]}'::jsonb
    ELSE '{"games":["00000000-0000-4000-8000-000000000031"]}'::jsonb END,
  CASE WHEN n=84 THEN 'rejected' ELSE 'committed' END,n=81,CASE WHEN n=85 THEN '{}'::jsonb END
FROM generate_series(80,85) n;

CREATE FUNCTION pg_temp.must_refuse() RETURNS void LANGUAGE plpgsql AS $test$
BEGIN
  PERFORM catalogue_mutation.withdraw_reviewed_software('00000000-0000-4000-8000-000000000080',
    '00000000-0000-4000-8000-000000000031','igdb-fixture',987);
  RAISE EXCEPTION 'Accepted an unauthorized withdrawal';
EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
END;
$test$;
SET LOCAL ROLE catalogue_mutation_worker;
SELECT pg_temp.must_refuse();
RESET ROLE;
INSERT INTO catalogue_mutation.reviewed_software VALUES
 ('00000000-0000-4000-8000-000000000080','00000000-0000-4000-8000-000000000001',
  now()-interval '10 minutes',now()-interval '1 minute','00000000-0000-4000-8000-000000000031','igdb-fixture',987);
SELECT pg_temp.must_refuse();
DO $test$
BEGIN
  BEGIN
    UPDATE catalogue_mutation.reviewed_software SET valid_until=now()+interval '51 minutes';
    RAISE EXCEPTION 'Accepted an oversized window';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$test$;
UPDATE catalogue_mutation.reviewed_software SET valid_until=now()+interval '10 minutes',
  actor_id='00000000-0000-4000-8000-000000000005';
SELECT pg_temp.must_refuse();
UPDATE catalogue_mutation.reviewed_software SET actor_id='00000000-0000-4000-8000-000000000001';
ALTER TABLE public.games DISABLE TRIGGER scoped_publication_games_update;
SELECT pg_temp.must_refuse();
ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_update;

SET LOCAL ROLE catalogue_mutation_worker;
DO $test$
DECLARE game uuid:='00000000-0000-4000-8000-000000000031';
DECLARE cmd uuid:='00000000-0000-4000-8000-000000000080';
BEGIN
  IF catalogue_mutation.reviewed_software_ready(cmd,'00000000-0000-4000-8000-000000000001',game,'igdb-fixture',987) IS NOT TRUE
    OR catalogue_mutation.reviewed_software_ready(cmd,'00000000-0000-4000-8000-000000000001',game,'igdb-fixture',988)
    OR catalogue_mutation.reviewed_software_ready(cmd,'00000000-0000-4000-8000-000000000005',game,'igdb-fixture',987) THEN
    RAISE EXCEPTION 'Invalid preflight';
  END IF;
  FOR n IN 81..85 LOOP
    BEGIN
      PERFORM catalogue_mutation.withdraw_reviewed_software(('00000000-0000-4000-8000-0000000000'||n)::uuid,game,'igdb-fixture',987);
      RAISE EXCEPTION 'Invalid receipt accepted';
    EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
    END;
  END LOOP;
  BEGIN
    PERFORM catalogue_mutation.withdraw_reviewed_software(cmd,game,'wrong',987);
    RAISE EXCEPTION 'Bad slug accepted';
  EXCEPTION WHEN SQLSTATE 'VG002' THEN NULL;
  END;
  BEGIN
    PERFORM catalogue_mutation.withdraw_reviewed_software(cmd,game,'igdb-fixture',988);
    RAISE EXCEPTION 'Bad app accepted';
  EXCEPTION WHEN SQLSTATE 'VG002' THEN NULL;
  END;
  IF (SELECT w.id FROM catalogue_mutation.withdraw_reviewed_software(cmd,game,'igdb-fixture',987) w) IS DISTINCT FROM game THEN
    RAISE EXCEPTION 'Denied wrong game';
  END IF;
  BEGIN
    PERFORM catalogue_mutation.withdraw_reviewed_software(cmd,game,'igdb-fixture',987);
    RAISE EXCEPTION 'Duplicate accepted';
  EXCEPTION WHEN SQLSTATE 'VG002' THEN NULL;
  END;
END;
$test$;
RESET ROLE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.games WHERE slug='igdb-fixture' AND NOT is_adult AND steam_app_id=987)
   OR NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal WHERE command_id='00000000-0000-4000-8000-000000000080') THEN
    RAISE EXCEPTION 'Software was misclassified or the denial was missing';
  END IF;
END $$;
SET LOCAL ROLE anon;
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.games WHERE slug='igdb-fixture')
     OR EXISTS (SELECT FROM public.game_sources WHERE game_id='00000000-0000-4000-8000-000000000031') THEN
    RAISE EXCEPTION 'Public exposure';
  END IF;
END $$;
RESET ROLE;
ROLLBACK;
DO $$ BEGIN
  IF EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal WHERE command_id='00000000-0000-4000-8000-000000000080') THEN
    RAISE EXCEPTION 'Residual denial after rollback';
  END IF;
END $$;
