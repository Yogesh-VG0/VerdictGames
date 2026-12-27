// Once per independent health check. Report effective privileges, never a
// connection string, role name, row, or claim that writes have been exercised.
export async function maintenanceAccess(tx) {
  const [row] = await tx`
    WITH targets AS MATERIALIZED (
      SELECT c.oid, c.relowner, c.relrowsecurity, c.relacl
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p')
        AND c.relname IN ('admin_audit_log','api_provider_budgets','api_provider_usage',
          'game_sources','gx_cache','ingest_runs','mobile_store_listings',
          'player_snapshots','scheduler_runs','steam_reviews')
    ), write_paths AS MATERIALIZED (
      -- Inspect ACL entries independently of effective totals. A table-wide
      -- right masks inherited and column entries on the same object.
      SELECT t.relowner, false AS col, a.grantee, a.grantor, a.is_grantable
      FROM targets t CROSS JOIN LATERAL pg_catalog.aclexplode(t.relacl) a
      WHERE a.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')
      UNION ALL
      SELECT t.relowner, true, a.grantee, a.grantor, a.is_grantable
      FROM targets t JOIN pg_catalog.pg_attribute c ON c.attrelid=t.oid
      CROSS JOIN LATERAL pg_catalog.aclexplode(c.attacl) a
      WHERE c.attnum>0 AND NOT c.attisdropped AND a.privilege_type IN ('INSERT','UPDATE')
    ), client_paths AS MATERIALIZED (
      SELECT *, grantee IN ('anon'::regrole::oid,'authenticated'::regrole::oid) AS direct
      FROM write_paths WHERE CASE WHEN grantee=0 THEN true ELSE
        pg_catalog.pg_has_role('anon',grantee,'USAGE') OR
        pg_catalog.pg_has_role('authenticated',grantee,'USAGE') OR
        -- Include non-inheriting memberships conservatively. Membership
        -- alone does not establish effective access or permission to assume a role.
        pg_catalog.pg_has_role('anon',grantee,'MEMBER') OR
        pg_catalog.pg_has_role('authenticated',grantee,'MEMBER') END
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
      count(*) FILTER (WHERE client_columns)::int AS client_column_pairs,
      (SELECT count(*)::int FROM client_paths WHERE direct AND NOT col) AS direct_client_writes,
      (SELECT count(*)::int FROM client_paths WHERE direct AND NOT col
        AND (grantor<>relowner OR is_grantable)) AS nonstandard_client_writes,
      (SELECT count(*)::int FROM client_paths WHERE NOT direct AND NOT col) AS other_table_paths,
      (SELECT count(*)::int FROM client_paths WHERE col) AS explicit_column_paths
    FROM permissions`;
  if (!row || row.tables !== 10) throw new Error('Incomplete maintenance access inventory');
  return row;
}

// Only describe departures from the pre-change ACL baseline. Even a match
// cannot establish external callers, exact ownership, RLS policy or restore safety.
export function maintenanceAccessDrift(row) {
  const expected = {
    tables: 10, protected_tables: 10, caller_grants: 40, service_grants: 40,
    client_grants: 80, client_column_pairs: 20, direct_client_writes: 80,
    nonstandard_client_writes: 0, other_table_paths: 0, explicit_column_paths: 0,
  };
  return Object.keys(expected).filter(key => row?.[key] !== expected[key]);
}
