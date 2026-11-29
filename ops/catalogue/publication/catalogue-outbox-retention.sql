-- Staged source operation. Install only alongside the reviewed capture migration.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

-- Existing rows receive a conservative age from the time this change is applied.
ALTER TABLE catalogue_source.outbox ADD COLUMN captured_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE catalogue_source.cloudflare_ack (
  singleton boolean PRIMARY KEY CHECK (singleton),
  revision bigint NOT NULL CHECK (revision >= 0)
);
CREATE TABLE catalogue_source.retention_policy (
  singleton boolean PRIMARY KEY CHECK (singleton),
  requires_cloudflare boolean NOT NULL
);
INSERT INTO catalogue_source.retention_policy VALUES (true, true);
REVOKE ALL ON catalogue_source.cloudflare_ack, catalogue_source.retention_policy
  FROM PUBLIC, anon, authenticated, service_role;

-- Use only after the named revision is durably activated and its recovery
-- checkpoint is recorded. The trusted maintenance role is deliberately not
-- granted to the read-only projection role.
CREATE FUNCTION catalogue_source.acknowledge_cloudflare(p_revision bigint)
RETURNS boolean LANGUAGE sql SET search_path = '' AS $ack$
  WITH saved AS (
    INSERT INTO catalogue_source.cloudflare_ack AS ack (singleton, revision)
    SELECT true, p_revision FROM catalogue_source.checkpoint source
      JOIN catalogue_source.retention_policy policy USING (singleton)
      WHERE singleton AND policy.requires_cloudflare AND p_revision BETWEEN 0 AND source.revision
    ON CONFLICT (singleton) DO UPDATE SET revision = EXCLUDED.revision
      WHERE ack.revision <= EXCLUDED.revision
    RETURNING revision
  ) SELECT EXISTS (SELECT FROM saved)
$ack$;
REVOKE ALL ON FUNCTION catalogue_source.acknowledge_cloudflare(bigint) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION catalogue_source.prune_acknowledged_outbox(p_limit integer)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $prune$
DECLARE
  removed integer;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid bounded catalogue prune limit';
  END IF;
  WITH cutoff AS (
    SELECT least(CASE WHEN policy.requires_cloudflare THEN ack.revision ELSE source.revision END,
        source.revision, (cache.payload ->> 'revision')::bigint) AS revision
      FROM catalogue_source.checkpoint source
      JOIN catalogue_source.retention_policy policy USING (singleton)
      LEFT JOIN catalogue_source.cloudflare_ack ack USING (singleton)
      CROSS JOIN public.gx_cache cache
      WHERE source.singleton AND (NOT policy.requires_cloudflare OR ack.revision IS NOT NULL)
        AND cache.feed_key = 'seo:sitemap:checkpoint:v2'
        AND cache.payload ->> 'phase' = '3'
        AND cache.payload ->> 'revision' ~ '^[0-9]{1,19}$'
        AND (cache.payload ->> 'revision')::bigint BETWEEN 0 AND source.sitemap_revision
  ), oldest AS (
    SELECT events.revision
      FROM catalogue_source.outbox events, cutoff
      WHERE events.revision <= cutoff.revision
      ORDER BY events.revision LIMIT p_limit
  )
  DELETE FROM catalogue_source.outbox events USING oldest
    WHERE events.revision = oldest.revision
      AND events.captured_at < statement_timestamp() - interval '7 days';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$prune$;
REVOKE ALL ON FUNCTION catalogue_source.prune_acknowledged_outbox(integer) FROM PUBLIC, anon, authenticated, service_role;

-- TRUNCATE bypasses the row capture triggers and would skip tombstones.
CREATE FUNCTION catalogue_source.reject_uncaptured_truncate()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $guard$
BEGIN
  RAISE EXCEPTION 'TRUNCATE cannot preserve catalogue change capture on %', TG_TABLE_NAME;
END;
$guard$;
REVOKE ALL ON FUNCTION catalogue_source.reject_uncaptured_truncate() FROM PUBLIC, anon, authenticated, service_role;
DO $triggers$
DECLARE dataset text;
BEGIN
  FOR dataset IN SELECT rel.relname FROM pg_catalog.pg_trigger trigger_row
      JOIN pg_catalog.pg_class rel ON rel.oid = trigger_row.tgrelid
      JOIN pg_catalog.pg_namespace namespace ON namespace.oid = rel.relnamespace
      WHERE namespace.nspname = 'public' AND trigger_row.tgname = 'catalogue_capture_change'
        AND trigger_row.tgfoid = 'catalogue_source.capture_change()'::regprocedure
  LOOP
    EXECUTE format('CREATE TRIGGER catalogue_reject_truncate BEFORE TRUNCATE ON public.%I
      FOR EACH STATEMENT EXECUTE FUNCTION catalogue_source.reject_uncaptured_truncate()', dataset);
  END LOOP;
END;
$triggers$;
COMMIT;
