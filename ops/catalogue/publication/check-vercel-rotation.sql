-- Run after check-software-withdrawal.sql on an isolated disposable fixture.
\set ON_ERROR_STOP on
DO $$ BEGIN IF current_database() NOT LIKE 'rotation_fixture%' THEN RAISE EXCEPTION 'Disposable database only'; END IF; END $$;
\ir install-vercel-rotation.sql
BEGIN;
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
  UPDATE games SET score='78',last_enriched_at=now()::text WHERE id=game;
  UPDATE games SET is_refreshing='false',refresh_started_at=NULL WHERE id=game;
END $test$;
ROLLBACK;
\ir restore-vercel-rotation.sql
