-- Isolated qualification only. Creating this function and granting EXECUTE
-- in a hosted project require separate approval. Fail on a name collision.
BEGIN;
CREATE FUNCTION public.studio_directory_names_v1()
RETURNS text[]
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT coalesce(array_agg(d.developer ORDER BY d.developer), ARRAY[]::text[])
  FROM (
    SELECT DISTINCT g.developer
    FROM public.games AS g
    WHERE g.developer IS NOT NULL AND g.developer <> ''
    ORDER BY g.developer
    -- One extra name signals overflow. The caller must reject that response.
    LIMIT 20001
  ) AS d
$function$;
REVOKE ALL ON FUNCTION public.studio_directory_names_v1() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.studio_directory_names_v1() TO anon;
COMMIT;
