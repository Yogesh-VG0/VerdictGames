-- Qualify the resulting source controls before enabling the IGDB storefront lane.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;

GRANT SELECT (igdb_id), INSERT (igdb_id) ON public.games TO catalogue_discovery_materializer;
GRANT INSERT (source_url) ON public.game_sources TO catalogue_discovery_materializer;

CREATE FUNCTION catalogue_mutation.materialize_igdb_discovery_identity(p_run uuid, p_game uuid, p_generation text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $publish$
DECLARE source jsonb;
DECLARE item jsonb;
DECLARE saved catalogue_mutation.discovery_release%ROWTYPE;
DECLARE candidate_slug text;
DECLARE igdb integer;
DECLARE steam integer;
DECLARE store_provider text;
DECLARE store_id text;
DECLARE store_url text;
DECLARE release_day date;
DECLARE observed_at timestamptz;
DECLARE provisional boolean;
DECLARE cost text;
BEGIN
  IF p_run IS NULL OR p_game IS NULL OR p_generation IS NULL OR p_generation !~ '^[a-f0-9]{64}$'
     OR NOT pg_catalog.pg_try_advisory_xact_lock(1464297291, 41603) THEN
    RAISE EXCEPTION 'Invalid or busy scoped discovery command';
  END IF;
  SELECT * INTO saved FROM catalogue_mutation.discovery_release WHERE run_id=p_run;
  IF FOUND THEN
    IF (saved.game_id,saved.generation) IS DISTINCT FROM (p_game,p_generation)
       OR NOT EXISTS (SELECT 1 FROM public.games WHERE id=p_game AND rawg_id IS NULL AND igdb_id IS NOT NULL) THEN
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
     OR length(item->>'title') > 160 OR item->'rawg_id' IS DISTINCT FROM 'null'::jsonb
     OR coalesce(item->>'igdb_id','') !~ '^[1-9][0-9]{0,9}$'
     OR coalesce(item->>'release_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     OR coalesce(item->>'header_image','') !~ '^https://images[.]igdb[.]com/igdb/image/upload/t_(1080p|720p|screenshot_huge|screenshot_big|screenshot_med)/[a-zA-Z0-9_]{1,128}[.]jpg$'
     OR coalesce(item->>'cover_image','') !~ '^https://images[.]igdb[.]com/igdb/image/upload/t_cover_big_2x/[a-zA-Z0-9_]{1,128}[.]jpg$'
     OR coalesce(item->>'developer','') = '' OR coalesce(item->>'publisher','') = ''
     OR pg_catalog.pg_column_size(item) > 24000 THEN
    RAISE EXCEPTION 'Discovery requires a recent qualified IGDB and storefront receipt';
  END IF;
  IF public.explore_public_content_allowed(
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'tags')),
    ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'genres')),
    item->>'description',item->>'title') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'The proposed discovery does not satisfy public eligibility';
  END IF;
  igdb := (item->>'igdb_id')::integer;
  IF item->'steam_app_id' = 'null'::jsonb AND item->'steam_url' = 'null'::jsonb
     AND item#>>'{console_store,provider}' = 'nintendo'
     AND item#>>'{console_store,id}' ~ '^700100[0-9]{8}$'
     AND item#>>'{console_store,url}' ~ '^https://www[.]nintendo[.]com/us/store/products/[a-z0-9-]+/$'
     AND item#>>'{console_store,platform}' IN ('Nintendo Switch','Nintendo Switch 2')
     AND item->'platforms' = pg_catalog.jsonb_build_array(item#>>'{console_store,platform}')
     AND item->>'release_date' = item#>>'{console_store,releaseDate}' THEN
    store_provider := 'nintendo';
    store_id := item#>>'{console_store,id}';
    store_url := item#>>'{console_store,url}';
  ELSIF coalesce(item->>'steam_app_id','') ~ '^[1-9][0-9]{0,9}$' AND item->>'console_store' IS NULL
     AND item->'platforms' @> '["PC"]'::jsonb THEN
    steam := (item->>'steam_app_id')::integer;
    store_provider := 'steam';
    store_id := steam::text;
    store_url := 'https://store.steampowered.com/app/'||steam||'/';
  ELSE
    RAISE EXCEPTION 'Discovery does not have a qualified storefront';
  END IF;
  IF source->'mappings' IS DISTINCT FROM pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_array('igdb',igdb::text),
     pg_catalog.jsonb_build_array(store_provider,store_id)) THEN
    RAISE EXCEPTION 'Discovery provider mappings changed';
  END IF;
  IF EXISTS (SELECT 1 FROM public.games g WHERE g.id=p_game OR g.slug=candidate_slug OR g.igdb_id=igdb OR g.steam_app_id=steam)
     OR EXISTS (SELECT 1 FROM catalogue_mutation.slug_owner a WHERE a.slug=candidate_slug OR a.game_id=p_game)
     OR EXISTS (SELECT 1 FROM public.game_sources m WHERE (source_name,source_game_id) IN (('igdb',igdb::text),(store_provider,store_id))) THEN
    RAISE EXCEPTION 'The canonical identity, alias or provider mapping already has an owner';
  END IF;
  release_day := (item->>'release_date')::date;
  provisional := release_day > (observed_at AT TIME ZONE 'UTC')::date;
  IF item->>'release_status' IS DISTINCT FROM (CASE WHEN provisional THEN 'upcoming' ELSE 'released' END) THEN
    RAISE EXCEPTION 'Discovery release status does not match its observation';
  END IF;
  cost := CASE item->>'is_free' WHEN 'true' THEN 'Free' WHEN 'false' THEN 'Paid' ELSE 'Unknown' END;
  INSERT INTO catalogue_mutation.discovery_release(run_id,game_id,slug,generation,proposal_digest)
    VALUES(p_run,p_game,candidate_slug,p_generation,source->>'digest') RETURNING * INTO saved;
  INSERT INTO public.games(id,slug,title,igdb_id,steam_app_id,steam_url,cover_image,header_image,description,
    developer,publisher,release_date,release_status,is_provisional,verdict_label,monetization,is_free,genres,tags,platforms,created_at)
    VALUES(p_game,candidate_slug,item->>'title',igdb,steam,CASE WHEN steam IS NOT NULL THEN store_url END,
      item->>'cover_image',item->>'header_image',left(coalesce(item->>'description',''),4000),
      left(item->>'developer',512),left(item->>'publisher',512),release_day,item->>'release_status',provisional,
      CASE WHEN provisional THEN 'COMING SOON' ELSE 'NOT YET RATED' END,cost,CASE WHEN cost='Unknown' THEN NULL ELSE cost='Free' END,
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'genres')),
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'tags')),
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(item->'platforms')),observed_at);
  INSERT INTO public.game_sources(game_id,source_name,source_game_id,source_url)
    VALUES(p_game,'igdb',igdb::text,NULL),(p_game,store_provider,store_id,store_url);
  INSERT INTO catalogue_mutation.slug_owner(slug,game_id) VALUES(candidate_slug,p_game);
  RETURN pg_catalog.to_jsonb(saved);
END;
$publish$;

REVOKE ALL ON FUNCTION catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT catalogue_discovery_materializer TO postgres WITH SET TRUE;
GRANT CREATE ON SCHEMA catalogue_mutation TO catalogue_discovery_materializer;
ALTER FUNCTION catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text) OWNER TO catalogue_discovery_materializer;
REVOKE CREATE ON SCHEMA catalogue_mutation FROM catalogue_discovery_materializer;
SET LOCAL ROLE catalogue_discovery_materializer;
GRANT EXECUTE ON FUNCTION catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text) TO postgres;
RESET ROLE;
REVOKE SET OPTION FOR catalogue_discovery_materializer FROM postgres;
COMMIT;
