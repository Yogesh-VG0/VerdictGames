-- Install only after all writers that affect the admitted surfaces use the bridge.
BEGIN;
SET LOCAL lock_timeout = '250ms';
CREATE ROLE catalogue_mutation_bridge NOLOGIN;
CREATE ROLE catalogue_mutation_automation NOLOGIN;
CREATE SCHEMA catalogue_mutation;
REVOKE ALL ON SCHEMA catalogue_mutation FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA catalogue_mutation TO catalogue_mutation_bridge, catalogue_mutation_automation;

CREATE TABLE catalogue_mutation.automation_actor (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL UNIQUE
);
REVOKE ALL ON catalogue_mutation.automation_actor FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE catalogue_mutation.receipts (
  command_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL,
  intent_sha256 text NOT NULL CHECK (intent_sha256 ~ '^[a-f0-9]{64}$'),
  source_xid xid8 NOT NULL,
  targets jsonb NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('committed','cancelled')),
  automated boolean NOT NULL DEFAULT false,
  deleted_games jsonb NOT NULL DEFAULT '[]' CHECK (
    pg_catalog.jsonb_typeof(deleted_games) = 'array' AND pg_catalog.jsonb_array_length(deleted_games) <= 100),
  result jsonb
);
CREATE UNIQUE INDEX source_mutation_claim_once ON catalogue_mutation.receipts (source_xid);
REVOKE ALL ON catalogue_mutation.receipts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON catalogue_mutation.receipts TO catalogue_mutation_bridge;

-- Keep names reserved even if a game and its ordinary dependants are deleted.
-- The source-owned seed must include pre-existing redirect names at cutover.
CREATE TABLE catalogue_mutation.slug_owner (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9-]{1,100}$'),
  game_id uuid NOT NULL
);
REVOKE ALL ON catalogue_mutation.slug_owner FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON catalogue_mutation.slug_owner TO catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.claim_slug(p_slug text, p_game uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $slug$
BEGIN
  INSERT INTO catalogue_mutation.slug_owner VALUES (p_slug,p_game) ON CONFLICT (slug) DO NOTHING;
  IF NOT EXISTS (SELECT FROM catalogue_mutation.slug_owner WHERE slug=p_slug AND game_id=p_game) THEN
    RAISE EXCEPTION 'Catalogue slug is owned by another game';
  END IF;
END;
$slug$;
REVOKE ALL ON FUNCTION catalogue_mutation.claim_slug(text,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Bootstrap the incumbent's reviewed legacy aliases during cutover, before
-- certifying public documents. This function is intentionally owner-only.
CREATE FUNCTION catalogue_mutation.seed_legacy_slugs(entries jsonb) RETURNS integer
LANGUAGE plpgsql SET search_path = '' AS $seed$
DECLARE
  entry record;
  saved integer := 0;
BEGIN
  IF pg_catalog.jsonb_typeof(entries) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid legacy slug inventory';
  END IF;
  IF pg_catalog.jsonb_array_length(entries) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Legacy slug batch exceeds its bound';
  END IF;
  FOR entry IN SELECT * FROM pg_catalog.jsonb_to_recordset(entries)
      AS aliases(alias text, canonical text, game_id uuid) ORDER BY alias LOOP
    IF entry.alias IS NULL OR entry.alias !~ '^[a-z0-9-]{1,100}$' OR
      NOT EXISTS (SELECT 1 FROM public.games g WHERE g.id=entry.game_id AND g.slug=entry.canonical FOR SHARE) OR
      EXISTS (SELECT 1 FROM public.games g WHERE g.slug=entry.alias) THEN
      RAISE EXCEPTION 'Legacy slug does not match the current catalogue identity';
    END IF;
    PERFORM catalogue_mutation.claim_slug(entry.alias,entry.game_id);
    saved := saved + 1;
  END LOOP;
  RETURN saved;
END;
$seed$;
REVOKE ALL ON FUNCTION catalogue_mutation.seed_legacy_slugs(jsonb)
  FROM PUBLIC, anon, authenticated, service_role, catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.preserve_slug_ownership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $names$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.slug IS NOT DISTINCT FROM NEW.slug THEN RETURN NEW; END IF;
  IF TG_OP <> 'INSERT' THEN PERFORM catalogue_mutation.claim_slug(OLD.slug,OLD.id); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM catalogue_mutation.claim_slug(NEW.slug,NEW.id); END IF;
  RETURN NULL;
END;
$names$;
REVOKE ALL ON FUNCTION catalogue_mutation.preserve_slug_ownership() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER preserve_game_slug_ownership AFTER INSERT OR UPDATE OF slug OR DELETE ON public.games
  FOR EACH ROW EXECUTE FUNCTION catalogue_mutation.preserve_slug_ownership();

CREATE FUNCTION catalogue_mutation.claim_source(
  p_id uuid, p_actor uuid, p_digest text, p_targets jsonb, p_outcome text, p_automated boolean
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $claim$
DECLARE
  prior catalogue_mutation.receipts%ROWTYPE;
BEGIN
  IF p_id IS NULL OR p_actor IS NULL OR p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$'
      OR p_outcome IS NULL OR p_outcome NOT IN ('committed','cancelled')
      OR pg_catalog.jsonb_typeof(p_targets) IS DISTINCT FROM 'object'
      OR pg_catalog.pg_column_size(p_targets) > 8192 THEN
    RAISE EXCEPTION 'Invalid source mutation claim';
  END IF;
  IF p_automated THEN
    IF NOT EXISTS (SELECT FROM catalogue_mutation.automation_actor WHERE id=p_actor FOR SHARE)
        OR (p_targets - 'games') <> '{}'::jsonb
        OR pg_catalog.jsonb_typeof(p_targets -> 'games') IS DISTINCT FROM 'array'
        OR pg_catalog.jsonb_array_length(p_targets -> 'games') NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'Source mutation automation scope is not authorized';
    END IF;
  ELSIF NOT EXISTS (SELECT FROM public.profiles WHERE id=p_actor AND role='admin' FOR SHARE) THEN
    RAISE EXCEPTION 'Source mutation administrator is no longer authorized';
  END IF;
  INSERT INTO catalogue_mutation.receipts(command_id,actor_id,intent_sha256,source_xid,targets,outcome,automated)
    VALUES (p_id,p_actor,p_digest,pg_catalog.pg_current_xact_id(),p_targets,p_outcome,p_automated)
    ON CONFLICT (command_id) DO NOTHING;
  IF FOUND THEN RETURN true; END IF;
  SELECT * INTO STRICT prior FROM catalogue_mutation.receipts WHERE command_id = p_id;
  IF prior.actor_id <> p_actor OR prior.intent_sha256 <> p_digest OR prior.targets <> p_targets
      OR prior.automated <> p_automated THEN
    RAISE EXCEPTION 'Source mutation command conflicts with the durable claim';
  END IF;
  RETURN false;
END;
$claim$;
REVOKE ALL ON FUNCTION catalogue_mutation.claim_source(uuid,uuid,text,jsonb,text,boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION catalogue_mutation.claim(p_id uuid, p_actor uuid, p_digest text, p_targets jsonb, p_outcome text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $admin_claim$
  SELECT catalogue_mutation.claim_source(p_id,p_actor,p_digest,p_targets,p_outcome,false)
$admin_claim$;
REVOKE ALL ON FUNCTION catalogue_mutation.claim(uuid,uuid,text,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.claim(uuid,uuid,text,jsonb,text) TO catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.claim_automation(p_id uuid, p_actor uuid, p_digest text, p_targets jsonb, p_outcome text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $automation_claim$
  SELECT catalogue_mutation.claim_source(p_id,p_actor,p_digest,p_targets,p_outcome,true)
$automation_claim$;
REVOKE ALL ON FUNCTION catalogue_mutation.claim_automation(uuid,uuid,text,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.claim_automation(uuid,uuid,text,jsonb,text) TO catalogue_mutation_automation;

CREATE FUNCTION catalogue_mutation.cancel_automation(p_id uuid, p_actor uuid, p_digest text, p_targets jsonb)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $cancel_automation$
  SELECT catalogue_mutation.claim_source(p_id,p_actor,p_digest,p_targets,'cancelled',true)
$cancel_automation$;
REVOKE ALL ON FUNCTION catalogue_mutation.cancel_automation(uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.cancel_automation(uuid,uuid,text,jsonb) TO catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.verify_admin(p_actor uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $admin$
  SELECT id FROM public.profiles WHERE id=p_actor AND role='admin'
$admin$;
REVOKE ALL ON FUNCTION catalogue_mutation.verify_admin(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.verify_admin(uuid) TO catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.verify_automation(p_actor uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $automation$
  SELECT id FROM catalogue_mutation.automation_actor WHERE id=p_actor
$automation$;
REVOKE ALL ON FUNCTION catalogue_mutation.verify_automation(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.verify_automation(uuid) TO catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.record_result(p_id uuid, p_result jsonb) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $result$
  WITH saved AS (
    UPDATE catalogue_mutation.receipts SET result=p_result
    WHERE command_id=p_id AND source_xid=pg_catalog.pg_current_xact_id_if_assigned()
      AND outcome='committed' AND result IS NULL AND pg_catalog.pg_column_size(p_result)<=32768
    RETURNING command_id
  ) SELECT EXISTS (SELECT 1 FROM saved);
$result$;
REVOKE ALL ON FUNCTION catalogue_mutation.record_result(uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.record_result(uuid,jsonb) TO catalogue_mutation_bridge, catalogue_mutation_automation;

-- The incumbent's authenticated server uses PostgREST, so the remote
-- reservation must precede this single scoped source transaction.
CREATE FUNCTION public.apply_reserved_catalogue_ingest(
  p_id uuid, p_actor uuid, p_digest text, p_game uuid, p_slug text,
  p_revision timestamptz, p_patch jsonb, p_outcome text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $ingest$
DECLARE
  assignments text;
  affected integer;
  allowed constant text[] := ARRAY[
    'title','subtitle','cover_image','header_image','screenshots','platforms','genres','tags','developer','publisher',
    'release_date','release_status','description','score','verdict_label','verdict_summary','pros','cons',
    'monetization','performance_notes','monetization_notes','steam_url','play_store_url','review_count',
    'steam_positive_count','steam_total_count','community_score','critic_score','critic_source_count','confidence',
    'verdict_score','user_score','featured','trending','rawg_id','steam_app_id','price_current','price_currency',
    'price_lowest','price_deal_url','is_free','current_players','players_updated_at','peak_players_24h','trailer_url',
    'trailer_thumbnail','igdb_id','igdb_url','igdb_rating','igdb_summary','wikipedia_url','wikipedia_excerpt',
    'metacritic_url','website_url','reddit_url','cheapshark_id','steam_rating_label','rawg_metacritic','rawg_rating',
    'score_source','hltb_main','hltb_extras','hltb_completionist','hltb_last_fetched','last_enriched_at',
    'enrichment_sources','media_source'
  ];
BEGIN
  IF p_game IS NULL OR p_slug IS NULL OR p_revision IS NULL OR
      pg_catalog.jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR p_patch = '{}'::jsonb OR
      pg_catalog.pg_column_size(p_patch) > 65536 OR EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_object_keys(p_patch) AS keys(field) WHERE NOT field = ANY(allowed)) THEN
    RAISE EXCEPTION 'Invalid reserved catalogue ingest';
  END IF;
  IF NOT catalogue_mutation.claim_source(p_id,p_actor,p_digest,
      pg_catalog.jsonb_build_object('games',pg_catalog.jsonb_build_array(p_game)),p_outcome,true) OR
      p_outcome = 'cancelled' THEN RETURN false; END IF;
  SELECT pg_catalog.string_agg(pg_catalog.format('%1$I = supplied.%1$I', field),',') INTO assignments
    FROM pg_catalog.jsonb_object_keys(p_patch) AS keys(field);
  EXECUTE pg_catalog.format('UPDATE public.games g SET %s
    FROM pg_catalog.jsonb_populate_record(NULL::public.games,$4) AS supplied
    WHERE g.id=$1 AND g.slug=$2 AND g.updated_at=$3',assignments)
  USING p_game,p_slug,p_revision,p_patch;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> 1 OR NOT catalogue_mutation.record_result(p_id,'1') THEN
    RAISE EXCEPTION 'Catalogue game changed before source commit';
  END IF;
  RETURN true;
END;
$ingest$;
REVOKE ALL ON FUNCTION public.apply_reserved_catalogue_ingest(uuid,uuid,text,uuid,text,timestamptz,jsonb,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_reserved_catalogue_ingest(uuid,uuid,text,uuid,text,timestamptz,jsonb,text) TO service_role;

CREATE FUNCTION catalogue_mutation.require_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $guard$
DECLARE
  row_id text;
BEGIN
  -- Never migrate an existing identity to a different UUID.
  IF TG_OP = 'UPDATE' AND OLD.id IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'Public catalogue UUID is immutable';
  END IF;
  row_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.id::text ELSE OLD.id::text END;
  IF TG_OP = 'DELETE' THEN
    UPDATE catalogue_mutation.receipts SET deleted_games = deleted_games ||
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id',OLD.id,'slug',OLD.slug))
      WHERE source_xid = pg_catalog.pg_current_xact_id_if_assigned() AND outcome = 'committed'
        AND NOT automated AND (targets -> TG_TABLE_NAME) ? row_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Public mutation requires a reserved source command' USING ERRCODE = 'VG001';
    END IF;
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM catalogue_mutation.receipts
    WHERE source_xid = pg_catalog.pg_current_xact_id_if_assigned() AND outcome = 'committed'
      AND (targets -> TG_TABLE_NAME) ? row_id
      AND (NOT automated OR (OLD.slug IS NOT DISTINCT FROM NEW.slug AND OLD.is_adult IS NOT DISTINCT FROM NEW.is_adult))) THEN
    RAISE EXCEPTION 'Public mutation requires a reserved source command' USING ERRCODE = 'VG001';
  END IF;
  RETURN NEW;
END;
$guard$;
REVOKE ALL ON FUNCTION catalogue_mutation.require_reservation() FROM PUBLIC, anon, authenticated, service_role;

-- The bridge can apply an exact, revision-checked admin edit. Only these
-- fields can be assigned, including when the patch mixes guarded and ordinary fields.
CREATE FUNCTION catalogue_mutation.patch_game(
  game_id uuid, expected_slug text, expected_updated_at timestamptz, patch jsonb, edit_reason text
) RETURNS TABLE(id uuid, slug text, title text)
LANGUAGE plpgsql SET search_path = '' AS $patch$
DECLARE
  column_name text;
  assignments text[] := '{}';
  audit_fields text[] := '{}';
  actor uuid;
  previous jsonb;
  changed jsonb;
  allowed constant text[] := ARRAY[
    'title','subtitle','description','score','verdict_label','verdict_summary',
    'pros','cons','monetization','performance_notes','monetization_notes','featured','trending',
    'genres','tags','platforms','cover_image','header_image','steam_url','trailer_url',
    'screenshots','trailer_thumbnail','developer','publisher','release_date','franchise','website_url',
    'wikipedia_url','metacritic_url','reddit_url','igdb_url','play_store_url','is_provisional','release_status',
    'igdb_rating','media_source','rawg_metacritic','is_free'
  ];
BEGIN
  IF pg_catalog.jsonb_typeof(patch) IS DISTINCT FROM 'object' OR patch = '{}'::jsonb OR
      pg_catalog.length(edit_reason) > 1000 THEN
    RAISE EXCEPTION 'Invalid game patch';
  END IF;
  FOR column_name IN SELECT pg_catalog.jsonb_object_keys(patch) LOOP
    IF NOT column_name = ANY(allowed) THEN RAISE EXCEPTION 'Unsupported game patch field'; END IF;
    assignments := pg_catalog.array_append(assignments, pg_catalog.format('%1$I = supplied.%1$I',column_name));
    audit_fields := pg_catalog.array_append(audit_fields, pg_catalog.format('%L,g.%I',column_name,column_name));
  END LOOP;
  SELECT r.actor_id INTO STRICT actor FROM catalogue_mutation.receipts r
    WHERE r.source_xid = pg_catalog.pg_current_xact_id_if_assigned() AND r.outcome = 'committed'
      AND (r.targets -> 'games') ? game_id::text;
  EXECUTE pg_catalog.format('SELECT pg_catalog.jsonb_build_object(%s) FROM public.games g
    WHERE g.id=$1 AND g.slug=$2 AND g.updated_at=$3 FOR UPDATE', pg_catalog.array_to_string(audit_fields,','))
    INTO previous USING game_id,expected_slug,expected_updated_at;
  IF previous IS NULL THEN RETURN; END IF;
  EXECUTE pg_catalog.format(
    'UPDATE public.games AS g SET %s
     FROM pg_catalog.jsonb_populate_record(NULL::public.games,$4) AS supplied
     WHERE g.id=$1 AND g.slug=$2 AND g.updated_at=$3
     RETURNING g.id,g.slug,g.title,pg_catalog.jsonb_build_object(%s)',
    pg_catalog.array_to_string(assignments,','), pg_catalog.array_to_string(audit_fields,','))
  INTO STRICT id,slug,title,changed USING game_id,expected_slug,expected_updated_at,patch;
  INSERT INTO public.admin_audit_log (entity_type,entity_id,action,field_changes,edited_by,reason)
    SELECT 'game', game_id::text, 'update', pg_catalog.jsonb_object_agg(
      field, pg_catalog.jsonb_build_object('old',previous -> field,'new',changed -> field)), actor::text, edit_reason
    FROM pg_catalog.jsonb_object_keys(patch) AS fields(field)
    WHERE (previous -> field) IS DISTINCT FROM (changed -> field)
    HAVING count(*) > 0;
  RETURN NEXT;
END;
$patch$;
REVOKE ALL ON FUNCTION catalogue_mutation.patch_game(uuid,text,timestamptz,jsonb,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.patch_game(uuid,text,timestamptz,jsonb,text) TO catalogue_mutation_bridge;
-- Access is limited to command targets and to the columns the writer needs.
GRANT SELECT (id,slug,updated_at,is_adult,title,subtitle,description,score,verdict_label,verdict_summary,
    pros,cons,monetization,performance_notes,monetization_notes,featured,trending,genres,tags,platforms,
    cover_image,header_image,steam_url,trailer_url,screenshots,trailer_thumbnail,developer,publisher,
    release_date,franchise,website_url,wikipedia_url,metacritic_url,reddit_url,igdb_url,play_store_url,
    is_provisional,release_status,igdb_rating,media_source,rawg_metacritic,is_free),
  UPDATE (slug,is_adult,title,subtitle,description,score,verdict_label,verdict_summary,
    pros,cons,monetization,performance_notes,monetization_notes,featured,trending,genres,tags,platforms,
    cover_image,header_image,steam_url,trailer_url,screenshots,trailer_thumbnail,developer,publisher,
    release_date,franchise,website_url,wikipedia_url,metacritic_url,reddit_url,igdb_url,play_store_url,
    is_provisional,release_status,igdb_rating,media_source,rawg_metacritic,is_free), DELETE
  ON public.games TO catalogue_mutation_bridge;
CREATE POLICY bridge_game_target_scope ON public.games AS RESTRICTIVE FOR ALL TO catalogue_mutation_bridge
  USING (EXISTS (SELECT 1 FROM catalogue_mutation.receipts r
    WHERE r.source_xid = pg_catalog.pg_current_xact_id_if_assigned() AND r.outcome = 'committed'
      AND (r.targets -> 'games') ? id::text));
CREATE POLICY bridge_game_target_access ON public.games FOR ALL TO catalogue_mutation_bridge USING (true);
GRANT INSERT (entity_type,entity_id,action,field_changes,edited_by,reason)
  ON public.admin_audit_log TO catalogue_mutation_bridge;
CREATE POLICY guarded_admin_edit_audit ON public.admin_audit_log FOR INSERT TO catalogue_mutation_bridge
  WITH CHECK (entity_type = 'game' AND action = 'update' AND
    EXISTS (SELECT 1 FROM catalogue_mutation.receipts r
      WHERE r.source_xid = pg_catalog.pg_current_xact_id_if_assigned() AND r.outcome = 'committed'
        AND (r.targets -> 'games') ? entity_id AND r.actor_id::text = edited_by));

CREATE TRIGGER guarded_game_delete AFTER DELETE ON public.games
  FOR EACH ROW EXECUTE FUNCTION catalogue_mutation.require_reservation();
-- Check the stored result after other triggers finish deriving visibility.
CREATE TRIGGER guarded_game_update AFTER UPDATE ON public.games FOR EACH ROW
  WHEN ((OLD.id,OLD.slug,OLD.is_adult,OLD.title,OLD.subtitle,OLD.description,OLD.genres,OLD.tags,
    OLD.developer,OLD.publisher,OLD.release_status,OLD.is_provisional,OLD.cover_image,OLD.header_image,
    OLD.screenshots,OLD.trailer_url,OLD.trailer_thumbnail)
  IS DISTINCT FROM (NEW.id,NEW.slug,NEW.is_adult,NEW.title,NEW.subtitle,NEW.description,NEW.genres,NEW.tags,
    NEW.developer,NEW.publisher,NEW.release_status,NEW.is_provisional,NEW.cover_image,NEW.header_image,
    NEW.screenshots,NEW.trailer_url,NEW.trailer_thumbnail)
    OR (OLD.explore_primary_safe IS TRUE AND NEW.explore_primary_safe IS NOT TRUE))
  EXECUTE FUNCTION catalogue_mutation.require_reservation();

-- The current static projection includes verified store membership. Moving or
-- removing that membership must fence the old game's documents and filters.
CREATE FUNCTION catalogue_mutation.require_store_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $store$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM catalogue_mutation.receipts r
    WHERE r.source_xid = pg_catalog.pg_current_xact_id_if_assigned() AND r.outcome = 'committed'
      AND NOT r.automated AND (r.targets -> 'games') ? OLD.game_id::text) THEN
    RAISE EXCEPTION 'Verified store withdrawal requires a reserved source command' USING ERRCODE = 'VG001';
  END IF;
  RETURN NULL;
END;
$store$;
REVOKE ALL ON FUNCTION catalogue_mutation.require_store_reservation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guarded_verified_store_delete AFTER DELETE ON public.mobile_store_listings FOR EACH ROW
  WHEN (OLD.is_verified IS TRUE) EXECUTE FUNCTION catalogue_mutation.require_store_reservation();
CREATE TRIGGER guarded_verified_store_update AFTER UPDATE ON public.mobile_store_listings FOR EACH ROW
  WHEN (OLD.is_verified IS TRUE AND (NEW.is_verified IS NOT TRUE OR
    (OLD.game_id,OLD.store) IS DISTINCT FROM (NEW.game_id,NEW.store)))
  EXECUTE FUNCTION catalogue_mutation.require_store_reservation();

CREATE FUNCTION catalogue_mutation.withdraw_store(p_game uuid,p_slug text,p_store text,p_external_id text)
RETURNS TABLE(id uuid,slug text,title text) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $withdraw$
BEGIN
  IF p_store NOT IN ('google_play','app_store') OR p_external_id !~ '^[a-zA-Z0-9._-]{1,200}$'
      OR NOT EXISTS (SELECT 1 FROM catalogue_mutation.receipts r
        WHERE r.source_xid=pg_catalog.pg_current_xact_id_if_assigned() AND r.outcome='committed'
          AND NOT r.automated AND (r.targets -> 'games') ? p_game::text) THEN
    RAISE EXCEPTION 'Store withdrawal is outside its reserved scope';
  END IF;
  SELECT g.id,g.slug,g.title INTO id,slug,title FROM public.games g WHERE g.id=p_game AND g.slug=p_slug FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.mobile_store_listings m SET is_verified=false
    WHERE m.game_id=p_game AND m.store=p_store AND m.external_id=p_external_id AND m.is_verified IS TRUE;
  IF FOUND THEN RETURN NEXT; END IF;
END;
$withdraw$;
REVOKE ALL ON FUNCTION catalogue_mutation.withdraw_store(uuid,text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.withdraw_store(uuid,text,text,text) TO catalogue_mutation_bridge;

CREATE FUNCTION catalogue_mutation.reject_truncate() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $truncate$
BEGIN
  RAISE EXCEPTION 'TRUNCATE would bypass publication withdrawal';
END;
$truncate$;
REVOKE ALL ON FUNCTION catalogue_mutation.reject_truncate() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guarded_game_truncate BEFORE TRUNCATE ON public.games
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_truncate();
CREATE TRIGGER guarded_store_truncate BEFORE TRUNCATE ON public.mobile_store_listings
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_truncate();
COMMIT;
