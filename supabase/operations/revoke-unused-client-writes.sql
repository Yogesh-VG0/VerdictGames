-- Offline proposal. Requires independent caller and policy review, exact ACL
-- before-images, recovery readiness and separate production authorization.
-- Execute inside a short explicit transaction. ROLLBACK on any discrepancy.
-- After commit restore only from the verified before-images, never from counts.
SET LOCAL lock_timeout = '100ms';
SET LOCAL statement_timeout = '5s';

DO $review$
DECLARE
  prior_path text := pg_catalog.current_setting('search_path');
BEGIN
  PERFORM pg_catalog.set_config('search_path','pg_catalog',true);

  DECLARE
    targets constant regclass[] := ARRAY[
      'public.admin_audit_log'::regclass,
      'public.api_provider_budgets'::regclass,
      'public.api_provider_usage'::regclass,
      'public.game_sources'::regclass,
      'public.gx_cache'::regclass,
      'public.ingest_runs'::regclass,
      'public.mobile_store_listings'::regclass,
      'public.player_snapshots'::regclass,
      'public.scheduler_runs'::regclass,
      'public.steam_reviews'::regclass
    ];
    target regclass;
    client regrole;
    action text;
    before_change boolean;
    owner_id oid := current_user::regrole::oid;
  BEGIN
    IF current_setting('search_path') <> 'pg_catalog' OR EXISTS (
      SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated') AND (rolsuper OR rolbypassrls)
    ) THEN
      RAISE EXCEPTION 'Unexpected execution environment';
    END IF;
    IF cardinality(targets) <> 10 OR (SELECT count(DISTINCT id) FROM unnest(targets) id) <> 10 THEN
      RAISE EXCEPTION 'Unexpected target set';
    END IF;
    -- Fail fast on active writers. Never queue behind maintenance.
    FOREACH target IN ARRAY targets LOOP
      EXECUTE format('LOCK TABLE ONLY %s IN SHARE ROW EXCLUSIVE MODE NOWAIT', target);
    END LOOP;

    FOREACH before_change IN ARRAY ARRAY[true,false] LOOP
      FOREACH target IN ARRAY targets LOOP
        IF NOT EXISTS (SELECT FROM pg_class WHERE oid=target AND relkind='r'
                       AND relowner=owner_id AND relrowsecurity AND relnamespace='public'::regnamespace)
           OR EXISTS (SELECT FROM pg_inherits WHERE inhparent=target OR inhrelid=target) THEN
          RAISE EXCEPTION 'Unexpected ownership, relation type or RLS';
        END IF;
        FOREACH client IN ARRAY ARRAY['anon'::regrole,'authenticated'::regrole] LOOP
          -- Table grants can mask column rights. A table revoke can remove both.
          IF before_change AND (SELECT count(*) FROM pg_class c, LATERAL aclexplode(c.relacl) a
            WHERE c.oid=target AND a.grantee=client AND a.grantor=owner_id
              AND a.privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')) <> 4 THEN
            RAISE EXCEPTION 'Unexpected direct grants';
          END IF;
          IF EXISTS (
            WITH paths AS (
              SELECT false AS col, a.* FROM pg_class c, LATERAL aclexplode(c.relacl) a
                WHERE c.oid=target
              UNION ALL
              SELECT true, a.* FROM pg_attribute c, LATERAL aclexplode(c.attacl) a
                WHERE c.attrelid=target AND c.attnum>0 AND NOT c.attisdropped
            )
            SELECT FROM paths
            WHERE privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE')
              AND CASE WHEN grantee=0 THEN true
                       WHEN grantee=client THEN col OR is_grantable OR grantor<>owner_id OR NOT before_change
                       ELSE pg_has_role(client,grantee,'MEMBER') OR pg_has_role(client,grantee,'USAGE') END
          ) THEN
            RAISE EXCEPTION 'Unexpected client write path';
          END IF;
          FOREACH action IN ARRAY ARRAY['INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
            IF has_table_privilege(client,target,action) IS DISTINCT FROM before_change
               OR has_table_privilege('service_role',target,action) IS NOT TRUE
               OR (CASE WHEN action IN ('INSERT','UPDATE') THEN
                    has_any_column_privilege(client,target,action) IS DISTINCT FROM before_change
                  ELSE false END) THEN
              RAISE EXCEPTION 'Unexpected effective privileges';
            END IF;
          END LOOP;
        END LOOP;
      END LOOP;
      IF before_change THEN
        FOREACH target IN ARRAY targets LOOP
          EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM anon, authenticated RESTRICT', target);
        END LOOP;
      END IF;
    END LOOP;
  END;
  PERFORM pg_catalog.set_config('search_path',prior_path,true);
END
$review$;
