BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1200ms';

-- The subquery runs as the requesting role, including the games visibility
-- policies. A remapped Steam app must not inherit excerpts from its old owner.
CREATE POLICY visible_steam_review_owner ON public.steam_reviews
  AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (EXISTS (
    SELECT 1 FROM public.games AS g
    WHERE g.id = steam_reviews.game_id
      AND g.steam_app_id = steam_reviews.steam_app_id
      AND g.steam_app_id > 0
  ));

-- Error details and ingest metadata belong to the maintenance process.
CREATE POLICY private_ingest_diagnostics ON public.ingest_runs
  AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (false);
COMMIT;
