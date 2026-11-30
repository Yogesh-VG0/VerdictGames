-- Retain one ordered outbox event per observation and advance the shared
-- checkpoint once per statement. Updates and deletes keep their row handler.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

CREATE FUNCTION catalogue_source.capture_observation_inserts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $capture$
DECLARE
  inserted_count bigint;
  last_revision bigint;
BEGIN
  SELECT count(*) INTO inserted_count FROM inserted_observations;
  IF inserted_count = 0 THEN RETURN NULL; END IF;

  UPDATE catalogue_source.checkpoint SET revision = revision + inserted_count
    WHERE singleton RETURNING revision INTO STRICT last_revision;

  INSERT INTO catalogue_source.outbox (revision, dataset, entity_id, operation,
    sitemap_changed, requires_withdrawal_check)
  SELECT last_revision - inserted_count + row_number() OVER (ORDER BY id),
    'player_snapshots', game_id, 'INSERT', false, false
  FROM inserted_observations;
  RETURN NULL;
END;
$capture$;
REVOKE ALL ON FUNCTION catalogue_source.capture_observation_inserts() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER catalogue_capture_change ON public.player_snapshots;
CREATE TRIGGER catalogue_capture_change AFTER UPDATE OR DELETE ON public.player_snapshots
  FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('game_id');
CREATE TRIGGER catalogue_capture_observation_insert AFTER INSERT ON public.player_snapshots
  REFERENCING NEW TABLE AS inserted_observations
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_source.capture_observation_inserts();

-- The separately installed mutation guard rejects UUID changes before
-- this AFTER STATEMENT trigger. Match the old and new versions by UUID.
CREATE FUNCTION catalogue_source.capture_game_updates() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $capture$
BEGIN
  WITH changes AS MATERIALIZED (
    SELECT after_row.id,
      before_row.slug AS previous_slug, after_row.slug AS canonical_slug,
      (before_row.slug, before_row.title, before_row.developer, nullif(before_row.cover_image, '') IS NOT NULL,
        before_row.tags, before_row.genres, before_row.description)
      IS DISTINCT FROM
      (after_row.slug, after_row.title, after_row.developer, nullif(after_row.cover_image, '') IS NOT NULL,
        after_row.tags, after_row.genres, after_row.description) AS sitemap_changed,
      row_number() OVER (ORDER BY after_row.id) AS position
    FROM updated_games_before before_row JOIN updated_games_after after_row USING (id)
    WHERE to_jsonb(before_row) IS DISTINCT FROM to_jsonb(after_row)
  ), totals AS (
    SELECT count(*) AS count, max(position) FILTER (WHERE sitemap_changed) AS withdrawal_position
    FROM changes
  ), reserved AS (
    UPDATE catalogue_source.checkpoint checkpoint
      SET revision = checkpoint.revision + totals.count,
        sitemap_revision = coalesce(checkpoint.revision + totals.withdrawal_position, checkpoint.sitemap_revision),
        withdrawal_revision = coalesce(checkpoint.revision + totals.withdrawal_position, checkpoint.withdrawal_revision)
      FROM totals WHERE checkpoint.singleton AND totals.count > 0
      RETURNING checkpoint.revision - totals.count AS first_revision
  )
  INSERT INTO catalogue_source.outbox (revision, dataset, entity_id, previous_slug, canonical_slug,
    operation, sitemap_changed, requires_withdrawal_check)
  SELECT reserved.first_revision + changes.position, 'games', changes.id,
    changes.previous_slug, changes.canonical_slug, 'UPDATE', changes.sitemap_changed, changes.sitemap_changed
  FROM reserved CROSS JOIN changes;
  IF NOT FOUND AND EXISTS (
    SELECT 1 FROM updated_games_after
  ) AND NOT EXISTS (SELECT 1 FROM catalogue_source.checkpoint WHERE singleton) THEN
    RAISE EXCEPTION 'Missing catalogue source checkpoint';
  END IF;
  RETURN NULL;
END;
$capture$;
REVOKE ALL ON FUNCTION catalogue_source.capture_game_updates() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER catalogue_capture_change ON public.games;
CREATE TRIGGER catalogue_capture_change AFTER INSERT OR DELETE ON public.games
  FOR EACH ROW EXECUTE FUNCTION catalogue_source.capture_change('id');
CREATE TRIGGER catalogue_capture_game_update AFTER UPDATE ON public.games
  REFERENCING OLD TABLE AS updated_games_before NEW TABLE AS updated_games_after
  FOR EACH STATEMENT EXECUTE FUNCTION catalogue_source.capture_game_updates();

COMMIT;
