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

COMMIT;
