-- Run while the trial lease is live, after verifying the persisted D1 slot
-- and draining the trial runner. Preserve both histories during promotion.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;

LOCK TABLE public.games, public.player_snapshots IN SHARE ROW EXCLUSIVE MODE NOWAIT;

DO $promote$
DECLARE
  markers text[];
  cutoff bigint;
  expires_at bigint;
BEGIN
  SELECT array_agg(encode(t.tgargs, 'escape') ORDER BY t.tgname) INTO markers
  FROM pg_trigger t
  WHERE (t.tgname, t.tgrelid) IN (('hosted_player_writer_activity', 'public.games'::regclass),
      ('hosted_player_writer_history', 'public.player_snapshots'::regclass))
    AND t.tgfoid = 'catalogue_mutation.reject_incumbent_player_write()'::regprocedure
    AND t.tgenabled = 'A' AND t.tgnargs = 2 AND NOT t.tgisinternal;
  IF coalesce(cardinality(markers), 0) <> 2 OR markers[1] <> markers[2] THEN
    RAISE EXCEPTION 'The exact player writer trial is unavailable';
  END IF;
  cutoff := split_part(markers[1], chr(92) || '000', 1)::bigint;
  expires_at := split_part(markers[1], chr(92) || '000', 2)::bigint;
  IF expires_at <> cutoff + 45 * 60 * 1000 OR extract(epoch FROM clock_timestamp()) * 1000 >= expires_at THEN
    RAISE EXCEPTION 'The player writer trial has expired';
  END IF;

  EXECUTE format($history$
    CREATE OR REPLACE TRIGGER hosted_player_writer_history BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.player_snapshots
    FOR EACH STATEMENT EXECUTE FUNCTION catalogue_mutation.reject_incumbent_player_write(%L,'0')
  $history$, cutoff);
  EXECUTE format($activity$
    CREATE OR REPLACE TRIGGER hosted_player_writer_activity AFTER UPDATE ON public.games FOR EACH ROW
    WHEN (ROW(OLD.current_players, OLD.peak_players_24h, OLD.players_updated_at, OLD.momentum) IS DISTINCT FROM
          ROW(NEW.current_players, NEW.peak_players_24h, NEW.players_updated_at, NEW.momentum))
    EXECUTE FUNCTION catalogue_mutation.reject_incumbent_player_write(%L,'0')
  $activity$, cutoff);
END;
$promote$;

ALTER TABLE public.games ENABLE ALWAYS TRIGGER hosted_player_writer_activity;
ALTER TABLE public.player_snapshots ENABLE ALWAYS TRIGGER hosted_player_writer_history;
COMMIT;
