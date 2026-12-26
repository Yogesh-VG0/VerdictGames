// Once per independent health check. Report effective privileges, never a
// connection string, role name, row, or claim that writes have been exercised.
export async function maintenanceAccess(tx) {
  const [row] = await tx`
    WITH targets AS MATERIALIZED (
      SELECT c.oid, c.relowner, c.relrowsecurity
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p')
        AND c.relname IN ('admin_audit_log','api_provider_budgets','api_provider_usage',
          'game_sources','gx_cache','ingest_runs','mobile_store_listings',
          'player_snapshots','scheduler_runs','steam_reviews')
    ), permissions AS (
      SELECT t.*, action,
        has_table_privilege(current_user, t.oid, action) AS caller,
        has_table_privilege('service_role', t.oid, action) AS service,
        has_table_privilege('anon', t.oid, action) AS anonymous,
        has_table_privilege('authenticated', t.oid, action) AS signed_in,
        CASE WHEN action IN ('INSERT','UPDATE') THEN
          has_any_column_privilege('anon', t.oid, action) OR
          has_any_column_privilege('authenticated', t.oid, action)
        ELSE false END AS client_columns
      FROM targets t CROSS JOIN (VALUES ('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE')) AS a(action)
    )
    SELECT count(DISTINCT oid)::int AS tables,
      count(DISTINCT oid) FILTER (WHERE relrowsecurity)::int AS protected_tables,
      current_user=session_user AS session_role,
      current_user='postgres' AS postgres_role,
      coalesce(bool_and(relowner=current_user::regrole::oid),false) AS owns_all,
      pg_has_role(current_user,'anon','USAGE') OR
        pg_has_role(current_user,'authenticated','USAGE') AS can_use_client_roles,
      count(*) FILTER (WHERE caller)::int AS caller_grants,
      count(*) FILTER (WHERE service)::int AS service_grants,
      (count(*) FILTER (WHERE anonymous)+count(*) FILTER (WHERE signed_in))::int AS client_grants,
      count(*) FILTER (WHERE client_columns)::int AS client_column_pairs
    FROM permissions`;
  if (!row || row.tables !== 10) throw new Error('Incomplete maintenance access inventory');
  return row;
}
