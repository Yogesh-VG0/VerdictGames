-- Install and bind the resulting source-control digest to the signed publication
-- workflow before enabling its new-identity mode.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;
-- Supabase's database owner is a role creator, without superuser privileges.
SET LOCAL createrole_self_grant = 'set';

CREATE ROLE catalogue_discovery_materializer NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA public, catalogue_mutation TO catalogue_discovery_materializer;

CREATE TABLE catalogue_mutation.discovery_release (
  run_id uuid PRIMARY KEY,
  game_id uuid NOT NULL UNIQUE,
  slug text NOT NULL UNIQUE,
  generation text NOT NULL UNIQUE CHECK (generation ~ '^[a-f0-9]{64}$'),
  proposal_digest text NOT NULL CHECK (proposal_digest ~ '^[a-f0-9]{64}$'),
  staged_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  published_at timestamptz
);
REVOKE ALL ON catalogue_mutation.discovery_release FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE (published_at) ON catalogue_mutation.discovery_release TO catalogue_discovery_materializer;
GRANT SELECT (id, job_name, status, finished_at, metadata) ON public.scheduler_runs TO catalogue_discovery_materializer;
CREATE POLICY discovery_materializer_receipts ON public.scheduler_runs FOR SELECT TO catalogue_discovery_materializer
  USING (job_name = 'refresh-upcoming-snapshot' AND status = 'success');
GRANT SELECT (id, slug, rawg_id, steam_app_id), INSERT (id, slug, title, rawg_id, steam_app_id, steam_url,
  cover_image, header_image, description, developer, publisher, release_date, release_status, is_provisional,
  verdict_label, monetization, is_free, genres, tags, platforms, created_at) ON public.games TO catalogue_discovery_materializer;
GRANT SELECT (source_name, source_game_id), INSERT (game_id, source_name, source_game_id)
  ON public.game_sources TO catalogue_discovery_materializer;
GRANT SELECT (slug, game_id), INSERT (slug, game_id) ON catalogue_mutation.slug_owner TO catalogue_discovery_materializer;
GRANT EXECUTE ON FUNCTION public.explore_primary_safe(text[],text[],text,text),
  public.explore_early_access(text,text[],text[]), public.explore_public_content_allowed(text[],text[],text,text)
  TO catalogue_discovery_materializer;
CREATE POLICY discovery_materializer_insert ON public.games FOR INSERT TO catalogue_discovery_materializer WITH CHECK (true);
CREATE POLICY discovery_materializer_insert ON public.game_sources FOR INSERT TO catalogue_discovery_materializer WITH CHECK (true);

CREATE OR REPLACE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = 'pg_catalog' AS $guard$
BEGIN
  IF current_user = 'catalogue_discovery_materializer' AND TG_OP = 'INSERT' AND TG_LEVEL = 'STATEMENT'
     AND TG_RELID IN ('public.games'::regclass, 'public.game_sources'::regclass, 'catalogue_mutation.slug_owner'::regclass) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'Catalogue changes require a closed publication window' USING ERRCODE = '55000';
END;
$guard$;

-- The uncorrelated policy read is evaluated once per statement. Preserve the
-- existing withdrawal expression on each route-visible source table.
CREATE FUNCTION catalogue_mutation.pending_discovery_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $pending$
  SELECT ARRAY(SELECT game_id FROM catalogue_mutation.discovery_release WHERE published_at IS NULL)
$pending$;
REVOKE ALL ON FUNCTION catalogue_mutation.pending_discovery_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalogue_mutation.pending_discovery_ids() TO anon, authenticated;

DO $policies$
DECLARE rule record;
DECLARE changed integer := 0;
BEGIN
  FOR rule IN
    SELECT c.relname, pg_get_expr(p.polqual,p.polrelid) AS original,
      CASE WHEN c.relname IN ('games','explore_inputs') THEN 'id' ELSE 'game_id' END AS identity
    FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT p.polpermissive AND p.polcmd='r'
      AND p.polname='scoped_public_catalogue_read' AND c.relname IN
        ('games','game_sources','explore_inputs','player_snapshots','mobile_store_listings')
  LOOP
    EXECUTE format('ALTER POLICY scoped_public_catalogue_read ON public.%I USING ((%s) AND %I <> ALL ((SELECT catalogue_mutation.pending_discovery_ids())::uuid[]))',
      rule.relname,rule.original,rule.identity);
    changed := changed + 1;
  END LOOP;
  IF changed <> 5 THEN RAISE EXCEPTION 'The exact scoped read policies are required'; END IF;
END;
$policies$;

CREATE FUNCTION catalogue_mutation.materialize_discovery_identity(p_run uuid, p_game uuid, p_generation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $publish$
DECLARE source jsonb;
DECLARE item jsonb;
DECLARE saved catalogue_mutation.discovery_release%ROWTYPE;
DECLARE candidate_slug text;
DECLARE rawg integer;
DECLARE steam integer;
DECLARE release_day date;
DECLARE observed_at timestamptz;
DECLARE header_image text;
DECLARE provisional boolean;
DECLARE cost text;
BEGIN
  IF p_run IS NULL OR p_game IS NULL OR p_generation IS NULL OR p_generation !~ '^[a-f0-9]{64}$'
     OR NOT pg_catalog.pg_try_advisory_xact_lock(1464297291, 41603) THEN
    RAISE EXCEPTION 'Invalid or busy scoped discovery command';
  END IF;
  SELECT * INTO saved FROM catalogue_mutation.discovery_release WHERE run_id=p_run;
  IF FOUND THEN
    IF (saved.game_id,saved.generation) IS DISTINCT FROM (p_game,p_generation) THEN
      RAISE EXCEPTION 'Discovery retry changed the signed identity';
    END IF;
    RETURN pg_catalog.to_jsonb(saved);
  END IF;
  IF EXISTS (SELECT 1 FROM catalogue_mutation.discovery_release WHERE published_at IS NULL) THEN
    RAISE EXCEPTION 'A discovery release is already pending';
  END IF;
  SELECT metadata->'qualified_identity',finished_at INTO source,observed_at FROM public.scheduler_runs
  WHERE id=p_run AND job_name='refresh-upcoming-snapshot' AND status='success'
    AND finished_at BETWEEN pg_catalog.statement_timestamp()-interval '24 hours' AND pg_catalog.statement_timestamp();
  item := source->'record';
  candidate_slug := item->>'slug';
  IF source->>'state' IS DISTINCT FROM 'qualified-private-proposal' OR coalesce(source->>'digest','') !~ '^[a-f0-9]{64}$'
     OR coalesce(candidate_slug,'') !~ '^[a-z0-9-]{1,100}$' OR coalesce(item->>'title','') = ''
     OR length(item->>'title') > 160 OR coalesce(item->>'rawg_id','') !~ '^[1-9][0-9]{0,9}$'
     OR coalesce(item->>'steam_app_id','') !~ '^[1-9][0-9]{0,9}$' OR item->>'igdb_id' IS NOT NULL
     OR pg_catalog.pg_column_size(item) > 24000 THEN
    RAISE EXCEPTION 'Discovery requires a recent qualified provider receipt';
  END IF;
  rawg := (item->>'rawg_id')::integer;
  steam := (item->>'steam_app_id')::integer;
  IF source->'mappings' IS DISTINCT FROM pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array('rawg',rawg::text),
     pg_catalog.jsonb_build_array('steam',steam::text)) THEN
    RAISE EXCEPTION 'Discovery provider mappings changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.games g WHERE g.id=p_game OR g.slug=candidate_slug OR g.rawg_id=rawg OR g.steam_app_id=steam)
     OR EXISTS (SELECT 1 FROM catalogue_mutation.slug_owner a WHERE a.slug=candidate_slug OR a.game_id=p_game)
     OR EXISTS (SELECT 1 FROM public.game_sources m WHERE (source_name,source_game_id) IN (('rawg',rawg::text),('steam',steam::text))) THEN
    RAISE EXCEPTION 'The canonical identity, alias or provider mapping already has an owner';
  END IF;
  release_day := (item->>'release_date')::date;
  provisional := release_day IS NULL OR release_day > (observed_at AT TIME ZONE 'UTC')::date;
  cost := CASE item->>'is_free' WHEN 'true' THEN 'Free' WHEN 'false' THEN 'Paid' ELSE 'Unknown' END;
  header_image := coalesce(item->>'header_image','');
  INSERT INTO catalogue_mutation.discovery_release(run_id,game_id,slug,generation,proposal_digest)
    VALUES(p_run,p_game,candidate_slug,p_generation,source->>'digest') RETURNING * INTO saved;
  INSERT INTO public.games(id,slug,title,rawg_id,steam_app_id,steam_url,cover_image,header_image,description,
    developer,publisher,release_date,release_status,is_provisional,verdict_label,monetization,is_free,genres,tags,platforms,created_at)
    VALUES(p_game,candidate_slug,item->>'title',rawg,steam,'https://store.steampowered.com/app/'||steam||'/',header_image,header_image,
      left(coalesce(item->>'description',''),4000),left(coalesce(item->>'developer',''),512),left(coalesce(item->>'publisher',''),512),
      release_day,CASE WHEN provisional THEN 'upcoming' ELSE 'released' END,provisional,
      CASE WHEN provisional THEN 'COMING SOON' ELSE 'NOT YET RATED' END,cost,CASE WHEN cost='Unknown' THEN NULL ELSE cost='Free' END,
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'genres')),
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'tags')),
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'platforms')),observed_at);
  INSERT INTO public.game_sources(game_id,source_name,source_game_id)
    VALUES(p_game,'rawg',rawg::text),(p_game,'steam',steam::text);
  INSERT INTO catalogue_mutation.slug_owner(slug,game_id) VALUES(candidate_slug,p_game);
  RETURN pg_catalog.to_jsonb(saved);
END;
$publish$;

CREATE FUNCTION catalogue_mutation.accept_discovery_identity(p_run uuid, p_game uuid, p_generation text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $accept$
  WITH accepted AS (
    UPDATE catalogue_mutation.discovery_release SET published_at=coalesce(published_at,pg_catalog.statement_timestamp())
    WHERE run_id=p_run AND game_id=p_game AND generation=p_generation RETURNING game_id
  ) SELECT EXISTS (SELECT 1 FROM accepted)
$accept$;

-- Execute through the existing protected operator connection. The restricted
-- publisher reader and all browser/API roles retain their current grants.
GRANT CREATE ON SCHEMA catalogue_mutation TO catalogue_discovery_materializer;
ALTER FUNCTION catalogue_mutation.materialize_discovery_identity(uuid,uuid,text) OWNER TO catalogue_discovery_materializer;
ALTER FUNCTION catalogue_mutation.accept_discovery_identity(uuid,uuid,text) OWNER TO catalogue_discovery_materializer;
REVOKE CREATE ON SCHEMA catalogue_mutation FROM catalogue_discovery_materializer;
SET LOCAL ROLE catalogue_discovery_materializer;
REVOKE ALL ON FUNCTION catalogue_mutation.materialize_discovery_identity(uuid,uuid,text),
  catalogue_mutation.accept_discovery_identity(uuid,uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.materialize_discovery_identity(uuid,uuid,text),
  catalogue_mutation.accept_discovery_identity(uuid,uuid,text) TO postgres;
RESET ROLE;
REVOKE SET OPTION FOR catalogue_discovery_materializer FROM postgres;
COMMIT;
