-- Run in psql with autocommit, outside a migration transaction.
-- Narrow Related Games tag candidates before sorting. Verify any existing
-- definition and index flags below before accepting a recovery.
\set ON_ERROR_STOP on
SET lock_timeout = '250ms';
SET statement_timeout = '22s';

SELECT to_regclass('public.idx_games_related_driving_flight') IS NULL AS missing \gset
\if :missing
CREATE INDEX CONCURRENTLY idx_games_related_driving_flight ON public.games(id)
WHERE cover_image IS NOT NULL AND cover_image <> ''
  AND (tags @> ARRAY['Driving']::text[] OR tags @> ARRAY['Flight']::text[]);
\endif

SELECT indisvalid, indisready, indislive, pg_get_indexdef(indexrelid)
FROM pg_index
WHERE indexrelid = 'public.idx_games_related_driving_flight'::regclass
  AND indrelid = 'public.games'::regclass;

SELECT to_regclass('public.idx_games_related_balance') IS NULL AS missing_balance \gset
\if :missing_balance
CREATE INDEX CONCURRENTLY idx_games_related_balance ON public.games(id)
WHERE cover_image IS NOT NULL AND cover_image <> ''
  AND tags @> ARRAY['balance']::text[];
\endif

SELECT indisvalid, indisready, indislive, pg_get_indexdef(indexrelid)
FROM pg_index
WHERE indexrelid = 'public.idx_games_related_balance'::regclass
  AND indrelid = 'public.games'::regclass;

RESET statement_timeout;
RESET lock_timeout;
