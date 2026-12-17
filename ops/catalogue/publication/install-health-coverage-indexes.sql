-- Protected installation independent of publication. No catalogue row changes.
-- Both indexes must commit together. Fail on any pre-existing names or contention.
BEGIN;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='3500ms';
SET LOCAL transaction_timeout='7500ms';
SET LOCAL search_path=pg_catalog;
SET LOCAL max_parallel_maintenance_workers=0;
CREATE INDEX games_maintenance_coverage_idx
  ON public.games (id) INCLUDE (last_enriched_at, igdb_id, steam_app_id);
CREATE INDEX steam_reviews_maintenance_coverage_idx
  ON public.steam_reviews (game_id) INCLUDE (steam_app_id, fetched_at);
COMMIT;
