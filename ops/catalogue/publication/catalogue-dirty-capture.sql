-- Staged projected-game capture. The sitemap source has its own independent fence.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

CREATE SCHEMA catalogue_dirty;
REVOKE ALL ON SCHEMA catalogue_dirty FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE catalogue_dirty.game_keys (
  writer_xid xid8 NOT NULL,
  game_id uuid NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (writer_xid, game_id)
);

CREATE FUNCTION catalogue_dirty.record_game_key() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $capture$
DECLARE
  prior_key uuid;
  next_key uuid;
  owner_xid xid8 := pg_current_xact_id();
BEGIN
  IF TG_TABLE_NAME = 'games' THEN
    IF TG_OP <> 'INSERT' THEN prior_key := OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN next_key := NEW.id; END IF;
  ELSE
    IF TG_OP <> 'INSERT' THEN prior_key := OLD.game_id; END IF;
    IF TG_OP <> 'DELETE' THEN next_key := NEW.game_id; END IF;
  END IF;
  INSERT INTO catalogue_dirty.game_keys(writer_xid, game_id)
    SELECT owner_xid, coalesce(next_key, prior_key)
    UNION ALL SELECT owner_xid, prior_key WHERE prior_key IS NOT NULL AND next_key <> prior_key
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$capture$;
REVOKE ALL ON FUNCTION catalogue_dirty.record_game_key() FROM PUBLIC, anon, authenticated, service_role;

-- Compare the explicit public projection, including ranking and classification.
-- A rolling bootstrap certifies the projected bytes, including updated_at.
DO $triggers$
DECLARE
  game_fields text[] := ARRAY[
    'id','slug','title','subtitle','cover_image','header_image','platforms','genres','tags',
    'developer','publisher','release_date','score','verdict_score','verdict_label','verdict_summary',
    'confidence','review_count','monetization','steam_total_count','critic_source_count','price_current',
    'price_currency','is_free','price_deal_url','price_lowest','current_players','peak_players_24h',
    'players_updated_at','momentum','trending','featured','is_featured_manual','is_trending_manual',
    'is_provisional','release_status','community_score','critic_score','score_source','user_score',
    'steam_rating_label','rawg_metacritic','rawg_rating','steam_app_id','created_at','description',
    'rawg_id','igdb_id','franchise','explore_primary_safe','explore_early_access','is_adult','updated_at',
    'screenshots','performance_notes','monetization_notes','steam_url','play_store_url','igdb_url','igdb_rating',
    'pros','cons','media_source','trailer_url','trailer_thumbnail','wikipedia_url','wikipedia_excerpt',
    'website_url','metacritic_url','reddit_url','enrichment_sources','hltb_main','hltb_extras','hltb_completionist'];
  old_tuple text;
  new_tuple text;
  update_columns text;
BEGIN
  SELECT string_agg(format('OLD.%I', field), ','), string_agg(format('NEW.%I', field), ','),
    string_agg(format('%I', field), ',')
    INTO old_tuple, new_tuple, update_columns FROM unnest(game_fields) AS fields(field);
  EXECUTE format('CREATE TRIGGER dirty_projected_games_update AFTER UPDATE OF %s ON public.games
    FOR EACH ROW WHEN ((%s) IS DISTINCT FROM (%s)) EXECUTE FUNCTION catalogue_dirty.record_game_key()',
    update_columns, old_tuple, new_tuple);
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_class
    WHERE oid IN ('public.games'::regclass, 'public.player_snapshots'::regclass,
      'public.mobile_store_listings'::regclass) AND NOT relrowsecurity) THEN
    RAISE EXCEPTION 'Current projection requires RLS on all source tables';
  END IF;
  EXECUTE format('GRANT SELECT (%s) ON public.games TO catalogue_projection_reader', update_columns);
END;
$triggers$;
GRANT USAGE ON SCHEMA public TO catalogue_projection_reader;
GRANT SELECT (game_id, recorded_at, player_count) ON public.player_snapshots TO catalogue_projection_reader;
GRANT SELECT (game_id, store, is_verified) ON public.mobile_store_listings TO catalogue_projection_reader;

-- The restrictive policies apply even when an existing permissive policy is
-- granted to PUBLIC. The application also applies the public-safety rules.
CREATE POLICY dirty_reader_games ON public.games FOR SELECT TO catalogue_projection_reader
  USING (is_adult IS NOT TRUE);
CREATE POLICY dirty_reader_games_cap ON public.games AS RESTRICTIVE FOR SELECT TO catalogue_projection_reader
  USING (is_adult IS NOT TRUE);
CREATE POLICY dirty_reader_observations ON public.player_snapshots FOR SELECT TO catalogue_projection_reader
  USING (EXISTS (SELECT 1 FROM public.games WHERE id = game_id));
CREATE POLICY dirty_reader_observations_cap ON public.player_snapshots AS RESTRICTIVE FOR SELECT TO catalogue_projection_reader
  USING (EXISTS (SELECT 1 FROM public.games WHERE id = game_id));
CREATE POLICY dirty_reader_stores ON public.mobile_store_listings FOR SELECT TO catalogue_projection_reader
  USING (is_verified AND EXISTS (SELECT 1 FROM public.games WHERE id = game_id));
CREATE POLICY dirty_reader_stores_cap ON public.mobile_store_listings AS RESTRICTIVE FOR SELECT TO catalogue_projection_reader
  USING (is_verified AND EXISTS (SELECT 1 FROM public.games WHERE id = game_id));
CREATE TRIGGER dirty_projected_games_membership AFTER INSERT OR DELETE ON public.games
  FOR EACH ROW EXECUTE FUNCTION catalogue_dirty.record_game_key();

CREATE TRIGGER dirty_player_observation_update AFTER UPDATE ON public.player_snapshots
  FOR EACH ROW WHEN ((OLD.game_id,OLD.recorded_at,OLD.player_count)
    IS DISTINCT FROM (NEW.game_id,NEW.recorded_at,NEW.player_count))
  EXECUTE FUNCTION catalogue_dirty.record_game_key();
CREATE TRIGGER dirty_player_observation_membership AFTER INSERT OR DELETE ON public.player_snapshots
  FOR EACH ROW EXECUTE FUNCTION catalogue_dirty.record_game_key();

CREATE TRIGGER dirty_verified_store_update AFTER UPDATE ON public.mobile_store_listings
  FOR EACH ROW WHEN (((OLD.is_verified IS TRUE) OR (NEW.is_verified IS TRUE)) AND
    (OLD.game_id,OLD.store,OLD.is_verified) IS DISTINCT FROM (NEW.game_id,NEW.store,NEW.is_verified))
  EXECUTE FUNCTION catalogue_dirty.record_game_key();
CREATE TRIGGER dirty_verified_store_insert AFTER INSERT ON public.mobile_store_listings
  FOR EACH ROW WHEN (NEW.is_verified IS TRUE) EXECUTE FUNCTION catalogue_dirty.record_game_key();
CREATE TRIGGER dirty_verified_store_delete AFTER DELETE ON public.mobile_store_listings
  FOR EACH ROW WHEN (OLD.is_verified IS TRUE) EXECUTE FUNCTION catalogue_dirty.record_game_key();

CREATE FUNCTION catalogue_dirty.reject_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $guard$
BEGIN
  RAISE EXCEPTION 'TRUNCATE would bypass public game change capture on %', TG_TABLE_NAME;
END;
$guard$;
REVOKE ALL ON FUNCTION catalogue_dirty.reject_truncate() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER dirty_truncate_games BEFORE TRUNCATE ON public.games
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_dirty.reject_truncate();
CREATE TRIGGER dirty_truncate_observations BEFORE TRUNCATE ON public.player_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_dirty.reject_truncate();
CREATE TRIGGER dirty_truncate_stores BEFORE TRUNCATE ON public.mobile_store_listings
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_dirty.reject_truncate();

-- XIDs are allocation ordered. Only a prefix strictly below snapshot xmin is
-- settled: an older transaction can no longer commit another key in that prefix.
-- This queue identifies rows to refetch. It must never replay row versions in XID order.
CREATE FUNCTION catalogue_dirty.settled_before() RETURNS xid8
LANGUAGE sql STABLE SET search_path = '' AS $fence$
  SELECT pg_snapshot_xmin(pg_current_snapshot())
$fence$;

-- A snapshot can see a newer committed writer while an older transaction
-- keeps xmin behind it. Such a snapshot cannot represent this exact prefix.
CREATE FUNCTION catalogue_dirty.projection_fenced(p_before xid8) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $snapshot$
  SELECT p_before IS NOT NULL AND p_before <= catalogue_dirty.settled_before()
    AND NOT EXISTS (SELECT FROM catalogue_dirty.game_keys WHERE writer_xid >= p_before)
$snapshot$;

-- Install an authority UUID for this project only after owner review. Restoring
-- into a different project requires replacing this binding under the write fence.
CREATE TABLE catalogue_dirty.source_authority (
  singleton boolean PRIMARY KEY CHECK (singleton),
  project_ref text NOT NULL CHECK (project_ref ~ '^[a-z0-9]{20}$'),
  authority uuid NOT NULL
);
REVOKE ALL ON catalogue_dirty.source_authority FROM PUBLIC, anon, authenticated, service_role, catalogue_projection_reader;

CREATE FUNCTION catalogue_dirty.matches_source_authority(p_project_ref text, p_authority uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $authority$
  SELECT EXISTS (SELECT 1 FROM catalogue_dirty.source_authority
    WHERE singleton AND project_ref = p_project_ref AND authority = p_authority)
$authority$;
REVOKE ALL ON FUNCTION catalogue_dirty.matches_source_authority(text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_dirty.matches_source_authority(text,uuid) TO catalogue_projection_reader;

CREATE TABLE catalogue_dirty.publisher_checkpoint (
  singleton boolean PRIMARY KEY CHECK (singleton),
  acknowledged_before xid8 NOT NULL
);

CREATE FUNCTION catalogue_dirty.read_keys(p_start xid8, p_before xid8,
  p_after xid8, p_game_after uuid, p_limit integer)
RETURNS TABLE(writer_xid xid8, game_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $read$
BEGIN
  IF p_start IS NULL OR p_before IS NULL OR p_start >= p_before
    OR p_before > catalogue_dirty.settled_before()
    OR EXISTS (SELECT FROM catalogue_dirty.publisher_checkpoint
      WHERE singleton AND p_start < acknowledged_before)
    OR (p_after IS NULL) <> (p_game_after IS NULL)
    OR (p_after IS NOT NULL AND (p_after < p_start OR p_after >= p_before))
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid bounded dirty-key window';
  END IF;
  RETURN QUERY SELECT keys.writer_xid, keys.game_id FROM catalogue_dirty.game_keys keys
    WHERE keys.writer_xid >= p_start AND keys.writer_xid < p_before
      AND (keys.writer_xid,keys.game_id) >= (coalesce(p_after,p_start),
        coalesce(p_game_after,'00000000-0000-0000-0000-000000000000'::uuid))
      AND (p_after IS NULL OR (keys.writer_xid,keys.game_id) <> (p_after,p_game_after))
    ORDER BY keys.writer_xid, keys.game_id LIMIT p_limit;
END;
$read$;

-- Owner-controlled only. Call after the complete prefix is durably published
-- and its recovery receipt is persisted, with prior fence as a compare-and-set.
CREATE FUNCTION catalogue_dirty.acknowledge(p_prior xid8, p_before xid8) RETURNS boolean
LANGUAGE sql SET search_path = '' AS $ack$
  WITH saved AS (
    UPDATE catalogue_dirty.publisher_checkpoint SET acknowledged_before = p_before
      WHERE singleton AND acknowledged_before = p_prior AND p_prior <= p_before
        AND p_before <= catalogue_dirty.settled_before()
    RETURNING acknowledged_before
  ) SELECT EXISTS (SELECT FROM saved)
$ack$;

CREATE FUNCTION catalogue_dirty.prune(p_limit integer) RETURNS integer
LANGUAGE plpgsql SET search_path = '' AS $prune$
DECLARE removed integer;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid dirty-key prune limit';
  END IF;
  WITH oldest AS (
    SELECT keys.writer_xid, keys.game_id
    FROM catalogue_dirty.game_keys keys CROSS JOIN catalogue_dirty.publisher_checkpoint checkpoint
    WHERE checkpoint.singleton AND keys.writer_xid < checkpoint.acknowledged_before
    ORDER BY keys.writer_xid, keys.game_id LIMIT p_limit
  )
  DELETE FROM catalogue_dirty.game_keys keys USING oldest
    WHERE (keys.writer_xid,keys.game_id) = (oldest.writer_xid,oldest.game_id)
      AND keys.captured_at < statement_timestamp()-interval '7 days';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$prune$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA catalogue_dirty FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL TABLES IN SCHEMA catalogue_dirty FROM PUBLIC, anon, authenticated, service_role;
-- Role is created by the reviewed sitemap installation. Give only key reads.
GRANT USAGE ON SCHEMA catalogue_dirty TO catalogue_projection_reader;
GRANT EXECUTE ON FUNCTION catalogue_dirty.settled_before(),
  catalogue_dirty.read_keys(xid8,xid8,xid8,uuid,integer),
  catalogue_dirty.projection_fenced(xid8) TO catalogue_projection_reader;
COMMIT;
