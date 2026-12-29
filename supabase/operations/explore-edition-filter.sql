-- Remove a disputed commercial Steam link from Explore ranking eligibility
-- before grouping, counting or pagination. Direct access and ownership stay intact.
-- In an explicit transaction set verdict.edition_filter to apply or rollback.
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

DO $operation$
DECLARE
  mode text := current_setting('verdict.edition_filter', true);
  target regprocedure := 'public.explore_catalogue_page(text,integer,text,text,text,integer,integer,date)'::regprocedure;
  incumbent constant text := '89ef0e643666ffda490aa299020d793b379573ec6e282a8bb52d2c785ce7173b';
  corrected constant text := '65bd1ed9a0c69fd8e3dac4b26bdbf5771190f123c386dd0c1d9f5934319744bb';
  predicate constant text := $guard$(g.id IS DISTINCT FROM 'eb9802ad-b53e-4a0b-8cff-c811ab200fe5'::uuid OR g.slug IS DISTINCT FROM 'deltarune-itch' OR g.steam_app_id IS DISTINCT FROM 1671210) AND $guard$;
  anchor text;
  body text;
  original_acl aclitem[];
  original_owner oid;
BEGIN
  IF mode IS NULL OR mode NOT IN ('apply', 'rollback') THEN
    RAISE EXCEPTION 'Explicit Explore operation direction required';
  END IF;

  SELECT replace(p.prosrc,E'\r\n',E'\n'), p.proacl, p.proowner
    INTO STRICT body, original_acl, original_owner FROM pg_proc p
    WHERE p.oid=target AND NOT p.prosecdef AND p.provolatile='s'
      AND p.proconfig=ARRAY['search_path=""'] AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql');
  IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM
      (CASE WHEN mode='apply' THEN incumbent ELSE corrected END) THEN
    RAISE EXCEPTION 'Explore source differs from reviewed baseline';
  END IF;
  FOREACH anchor IN ARRAY ARRAY[E'FROM public.games g\n      WHERE ', E'FROM public.explore_inputs g\n      WHERE '] LOOP
    body := CASE WHEN mode='apply' THEN replace(body,anchor,anchor||predicate)
      ELSE replace(body,anchor||predicate,anchor) END;
  END LOOP;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM
      (CASE WHEN mode='apply' THEN corrected ELSE incumbent END) THEN
    RAISE EXCEPTION 'Unexpected Explore candidate';
  END IF;
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION public.explore_catalogue_page(
      p_type text, p_year integer DEFAULT 0, p_genre text DEFAULT '',
      p_platform text DEFAULT '', p_sort text DEFAULT 'default',
      p_page integer DEFAULT 1, p_page_size integer DEFAULT 20,
      p_day date DEFAULT CURRENT_DATE
    ) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS %L
  $ddl$, body);
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid=target AND p.prosrc=body AND NOT p.prosecdef
      AND p.provolatile='s' AND p.proconfig=ARRAY['search_path=""']
      AND p.proowner=original_owner AND p.proacl IS NOT DISTINCT FROM original_acl
  ) THEN RAISE EXCEPTION 'Explore replacement differed from expected result'; END IF;
END;
$operation$;
