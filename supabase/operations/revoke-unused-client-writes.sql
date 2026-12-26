-- Operational tables are written only by service and direct scheduler roles.
-- Row level security already rejects client writes. Remove the unused grants
-- too, so a later policy mistake or TRUNCATE cannot rely on them.
-- Reads and their existing policies are unchanged.
-- Rollback: GRANT INSERT, UPDATE, DELETE, TRUNCATE ON the same tables TO anon, authenticated.
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  public.admin_audit_log, public.api_provider_budgets, public.api_provider_usage,
  public.game_sources, public.gx_cache, public.ingest_runs, public.mobile_store_listings,
  public.player_snapshots, public.scheduler_runs, public.steam_reviews
FROM anon, authenticated;
