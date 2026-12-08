\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
GRANT anon, authenticated TO postgres WITH SET TRUE;
CREATE SCHEMA catalogue_mutation;
REVOKE ALL ON SCHEMA catalogue_mutation FROM PUBLIC;

CREATE TABLE public.games(id uuid PRIMARY KEY, slug text NOT NULL UNIQUE, title text NOT NULL, rawg_id integer, igdb_id integer,
  steam_app_id integer, steam_url text, cover_image text, header_image text, description text, developer text,
  publisher text, release_date date, release_status text, is_provisional boolean, verdict_label text, monetization text,
  is_free boolean, genres text[], tags text[], platforms text[], created_at timestamptz);
CREATE TABLE public.game_sources(game_id uuid REFERENCES public.games, source_name text, source_game_id text, source_url text,
  PRIMARY KEY (source_name, source_game_id));
CREATE TABLE catalogue_mutation.slug_owner(slug text PRIMARY KEY, game_id uuid NOT NULL);
CREATE TABLE public.explore_inputs(id uuid PRIMARY KEY REFERENCES public.games);
CREATE TABLE public.player_snapshots(game_id uuid REFERENCES public.games);
CREATE TABLE public.mobile_store_listings(game_id uuid REFERENCES public.games);
CREATE TABLE public.scheduler_runs(id uuid PRIMARY KEY, job_name text, status text, finished_at timestamptz, metadata jsonb);
ALTER TABLE public.scheduler_runs ENABLE ROW LEVEL SECURITY;

DO $fixture$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['games','game_sources','explore_inputs','player_snapshots','mobile_store_listings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY catalogue_baseline ON public.%I FOR SELECT USING (true)', name);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', name);
    EXECUTE format('CREATE POLICY scoped_public_catalogue_read ON public.%I AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (%I <> %L::uuid)',
      name, CASE WHEN name IN ('games','explore_inputs') THEN 'id' ELSE 'game_id' END, '00000000-0000-4000-8000-000000000050');
  END LOOP;
END;
$fixture$;

INSERT INTO public.games(id,slug,title) VALUES
  ('00000000-0000-4000-8000-000000000040','incumbent','Incumbent'),
  ('00000000-0000-4000-8000-000000000050','withdrawn','Withdrawn');
CREATE FUNCTION public.record_explore_fixture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN INSERT INTO public.explore_inputs VALUES (NEW.id); RETURN NULL; END;
$$;
CREATE TRIGGER explore_fixture AFTER INSERT ON public.games FOR EACH ROW EXECUTE FUNCTION public.record_explore_fixture();
CREATE FUNCTION public.explore_public_content_allowed(text[],text[],text,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION public.explore_primary_safe(text[],text[],text,text) RETURNS boolean LANGUAGE sql
AS $$ SELECT public.explore_public_content_allowed($1,$2,$3,$4) $$;
CREATE FUNCTION public.explore_early_access(text,text[],text[]) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
REVOKE ALL ON FUNCTION public.explore_primary_safe(text[],text[],text,text), public.explore_early_access(text,text[],text[]),
  public.explore_public_content_allowed(text[],text[],text,text) FROM PUBLIC;
CREATE FUNCTION public.classify_explore_fixture() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM public.explore_primary_safe(NEW.tags,NEW.genres,NEW.description,NEW.title);
  PERFORM public.explore_early_access(NEW.release_status,NEW.tags,NEW.genres);
  RETURN NEW;
END;
$$;
CREATE TRIGGER classify_explore_fixture BEFORE INSERT ON public.games FOR EACH ROW EXECUTE FUNCTION public.classify_explore_fixture();
CREATE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path='pg_catalog' AS $$
BEGIN RAISE EXCEPTION 'Catalogue changes require a closed publication window' USING ERRCODE='55000'; END;
$$;
CREATE TRIGGER scoped_publication_games_membership BEFORE INSERT OR DELETE OR TRUNCATE ON public.games
FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
CREATE TRIGGER scoped_publication_games_update AFTER UPDATE ON public.games
FOR EACH ROW EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
CREATE TRIGGER scoped_publication_alias BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON catalogue_mutation.slug_owner
FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
CREATE TRIGGER scoped_publication_provider BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.game_sources
FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
CREATE TRIGGER scoped_publication_store BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.mobile_store_listings
FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();

INSERT INTO public.scheduler_runs VALUES ('00000000-0000-4000-8000-000000000010','refresh-upcoming-snapshot','success',now(),
  '{"qualified_identity":{"state":"qualified-private-proposal","digest":"5555555555555555555555555555555555555555555555555555555555555555",
  "mappings":[["rawg","123"],["steam","456"]],"record":{"slug":"test-game","title":"Test Game","rawg_id":123,"steam_app_id":456,
  "is_free":false,"release_date":"2026-11-30","genres":["Action"],"tags":[],"platforms":["PC"]}}}');

\ir install-discovery-materializer.sql

DO $test$
DECLARE receipt jsonb;
DECLARE p_run constant uuid := '00000000-0000-4000-8000-000000000010';
DECLARE p_game constant uuid := '00000000-0000-4000-8000-000000000020';
DECLARE p_generation constant text := repeat('a',64);
BEGIN
  IF has_function_privilege('anon','catalogue_mutation.materialize_discovery_identity(uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','catalogue_mutation.accept_discovery_identity(uuid,uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'API roles reached the operator functions';
  END IF;
  BEGIN
    INSERT INTO public.games(id,slug,title) VALUES ('00000000-0000-4000-8000-000000000011','raw-insert','Raw insert');
    RAISE EXCEPTION 'Direct writes escaped the original guard';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  receipt := catalogue_mutation.materialize_discovery_identity(p_run,p_game,p_generation);
  IF receipt->>'game_id' <> p_game::text OR receipt->>'published_at' IS NOT NULL
     OR receipt IS DISTINCT FROM catalogue_mutation.materialize_discovery_identity(p_run,p_game,p_generation)
     OR (SELECT count(*) FROM public.game_sources WHERE game_id=p_game) <> 2
     OR NOT EXISTS(SELECT FROM catalogue_mutation.slug_owner WHERE slug='test-game' AND game_id=p_game) THEN
    RAISE EXCEPTION 'The exact private staging transaction did not persist';
  END IF;
  IF catalogue_mutation.accept_discovery_identity(p_run,p_game,repeat('c',64)) THEN
    RAISE EXCEPTION 'A different generation exposed the identity';
  END IF;
END;
$test$;

SET ROLE anon;
DO $$
BEGIN
  IF (SELECT array_agg(slug) FROM public.games) IS DISTINCT FROM ARRAY['incumbent'] OR
     EXISTS(SELECT FROM public.game_sources) OR EXISTS(SELECT FROM public.explore_inputs) THEN
    RAISE EXCEPTION 'Pending or withdrawn records became visible';
  END IF;
END;
$$;
RESET ROLE;

SELECT catalogue_mutation.accept_discovery_identity('00000000-0000-4000-8000-000000000010',
  '00000000-0000-4000-8000-000000000020',repeat('a',64));
SET ROLE authenticated;
DO $$
BEGIN
  IF (SELECT array_agg(slug ORDER BY slug) FROM public.games) IS DISTINCT FROM ARRAY['incumbent','test-game']
     OR (SELECT count(*) FROM public.game_sources) <> 2 OR (SELECT count(*) FROM public.explore_inputs) <> 1 THEN
    RAISE EXCEPTION 'Scoped public acceptance did not preserve the incumbent and its denials';
  END IF;
END;
$$;
RESET ROLE;

\ir upgrade-igdb-discovery-materializer.sql

INSERT INTO public.scheduler_runs VALUES ('00000000-0000-4000-8000-000000000030','refresh-upcoming-snapshot','success',now(),
  '{"qualified_identity":{"state":"qualified-private-proposal","digest":"6666666666666666666666666666666666666666666666666666666666666666",
  "mappings":[["igdb","789"],["steam","987"]],"record":{"slug":"igdb-fixture","title":"IGDB Fixture","rawg_id":null,"igdb_id":789,"steam_app_id":987,
  "cover_image":"https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co123.jpg",
  "header_image":"https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc123.jpg",
  "developer":"Fixture Studio","publisher":"Fixture Publisher","is_free":false,"release_date":"2020-11-30","release_status":"released",
  "genres":["Action"],"tags":[],"platforms":["PC"]}}}');

DO $test$
DECLARE receipt jsonb;
DECLARE p_run constant uuid := '00000000-0000-4000-8000-000000000030';
DECLARE p_game constant uuid := '00000000-0000-4000-8000-000000000031';
DECLARE p_generation constant text := repeat('d',64);
BEGIN
  IF has_function_privilege('anon','catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('authenticated','catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)','EXECUTE')
     OR has_function_privilege('service_role','catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'API roles reached the IGDB discovery operator';
  END IF;
  receipt := catalogue_mutation.materialize_igdb_discovery_identity(p_run,p_game,p_generation);
  IF receipt->>'igdb_id' IS NOT NULL OR receipt->>'game_id' <> p_game::text OR receipt->>'published_at' IS NOT NULL
     OR receipt IS DISTINCT FROM catalogue_mutation.materialize_igdb_discovery_identity(p_run,p_game,p_generation)
     OR NOT EXISTS (SELECT FROM public.games WHERE id=p_game AND rawg_id IS NULL AND igdb_id=789 AND steam_app_id=987)
     OR (SELECT array_agg(source_name ORDER BY source_name) FROM public.game_sources WHERE game_id=p_game) IS DISTINCT FROM ARRAY['igdb','steam']
     OR catalogue_mutation.accept_discovery_identity(p_run,p_game,repeat('e',64)) THEN
    RAISE EXCEPTION 'The exact IGDB identity was not privately staged';
  END IF;
END;
$test$;

SET ROLE anon;
DO $test$
BEGIN
  IF EXISTS (SELECT FROM public.games WHERE igdb_id=789) OR EXISTS (SELECT FROM public.game_sources WHERE source_name='igdb') THEN
    RAISE EXCEPTION 'The unaccepted IGDB identity became public';
  END IF;
END;
$test$;
RESET ROLE;
SELECT catalogue_mutation.accept_discovery_identity('00000000-0000-4000-8000-000000000030',
  '00000000-0000-4000-8000-000000000031',repeat('d',64));
SET ROLE anon;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT FROM public.games WHERE igdb_id=789) OR NOT EXISTS (SELECT FROM public.game_sources WHERE source_name='igdb')
     OR EXISTS (SELECT FROM public.games WHERE slug='withdrawn') THEN
    RAISE EXCEPTION 'The exact acceptance did not preserve existing visibility';
  END IF;
END;
$test$;
RESET ROLE;

INSERT INTO public.scheduler_runs VALUES ('00000000-0000-4000-8000-000000000032','refresh-upcoming-snapshot','success',now(),
  '{"qualified_identity":{"state":"qualified-private-proposal","digest":"7777777777777777777777777777777777777777777777777777777777777777",
  "mappings":[["igdb","790"],["nintendo","70010000135071"]],"record":{"slug":"console-fixture","title":"Console Fixture",
  "rawg_id":null,"igdb_id":790,"steam_app_id":null,"steam_url":null,
  "cover_image":"https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co123.jpg",
  "header_image":"https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc123.jpg",
  "developer":"Fixture Studio","publisher":"Nintendo","is_free":false,"release_date":"2020-11-30","release_status":"released",
  "console_store":{"provider":"nintendo","id":"70010000135071","url":"https://www.nintendo.com/us/store/products/console-fixture-switch-2/",
  "releaseDate":"2020-11-30","platform":"Nintendo Switch 2"},"genres":["Action"],"tags":[],"platforms":["Nintendo Switch 2"]}}}');
DO $test$
DECLARE r constant uuid := '00000000-0000-4000-8000-000000000032';
DECLARE g constant uuid := '00000000-0000-4000-8000-000000000033';
DECLARE release constant text := repeat('f',64);
DECLARE receipt jsonb;
BEGIN
  receipt := catalogue_mutation.materialize_igdb_discovery_identity(r,g,release);
  IF receipt->>'game_id' IS DISTINCT FROM g::text OR receipt->>'published_at' IS NOT NULL OR
     receipt IS DISTINCT FROM catalogue_mutation.materialize_igdb_discovery_identity(r,g,release) OR
     catalogue_mutation.accept_discovery_identity(r,g,repeat('e',64)) OR
     NOT EXISTS (SELECT FROM public.games WHERE id=g AND rawg_id IS NULL AND steam_app_id IS NULL AND steam_url IS NULL AND igdb_id=790) OR
     (SELECT array_agg(source_name ORDER BY source_name) FROM public.game_sources WHERE game_id=g) IS DISTINCT FROM ARRAY['igdb','nintendo'] OR
     NOT EXISTS (SELECT FROM public.game_sources WHERE game_id=g AND source_name='nintendo' AND source_game_id='70010000135071'
       AND source_url='https://www.nintendo.com/us/store/products/console-fixture-switch-2/') THEN
    RAISE EXCEPTION 'Console identity or scope changed while staging';
  END IF;
END;
$test$;

SET ROLE authenticated;
DO $test$
BEGIN
  IF EXISTS (SELECT FROM public.games WHERE igdb_id=790) OR EXISTS (SELECT FROM public.game_sources WHERE source_name='nintendo') THEN
    RAISE EXCEPTION 'The unaccepted console edition became public';
  END IF;
END;
$test$;
RESET ROLE;
SELECT catalogue_mutation.accept_discovery_identity('00000000-0000-4000-8000-000000000032',
  '00000000-0000-4000-8000-000000000033',repeat('f',64));
SET ROLE anon;
DO $test$
BEGIN
  IF NOT EXISTS (SELECT FROM public.games WHERE igdb_id=790 AND steam_app_id IS NULL)
     OR NOT EXISTS (SELECT FROM public.game_sources WHERE source_name='nintendo')
     OR EXISTS (SELECT FROM public.games WHERE slug='withdrawn') THEN
    RAISE EXCEPTION 'The exact console acceptance did not preserve visibility or provider evidence';
  END IF;
END;
$test$;
RESET ROLE;
