-- Installed on 2026-12-27. Run with psql outside a transaction and only
-- after checking writer activity. Each partial index serves multiple genres.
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

RESET statement_timeout;
RESET lock_timeout;
