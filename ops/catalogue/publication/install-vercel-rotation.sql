-- Owner transaction only. Journal contains only changes to public game fields and refresh checkpoints.
BEGIN;
SET LOCAL lock_timeout='200ms';
SET LOCAL statement_timeout='1800ms';
SET LOCAL search_path=pg_catalog;
DO $verify$
BEGIN
 IF NOT catalogue_mutation.software_freeze_valid() OR
   (SELECT encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')
    FROM pg_proc WHERE oid='catalogue_mutation.software_freeze_valid()'::regprocedure)
   IS DISTINCT FROM 'e9dafb807d2b5235f67542616bc64232d0d0f96b16c32ee757a2903f132a0ec3' THEN
   RAISE EXCEPTION 'Unexpected publication guards';
 END IF;
END $verify$;
CREATE TABLE catalogue_mutation.rotation_undo (
  game_id uuid NOT NULL, lease timestamptz NOT NULL,
  identity_keys jsonb NOT NULL, prior jsonb NOT NULL, applied jsonb NOT NULL,
  due_before jsonb, due_after jsonb, reverted_at timestamptz,
  PRIMARY KEY(game_id,lease)
);
ALTER TABLE catalogue_mutation.rotation_undo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON catalogue_mutation.rotation_undo FROM PUBLIC;
DO $acl$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON catalogue_mutation.rotation_undo FROM %I',r);
  END LOOP;
END $acl$;
CREATE OR REPLACE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path='pg_catalog' AS $guard$
BEGIN
  -- Transaction-local scope is an additional bound, never a privilege grant.
  IF current_user='postgres' AND session_user='postgres' AND TG_RELID='public.games'::regclass
     AND TG_OP='UPDATE' AND TG_LEVEL='ROW' THEN
    IF OLD.id::text = current_setting('verdict.rotation_game',true)
       AND OLD.is_adult IS FALSE AND NEW.is_adult IS FALSE
       AND encode(sha256(convert_to(current_setting('verdict.exclusions',true),'UTF8')),'hex')
         ='3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d'
       AND NOT (current_setting('verdict.exclusions',true)::jsonb ? OLD.id::text) THEN
      -- Claim and release can only change lease fields and the automatic revision.
      IF (to_jsonb(OLD)-ARRAY['is_refreshing','refresh_started_at','updated_at'])
        = (to_jsonb(NEW)-ARRAY['is_refreshing','refresh_started_at','updated_at']) THEN
        RETURN NULL;
      END IF;
      IF OLD.is_refreshing::boolean IS TRUE AND OLD.refresh_started_at::timestamptz
          = current_setting('verdict.rotation_lease',true)::timestamptz
         AND OLD.refresh_started_at::timestamptz BETWEEN now()-interval '10 minutes' AND now()+interval '30 seconds'
         AND NEW.last_enriched_at::timestamptz BETWEEN OLD.refresh_started_at::timestamptz AND now()+interval '30 seconds'
         AND NEW.last_enriched_at IS DISTINCT FROM OLD.last_enriched_at
         AND (to_jsonb(OLD)-ARRAY['updated_at','platforms', 'score', 'verdict_label', 'review_count', 'steam_positive_count',
  'steam_total_count', 'community_score', 'critic_score', 'critic_source_count',
  'confidence', 'verdict_score', 'user_score', 'steam_rating_label', 'score_source',
  'price_current', 'price_currency', 'is_free', 'monetization',
  'igdb_rating', 'igdb_summary', 'wikipedia_url', 'wikipedia_excerpt',
  'metacritic_url', 'website_url', 'reddit_url', 'rawg_metacritic', 'rawg_rating',
  'hltb_main', 'hltb_extras', 'hltb_completionist', 'hltb_last_fetched',
  'last_enriched_at', 'enrichment_sources'])
           = (to_jsonb(NEW)-ARRAY['updated_at','platforms', 'score', 'verdict_label', 'review_count', 'steam_positive_count',
  'steam_total_count', 'community_score', 'critic_score', 'critic_source_count',
  'confidence', 'verdict_score', 'user_score', 'steam_rating_label', 'score_source',
  'price_current', 'price_currency', 'is_free', 'monetization',
  'igdb_rating', 'igdb_summary', 'wikipedia_url', 'wikipedia_excerpt',
  'metacritic_url', 'website_url', 'reddit_url', 'rawg_metacritic', 'rawg_rating',
  'hltb_main', 'hltb_extras', 'hltb_completionist', 'hltb_last_fetched',
  'last_enriched_at', 'enrichment_sources'])
         AND OLD.rawg_id>0 AND OLD.igdb_id>0
         AND (OLD.id,OLD.slug,OLD.rawg_id,OLD.igdb_id,OLD.steam_app_id,OLD.is_refreshing,OLD.refresh_started_at,
              OLD.title,OLD.subtitle,OLD.description,OLD.genres,OLD.tags,OLD.developer,OLD.publisher,OLD.release_status,
              OLD.is_provisional,OLD.cover_image,OLD.header_image,OLD.screenshots,OLD.trailer_url,OLD.trailer_thumbnail,
              OLD.explore_primary_safe,OLD.created_at,OLD.manual_score,OLD.is_featured_manual,OLD.is_trending_manual)
           IS NOT DISTINCT FROM
             (NEW.id,NEW.slug,NEW.rawg_id,NEW.igdb_id,NEW.steam_app_id,NEW.is_refreshing,NEW.refresh_started_at,
              NEW.title,NEW.subtitle,NEW.description,NEW.genres,NEW.tags,NEW.developer,NEW.publisher,NEW.release_status,
              NEW.is_provisional,NEW.cover_image,NEW.header_image,NEW.screenshots,NEW.trailer_url,NEW.trailer_thumbnail,
              NEW.explore_primary_safe,NEW.created_at,NEW.manual_score,NEW.is_featured_manual,NEW.is_trending_manual)
         AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal WHERE game_id=OLD.id) THEN
        IF pg_total_relation_size('catalogue_mutation.rotation_undo') > 33554432 THEN
          RAISE EXCEPTION 'Enrichment journal requires capacity review';
        END IF;
        INSERT INTO catalogue_mutation.rotation_undo(game_id,lease,identity_keys,prior,applied,due_before)
        SELECT OLD.id,OLD.refresh_started_at::timestamptz,
          jsonb_build_array(OLD.slug,OLD.rawg_id,OLD.igdb_id,OLD.steam_app_id),
          jsonb_object_agg(x.key,x.value),jsonb_object_agg(x.key,y.value),
          (SELECT to_jsonb(d) FROM public.maintenance_item_due_state d WHERE d.job='re-enrich' AND d.game_id=OLD.id)
        FROM jsonb_each(to_jsonb(OLD)) x JOIN jsonb_each(to_jsonb(NEW)) y USING(key)
        WHERE x.key<>'updated_at' AND x.value IS DISTINCT FROM y.value;
        RETURN NULL;
      END IF;
    END IF;
  END IF;
  IF current_user = 'catalogue_discovery_materializer' AND TG_OP = 'INSERT' AND TG_LEVEL = 'STATEMENT'
     AND TG_RELID IN ('public.games'::regclass, 'public.game_sources'::regclass, 'catalogue_mutation.slug_owner'::regclass) THEN
    RETURN NULL;
  END IF;
  -- Statement triggers on mapping tables have no game row fields.
  IF TG_LEVEL <> 'ROW' OR TG_RELID <> 'public.games'::regclass THEN
    RAISE EXCEPTION 'Catalogue changes require a closed publication window' USING ERRCODE='55000';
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
      ='ed245efe97734f3fab7fa0e60418582d5fbce91b000030c2bb22d84d19993a4b'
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
