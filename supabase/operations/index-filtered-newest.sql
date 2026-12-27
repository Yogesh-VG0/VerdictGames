-- Applied on 2026-12-27. Filtered Newest also admits reviewed slugs through
-- idx_games_slug. Keep this index small by excluding unknown statuses.
-- For a new database only, run with psql outside a transaction after the
-- production pressure check. A same-name index must be inspected, never replaced.
\set ON_ERROR_STOP on
SELECT to_regclass('public.idx_games_newest_public_status') IS NULL AS missing \gset
\if :missing
SET lock_timeout = '250ms';
SET statement_timeout = '10s';
CREATE INDEX CONCURRENTLY idx_games_newest_public_status
  ON public.games (release_status, release_date DESC, id)
  WHERE release_status IS NOT NULL
    AND (explore_primary_safe = true OR explore_primary_safe IS NULL)
    AND cover_image IS NOT NULL;
RESET statement_timeout;
RESET lock_timeout;
\endif
SELECT indisready, indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index
WHERE indexrelid = 'public.idx_games_newest_public_status'::regclass;
