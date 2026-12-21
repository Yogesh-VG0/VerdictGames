-- Standalone psql operation without a wrapping transaction. Require approval,
-- free space, low database pressure and an inspected plan that reads the
-- excerpt heap for coverage. Check for equivalent or invalid indexes first.
-- A cancelled concurrent build may leave an invalid index. Stop for review.
\set ON_ERROR_STOP on
SET lock_timeout = '250ms';
SET statement_timeout = '10s';
CREATE INDEX CONCURRENTLY idx_steam_reviews_health
  ON public.steam_reviews (game_id) INCLUDE (steam_app_id, fetched_at);
SELECT i.indisready, i.indisvalid, pg_relation_size(i.indexrelid) AS index_bytes
  FROM pg_index i
  WHERE i.indexrelid = 'public.idx_steam_reviews_health'::regclass;
RESET statement_timeout;
RESET lock_timeout;
