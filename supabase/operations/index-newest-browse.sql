-- Use psql without a wrapping transaction after the production pressure gate
-- passes. Verify no same-name invalid index before running this once.
\set ON_ERROR_STOP on
SET lock_timeout = '250ms';
SET statement_timeout = '10s';
CREATE INDEX CONCURRENTLY idx_games_confirmed_release_order
  ON public.games (release_date DESC, id)
  WHERE release_status IN ('released', 'full release', 'full_release', 'full-release')
    AND (explore_primary_safe OR explore_primary_safe IS NULL)
    AND cover_image IS NOT NULL;
SELECT i.indisready, i.indisvalid FROM pg_index i
  WHERE i.indexrelid = 'public.idx_games_confirmed_release_order'::regclass;
RESET statement_timeout;
RESET lock_timeout;
