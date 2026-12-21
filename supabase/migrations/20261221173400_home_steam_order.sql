BEGIN;
SET LOCAL lock_timeout = '200ms';
SET LOCAL statement_timeout = '1800ms';
-- Match the order of fetchEstablishedTrendingIds, including ties. Keep
-- parameterized filters out of the predicate so generic plans can use it.
CREATE INDEX games_home_steam_order_idx
  ON public.games (steam_total_count DESC NULLS LAST, id ASC)
  WHERE steam_app_id IS NOT NULL AND cover_image IS NOT NULL;
COMMIT;
