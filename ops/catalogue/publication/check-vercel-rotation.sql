-- Run after check-software-withdrawal.sql on an isolated disposable fixture.
\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database() NOT LIKE 'rotation_fixture%' THEN RAISE EXCEPTION 'Disposable database only'; END IF; END $$;
\ir install-vercel-rotation.sql
BEGIN;
CREATE TABLE IF NOT EXISTS public.maintenance_item_due_state(job text,game_id uuid,next_attempt_at timestamptz,failures int,
  compact_at timestamptz,gallery_at timestamptz,gallery_igdb_id bigint,listing_at timestamptz,listing_app_id bigint);
SELECT pg_get_functiondef('catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure) original_guard \gset
DO $test$
DECLARE
  game uuid := '00000000-0000-4000-8000-000000000031';
  synthetic text := '["one","two","three","four","five","six","seven"]';
  query text;
BEGIN
  IF current_database() NOT LIKE 'rotation_fixture%' THEN RAISE EXCEPTION 'Disposable database only'; END IF;
  -- Simulate an incumbent pair in the empty fixture before testing production code.
  ALTER TABLE public.games DISABLE TRIGGER scoped_publication_games_update;
  UPDATE public.games SET rawg_id=101 WHERE id=game;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing fixture'; END IF;
  ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_update;
  PERFORM set_config('verdict.rotation_game',game::text,true),
          set_config('verdict.rotation_lease',now()::text,true),
          set_config('verdict.exclusions',synthetic,true);
  BEGIN
    UPDATE public.games SET is_refreshing='true',refresh_started_at=now()::text WHERE id=game;
    RAISE EXCEPTION 'Incorrect exclusion digest accepted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  -- Bind only synthetic identifiers for positive tests in this rolled-back transaction.
  EXECUTE replace(pg_get_functiondef('catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure),
    '3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d',
    encode(sha256(convert_to(synthetic,'utf8')),'hex'));
  IF catalogue_mutation.software_freeze_valid() THEN RAISE EXCEPTION 'Guard drift accepted'; END IF;
  UPDATE public.games SET is_refreshing='true',refresh_started_at=now()::text WHERE id=game;
  FOREACH query IN ARRAY ARRAY[
    'UPDATE games SET is_refreshing=''true'' WHERE id<>$1',
    'UPDATE games SET slug=''changed'',last_enriched_at=now()::text WHERE id=$1',
    'UPDATE games SET is_adult=true,last_enriched_at=now()::text WHERE id=$1',
    'UPDATE games SET rawg_id=2,last_enriched_at=now()::text WHERE id=$1',
    'UPDATE games SET title=''changed'',last_enriched_at=now()::text WHERE id=$1',
    'UPDATE games SET score=''78'' WHERE id=$1',
    'DELETE FROM games WHERE id=$1',
    'INSERT INTO game_sources(game_id,source_name,source_game_id) VALUES ($1,''rawg'',''101'')'
  ] LOOP
    BEGIN
      EXECUTE query USING game;
      RAISE EXCEPTION 'Guard accepted %',query;
    EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
  END LOOP;
  INSERT INTO public.maintenance_item_due_state(job,game_id,failures,next_attempt_at) VALUES('re-enrich',game,1,now());
  UPDATE games SET score='78',last_enriched_at=now()::text WHERE id=game;
  BEGIN
    UPDATE games SET score='79',last_enriched_at=(now()+interval '1 second')::text WHERE id=game;
    RAISE EXCEPTION 'Duplicate journal write accepted';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF (SELECT score::text FROM public.games WHERE id=game) IS DISTINCT FROM '78' THEN RAISE EXCEPTION 'Journal failed open'; END IF;
  UPDATE public.maintenance_item_due_state SET failures=0 WHERE game_id=game AND job='re-enrich';
  UPDATE catalogue_mutation.rotation_undo j SET due_after=to_jsonb(d)
    FROM public.maintenance_item_due_state d WHERE d.job='re-enrich' AND d.game_id=j.game_id;
  UPDATE games SET is_refreshing='false',refresh_started_at=NULL WHERE id=game;
  PERFORM set_config('verdict.undo_game',game::text,true),set_config('verdict.undo_lease',now()::text,true);
  IF (SELECT applied->>'score' FROM catalogue_mutation.rotation_undo WHERE game_id=game) IS DISTINCT FROM '78'
    THEN RAISE EXCEPTION 'Missing journal'; END IF;
END $test$;
:original_guard;
\ir undo-vercel-refresh.sql
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM catalogue_mutation.rotation_undo WHERE reverted_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Undo was not recorded';
 END IF;
END $$;
ROLLBACK;
\ir restore-vercel-rotation.sql
