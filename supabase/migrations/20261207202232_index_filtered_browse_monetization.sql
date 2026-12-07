-- Support selective Browse monetization filters before visiting the catalogue heap.
-- Keep the predicate independent of parameter values in PostgREST plans.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';
CREATE INDEX idx_games_browse_monetization ON public.games (monetization)
WHERE cover_image IS NOT NULL;
COMMIT;
