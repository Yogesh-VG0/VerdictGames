-- Installed on 2026-12-27 and 2026-12-28. Run with psql outside a transaction and only
-- after checking writer activity. The first three indexes each serve multiple genres.
-- A same-name index with a different definition or invalid state requires
-- inspection. Never recreate an existing index automatically.
\set ON_ERROR_STOP on
SET lock_timeout = '250ms';
SET statement_timeout = '22s';

SELECT to_regclass('public.idx_games_genre_puzzle_dates') IS NULL AS missing \gset
\if :missing
CREATE INDEX CONCURRENTLY idx_games_genre_puzzle_dates
  ON public.games (release_date)
  WHERE genres @> ARRAY['Puzzle']::text[]
     OR genres @> ARRAY['Platformer']::text[];
\endif
SELECT indisready, indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index WHERE indexrelid = 'public.idx_games_genre_puzzle_dates'::regclass;

SELECT to_regclass('public.idx_games_genre_racing_dates') IS NULL AS missing \gset
\if :missing
CREATE INDEX CONCURRENTLY idx_games_genre_racing_dates
  ON public.games (release_date)
  WHERE genres @> ARRAY['Fighting']::text[]
     OR genres @> ARRAY['Racing']::text[]
     OR genres @> ARRAY['Sports']::text[];
\endif
SELECT indisready, indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index WHERE indexrelid = 'public.idx_games_genre_racing_dates'::regclass;

SELECT to_regclass('public.idx_games_genre_shooter_dates') IS NULL AS missing \gset
\if :missing
CREATE INDEX CONCURRENTLY idx_games_genre_shooter_dates
  ON public.games (release_date)
  WHERE genres @> ARRAY['Shooter']::text[]
     OR genres @> ARRAY['Simulation']::text[];
\endif
SELECT indisready, indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index WHERE indexrelid = 'public.idx_games_genre_shooter_dates'::regclass;

-- The Action predicate matches the popular-genre source query in
-- explore-genre-performance.sql. Keep visibility and classification in the
-- invoker query. Changes to player counts do not change index membership.
SELECT to_regclass('public.idx_games_genre_action_dates') IS NULL AS missing \gset
\if :missing
CREATE INDEX CONCURRENTLY idx_games_genre_action_dates
  ON public.games (release_date)
  WHERE genres @> ARRAY['Action'::text]
    AND CASE WHEN title IS NULL OR lower(title) LIKE '%demo%' OR lower(title) LIKE '%bundle'
        THEN title !~* '(?<![a-z0-9_])(demo( version)?\s*|collector[''?]s bundle)$'
        ELSE TRUE END
    AND coalesce(release_status,'') NOT IN ('cancelled','canceled','delisted');
\endif
SELECT indisready, indisvalid, pg_get_indexdef(indexrelid)
FROM pg_index WHERE indexrelid = 'public.idx_games_genre_action_dates'::regclass;

RESET statement_timeout;
RESET lock_timeout;
