-- The ordered partial index is installed concurrently via the release runbook
-- before this function is enabled in the application.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

CREATE FUNCTION public.newest_browse_ids(p_day date, p_reviewed_slugs text[])
RETURNS TABLE (id uuid, release_date date)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH input AS (
    SELECT p_day AS day, p_reviewed_slugs AS slugs
    WHERE p_day IS NOT NULL AND cardinality(p_reviewed_slugs) BETWEEN 0 AND 64
  ),
  confirmed AS (
    SELECT g.id, g.release_date
    FROM public.games g CROSS JOIN input i
    WHERE g.release_date <= i.day
      AND g.release_status IN ('released', 'full release', 'full_release', 'full-release')
      AND (g.explore_primary_safe OR g.explore_primary_safe IS NULL)
      AND g.cover_image IS NOT NULL AND g.cover_image <> ''
    ORDER BY g.release_date DESC, g.id
    LIMIT 500
  ),
  reviewed AS (
    SELECT g.id, g.release_date
    FROM public.games g CROSS JOIN input i
    WHERE g.release_date <= i.day AND g.slug = ANY(i.slugs)
      AND NOT coalesce(g.release_status IN ('released', 'full release', 'full_release', 'full-release'), false)
      AND (g.explore_primary_safe OR g.explore_primary_safe IS NULL)
      AND g.cover_image IS NOT NULL AND g.cover_image <> ''
  )
  SELECT candidates.id, candidates.release_date
  FROM (SELECT * FROM confirmed UNION ALL SELECT * FROM reviewed) candidates
  ORDER BY candidates.release_date DESC, candidates.id
  LIMIT 500
$$;

REVOKE ALL ON FUNCTION public.newest_browse_ids(date, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.newest_browse_ids(date, text[]) TO anon, authenticated;
COMMIT;
