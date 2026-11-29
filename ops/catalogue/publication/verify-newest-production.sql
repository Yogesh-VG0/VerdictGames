-- Run with psql after the pressure gate, index and RPC migration, using
-- reviewed_slugs as the PostgreSQL text-array literal from deployed source.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '1500ms';
SET LOCAL lock_timeout = '250ms';

SELECT coalesce((
  SELECT i.indisready AND i.indisvalid AND i.indislive
  FROM pg_index i
  WHERE i.indexrelid = to_regclass('public.idx_games_confirmed_release_order')
    AND i.indrelid = 'public.games'::regclass
), false) AND coalesce((
  SELECT NOT p.prosecdef AND p.provolatile = 's'
    AND has_function_privilege('anon', p.oid, 'EXECUTE')
    AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
    AND NOT EXISTS (
      SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
      WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
    )
  FROM pg_proc p
  WHERE p.oid = to_regprocedure('public.newest_browse_ids(date,text[])')
), false) AS preflight_ok \gset
\if :preflight_ok
\else
  \echo Newest index or RPC permission verification failed.
  SELECT 1 / 0;
\endif

SET LOCAL ROLE anon;
WITH input AS (
  SELECT (now() AT TIME ZONE 'UTC')::date AS day, :'reviewed_slugs'::text[] AS slugs
), legacy AS (
  SELECT g.id, g.release_date FROM public.games g CROSS JOIN input x
  WHERE g.release_date <= x.day
    AND (g.release_status IN ('released', 'full release', 'full_release', 'full-release') OR g.slug = ANY(x.slugs))
    AND (g.explore_primary_safe OR g.explore_primary_safe IS NULL)
    AND g.cover_image IS NOT NULL AND g.cover_image <> ''
  ORDER BY g.release_date DESC, g.id LIMIT 500
), candidate AS (
  SELECT c.id, c.release_date FROM input x
  CROSS JOIN LATERAL public.newest_browse_ids(x.day, x.slugs) c
), compared AS (
  SELECT cardinality((SELECT slugs FROM input)) BETWEEN 1 AND 64
    AND ARRAY(SELECT id FROM legacy ORDER BY release_date DESC, id)
      = ARRAY(SELECT id FROM candidate ORDER BY release_date DESC, id) AS ok,
    (SELECT count(*) FROM legacy) AS legacy_count,
    (SELECT count(*) FROM candidate) AS candidate_count
)
SELECT ok AS parity_ok, legacy_count, candidate_count FROM compared \gset
\echo Newest IDs: legacy=:legacy_count candidate=:candidate_count ordered_parity=:parity_ok
\if :parity_ok
\else
  SELECT 1 / 0;
\endif
ROLLBACK;
