-- Run only after hosted collection is disabled, every in-flight slot has
-- drained and the last D1 observation and cutover receipt are preserved.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;

LOCK TABLE public.games, public.player_snapshots IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DROP TRIGGER hosted_player_writer_activity ON public.games;
DROP TRIGGER hosted_player_writer_history ON public.player_snapshots;
DROP FUNCTION catalogue_mutation.reject_incumbent_player_write();
COMMIT;
