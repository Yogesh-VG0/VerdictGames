BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;

LOCK TABLE public.games, public.player_snapshots IN SHARE ROW EXCLUSIVE MODE NOWAIT;

CREATE FUNCTION catalogue_mutation.reject_incumbent_player_write() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $guard$
BEGIN
  IF TG_ARGV[1]::bigint = 0 OR extract(epoch FROM clock_timestamp()) * 1000 < TG_ARGV[1]::bigint THEN
    RAISE EXCEPTION 'Player observations are owned by hosted collection' USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END;
$guard$;
REVOKE ALL ON FUNCTION catalogue_mutation.reject_incumbent_player_write() FROM PUBLIC;

DO $install$
DECLARE
  cutoff bigint := ceil(extract(epoch FROM clock_timestamp()) * 1000);
  expires_at bigint := cutoff + 45 * 60 * 1000;
  last_observed timestamptz;
BEGIN
  SELECT recorded_at INTO last_observed FROM public.player_snapshots ORDER BY recorded_at DESC LIMIT 1;
  IF last_observed > to_timestamp(cutoff / 1000.0) THEN
    RAISE EXCEPTION 'An incumbent observation is newer than the writer boundary';
  END IF;

  EXECUTE format($history$
    CREATE TRIGGER hosted_player_writer_history BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.player_snapshots
    FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_incumbent_player_write(%L,%L)
  $history$, cutoff, expires_at);

  EXECUTE format($activity$
    CREATE TRIGGER hosted_player_writer_activity AFTER UPDATE ON public.games FOR EACH ROW
    WHEN (ROW(OLD.current_players, OLD.peak_players_24h, OLD.players_updated_at, OLD.momentum) IS DISTINCT FROM
          ROW(NEW.current_players, NEW.peak_players_24h, NEW.players_updated_at, NEW.momentum))
    EXECUTE FUNCTION catalogue_mutation.reject_incumbent_player_write(%L,%L)
  $activity$, cutoff, expires_at);
END;
$install$;

ALTER TABLE public.games ENABLE ALWAYS TRIGGER hosted_player_writer_activity;
ALTER TABLE public.player_snapshots ENABLE ALWAYS TRIGGER hosted_player_writer_history;
COMMIT;
