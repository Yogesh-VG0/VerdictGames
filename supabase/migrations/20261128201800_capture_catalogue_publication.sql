-- Staged rollout: install only after the source pressure gate and a quiet write window.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

CREATE SCHEMA catalogue_source;
REVOKE ALL ON SCHEMA catalogue_source FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE catalogue_source.checkpoint (
  singleton boolean PRIMARY KEY CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0,
  sitemap_revision bigint NOT NULL DEFAULT 0,
  withdrawal_revision bigint NOT NULL DEFAULT 0,
  CHECK (revision >= sitemap_revision AND sitemap_revision >= withdrawal_revision AND withdrawal_revision >= 0)
);
INSERT INTO catalogue_source.checkpoint (singleton) VALUES (true);

-- Change notices contain routing keys only. Current projections and aggregates
-- are read separately under the authorized reader, with no private row bodies.
CREATE TABLE catalogue_source.outbox (
  revision bigint PRIMARY KEY,
  dataset text NOT NULL,
  entity_id uuid NOT NULL,
  previous_entity_id uuid,
  previous_slug text,
  canonical_slug text,
  operation text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  sitemap_changed boolean NOT NULL,
  requires_withdrawal_check boolean NOT NULL
);
CREATE INDEX catalogue_sitemap_changes ON catalogue_source.outbox (revision) WHERE sitemap_changed;

CREATE TABLE catalogue_source.sitemap_members (
  dataset text NOT NULL CHECK (dataset IN ('games', 'lists', 'profiles')),
  entity_id uuid NOT NULL,
  paths text[] NOT NULL CHECK (cardinality(paths) BETWEEN 1 AND 2),
  PRIMARY KEY (dataset, entity_id)
);

CREATE FUNCTION catalogue_source.capture_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $capture$
DECLARE
  before_row jsonb;
  after_row jsonb;
  before_id uuid;
  after_id uuid;
  next_revision bigint;
  sitemap_changed boolean := false;
  withdraw boolean := false;
BEGIN
  IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;
  IF before_row IS NOT DISTINCT FROM after_row THEN RETURN NULL; END IF;

  before_id := (before_row ->> TG_ARGV[0])::uuid;
  after_id := (after_row ->> TG_ARGV[0])::uuid;
  IF TG_TABLE_NAME = 'games' THEN
    sitemap_changed := TG_OP <> 'UPDATE' OR
      (OLD.id, OLD.slug, OLD.title, OLD.developer, nullif(OLD.cover_image, '') IS NOT NULL, OLD.tags, OLD.genres, OLD.description)
      IS DISTINCT FROM
      (NEW.id, NEW.slug, NEW.title, NEW.developer, nullif(NEW.cover_image, '') IS NOT NULL, NEW.tags, NEW.genres, NEW.description);
  ELSIF TG_TABLE_NAME = 'lists' THEN
    sitemap_changed := (before_row ->> 'is_public' = 'true' OR after_row ->> 'is_public' = 'true') IS TRUE
      AND (TG_OP <> 'UPDATE' OR (OLD.id, OLD.slug, OLD.is_public) IS DISTINCT FROM (NEW.id, NEW.slug, NEW.is_public));
  ELSIF TG_TABLE_NAME = 'profiles' THEN
    sitemap_changed := TG_OP <> 'UPDATE' OR (OLD.id, OLD.username) IS DISTINCT FROM (NEW.id, NEW.username);
  END IF;

  -- Every changed existing sitemap contribution is conservatively unsafe
  -- until reconciled. Pure additions can retain the prior complete snapshot.
  withdraw := sitemap_changed AND TG_OP <> 'INSERT' AND
    (TG_TABLE_NAME <> 'lists' OR before_row ->> 'is_public' = 'true');
  -- The row lock makes revision order match commit order and rolls back
  -- entries and the watermark with the originating mutation.
  UPDATE catalogue_source.checkpoint
    SET revision = revision + 1,
      sitemap_revision = CASE WHEN sitemap_changed THEN revision + 1 ELSE sitemap_revision END,
      withdrawal_revision = CASE WHEN withdraw THEN revision + 1 ELSE withdrawal_revision END
    WHERE singleton RETURNING revision INTO STRICT next_revision;
  INSERT INTO catalogue_source.outbox
    VALUES (next_revision, TG_TABLE_NAME, coalesce(after_id, before_id),
      CASE WHEN before_id IS DISTINCT FROM after_id THEN before_id END,
      CASE WHEN TG_TABLE_NAME = 'games' THEN before_row ->> 'slug' END,
      CASE WHEN TG_TABLE_NAME = 'games' THEN after_row ->> 'slug' END,
      TG_OP, sitemap_changed, withdraw);
  RETURN NULL;
END
$capture$;

REVOKE ALL ON FUNCTION catalogue_source.capture_change() FROM PUBLIC, anon, authenticated, service_role;

DO $install$
DECLARE dataset text;
BEGIN
  FOREACH dataset IN ARRAY ARRAY['games','lists','profiles','editorial_reviews','explore_inputs',
    'game_sources','list_items','maintenance_item_due_state','mobile_store_listings','player_snapshots',
    'reviews','steam_review_refresh_state','steam_reviews','user_games']
  LOOP
    EXECUTE format('CREATE TRIGGER catalogue_capture_change AFTER INSERT OR UPDATE OR DELETE ON public.%I
      FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change(%L)', dataset,
      CASE WHEN dataset IN ('games','lists','profiles','explore_inputs') THEN 'id' ELSE 'game_id' END);
  END LOOP;
END
$install$;

-- Roles are cluster-wide, including when migration replay uses a fresh database.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'catalogue_projection_reader') THEN
    CREATE ROLE catalogue_projection_reader NOLOGIN;
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_roles r
    WHERE r.rolname = 'catalogue_projection_reader'
      AND (r.rolcanlogin OR r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
        OR r.rolbypassrls OR EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid))
  ) THEN
    RAISE EXCEPTION 'catalogue_projection_reader must be a dedicated unprivileged group role';
  END IF;
END;
$role$;
GRANT USAGE ON SCHEMA catalogue_source TO catalogue_projection_reader;

CREATE FUNCTION catalogue_source.read_publication_head()
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $head$
  SELECT revision FROM catalogue_source.checkpoint WHERE singleton
$head$;
REVOKE ALL ON FUNCTION catalogue_source.read_publication_head() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_source.read_publication_head() TO catalogue_projection_reader;

CREATE FUNCTION catalogue_source.read_changes(p_after bigint, p_through bigint, p_limit integer)
RETURNS SETOF catalogue_source.outbox
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $read$
BEGIN
  IF p_after IS NULL OR p_after < 0 OR p_through IS NULL OR p_through < p_after OR p_through - p_after > 2000
    OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid bounded catalogue change window';
  END IF;
  RETURN QUERY SELECT * FROM catalogue_source.outbox
    WHERE revision > p_after AND revision <= p_through ORDER BY revision LIMIT p_limit;
END
$read$;
REVOKE ALL ON FUNCTION catalogue_source.read_changes(bigint,bigint,integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION catalogue_source.read_changes(bigint,bigint,integer) TO catalogue_projection_reader;

CREATE FUNCTION public.read_certified_sitemap()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $read$
  SELECT cache.payload::jsonb
  FROM public.gx_cache cache CROSS JOIN catalogue_source.checkpoint fence
  WHERE fence.singleton AND cache.feed_key = 'seo:sitemap:published:v2'
    AND cache.payload ->> 'withdrawalRevision' = fence.withdrawal_revision::text
    AND cache.fetched_at BETWEEN statement_timestamp() - interval '7 days' AND statement_timestamp()
$read$;
REVOKE ALL ON FUNCTION public.read_certified_sitemap() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_certified_sitemap() TO service_role;

REVOKE ALL ON ALL TABLES IN SCHEMA catalogue_source FROM PUBLIC, anon, authenticated, service_role;
COMMIT;
