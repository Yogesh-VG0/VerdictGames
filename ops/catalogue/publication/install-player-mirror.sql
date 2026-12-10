-- Apply only using the reviewed production database operator.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
CREATE SCHEMA catalogue_player_mirror;
REVOKE ALL ON SCHEMA catalogue_player_mirror FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE catalogue_player_mirror.outbox (
  revision bigint GENERATED ALWAYS AS IDENTITY (CACHE 1) PRIMARY KEY,
  game_id uuid NOT NULL,
  slug text NOT NULL,
  app_id integer NOT NULL CHECK (app_id > 0),
  observed_at timestamptz NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  players integer NOT NULL CHECK (players >= 0)
);
REVOKE ALL ON catalogue_player_mirror.outbox FROM PUBLIC, anon, authenticated, service_role, catalogue_publisher_probe;

CREATE FUNCTION catalogue_player_mirror.capture_steam_observations() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF current_setting('application_name') <> 'verdict-steam-observation-writer' OR session_user <> 'postgres' THEN
    RETURN NULL;
  END IF;
  -- Revisions are assigned under one transaction lock so an uncommitted
  -- earlier write cannot appear behind a durable consumer checkpoint.
  IF NOT pg_catalog.pg_try_advisory_xact_lock(1361935219, 808157205) THEN
    RAISE EXCEPTION 'Player observation receipt is busy' USING ERRCODE = '55P03';
  END IF;
  INSERT INTO catalogue_player_mirror.outbox (game_id,slug,app_id,observed_at,players)
  VALUES (NEW.id,NEW.slug,NEW.steam_app_id,NEW.players_updated_at,NEW.current_players);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION catalogue_player_mirror.capture_steam_observations() FROM PUBLIC, anon, authenticated, service_role, catalogue_publisher_probe;
CREATE TRIGGER steam_player_mirror_receipt
AFTER UPDATE OF current_players, players_updated_at ON public.games
FOR EACH ROW
WHEN (NEW.id = OLD.id AND NEW.slug = OLD.slug AND NEW.steam_app_id = OLD.steam_app_id
  AND NEW.steam_app_id > 0 AND NEW.current_players >= 0 AND NEW.players_updated_at IS NOT NULL
  AND (OLD.players_updated_at IS NULL OR NEW.players_updated_at > OLD.players_updated_at))
EXECUTE FUNCTION catalogue_player_mirror.capture_steam_observations();

-- The existing proof reader may only fetch the small immutable receipt fields.
-- Scope changes are checked at read time without granting base-table access.
CREATE VIEW catalogue_player_mirror.committed_observations WITH (security_barrier = true) AS
SELECT o.revision,o.game_id,o.slug,o.app_id,o.observed_at,o.captured_at,o.players,
  EXISTS (SELECT 1 FROM public.games g
    WHERE g.id=o.game_id AND g.slug=o.slug AND g.steam_app_id=o.app_id
      AND g.players_updated_at>=o.observed_at) AS current_mapping
FROM catalogue_player_mirror.outbox o;
REVOKE ALL ON catalogue_player_mirror.committed_observations FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA catalogue_player_mirror TO catalogue_publisher_probe;
GRANT SELECT ON catalogue_player_mirror.committed_observations TO catalogue_publisher_probe;
COMMIT;
