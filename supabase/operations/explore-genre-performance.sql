-- Already applied on 2026-12-27. This operator fragment is not a migration.
-- Review the active withdrawals, writer state and query plan before use.
-- Run inside an explicit transaction with SET LOCAL verdict.genre_performance
-- set to 'apply' or 'rollback'. Each direction requires its exact starting body.
-- Verify anonymous results and permissions before committing. Both directions
-- retain the original invoker and all existing access policies.
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';

DO $operation$
DECLARE
  mode text := current_setting('verdict.genre_performance', true);
  target regprocedure := 'public.explore_catalogue_page(text,integer,text,text,text,integer,integer,date)'::regprocedure;
  incumbent constant text := 'e26477c7de30ffb7999493583e01e0463e14e0062a2f221d1912dd7eb67e808b';
  corrected constant text := '89ef0e643666ffda490aa299020d793b379573ec6e282a8bb52d2c785ce7173b';
  branch constant text := replace($branch$    IF p_type='genre' AND selected_sort='popular' THEN
    RETURN (
    WITH eligible AS MATERIALIZED (
      -- Carry only ranking/identity fields through sorts. Fetch card metadata
      -- after pagination, avoiding multi-megabyte sort rows and temp spills.
      SELECT g.id,g.slug,g.release_date,g.steam_app_id,g.review_count,
        (p_platform = '' OR p_platform = ANY(g.platforms)
         OR p_platform = 'Xbox Series X|S' AND 'Xbox Series S/X' = ANY(g.platforms)) AS platform_match,
        coalesce(g.explore_title_key,regexp_replace(lower(regexp_replace(g.title, '\s*\((19|20)[0-9]{2}\)$', '')), '[^a-z0-9]', '', 'g')) AS canonical_title,
        coalesce(g.explore_year_suffix,g.title ~ '\s*\((19|20)[0-9]{2}\)$') AS year_suffix,
        coalesce(g.explore_franchise_key,regexp_replace(lower(coalesce(g.franchise,'')), '[^a-z0-9]', '', 'g')) AS franchise_key,
        coalesce(g.explore_developer_key,regexp_replace(lower(coalesce(g.developer,'')), '[^a-z0-9]', '', 'g')) AS developer_key,
        coalesce(g.explore_publisher_key,regexp_replace(lower(coalesce(g.publisher,'')), '[^a-z0-9]', '', 'g')) AS publisher_key,
        (CASE WHEN g.steam_app_id = 4465480 THEN 0 ELSE 1000 END
          + CASE WHEN g.steam_app_id = 730 THEN 4000 WHEN g.steam_app_id = 4465480 THEN -1000 ELSE 0 END
          + least(coalesce(g.current_players,0)::double precision / 1000,500)
          + coalesce(g.verdict_score,g.score,0)::text::double precision * 2
          + least(coalesce(g.review_count,0)::double precision / 1000,200)
          + coalesce(g.confidence,0)::text::double precision * 150
          + CASE WHEN g.release_date IS NULL THEN 0
            ELSE greatest(0,60-least(greatest(0,extract(epoch FROM (now() - (g.release_date::timestamp AT TIME ZONE 'UTC')))::double precision / 86400) / 30,60)) END
        ) AS representative_score
      FROM public.games g
      WHERE g.release_date <= p_day AND g.genres @> ARRAY[p_genre]
      AND CASE WHEN g.title IS NULL OR lower(g.title) LIKE '%demo%' OR lower(g.title) LIKE '%bundle' THEN g.title !~* '(?<![a-z0-9_])(demo( version)?\s*|collector[''?]s bundle)$' ELSE TRUE END AND coalesce(g.release_status,'') NOT IN ('cancelled','canceled','delisted')
      AND coalesce(g.explore_primary_safe,(public.explore_public_content_allowed(g.tags,g.genres,g.description,g.title)
      AND lower(g.title) !~ '(game of the year edition|goty edition|complete edition|ultimate edition|definitive edition|enhanced edition|digital deluxe edition|deluxe edition|director''?s cut|anniversary edition)$'
      AND lower(g.title) !~ '(?<![a-z0-9_])(season pass|expansion pass|soundtrack|artbook|starter pack|bonus content|cosmetic pack)(?![a-z0-9_])'
      AND lower(coalesce(g.description,'')) !~ '(?<![a-z0-9_])(you must own the main game|this content requires|downloadable content|expansion pack|includes the following dlc|digital deluxe edition allows access|base game\s*\+\s*(digital deluxe|season pass|art book|soundtrack)|digital art book|extra bgm pack|season pass|second and final expansion|missing link in the main story|bonuses will be given to those who purchase|content can be downloaded from the store)(?![a-z0-9_])'))
    ), forced_titles AS (
      SELECT DISTINCT v.canonical_title FROM eligible v
      WHERE v.year_suffix AND EXISTS (
        SELECT 1 FROM eligible b WHERE b.canonical_title = v.canonical_title AND NOT b.year_suffix AND (
          v.franchise_key <> '' AND v.franchise_key = b.franchise_key
          OR v.developer_key <> '' AND v.developer_key = b.developer_key
          OR v.publisher_key <> '' AND v.publisher_key = b.publisher_key
          OR abs(v.release_date-b.release_date) <= 730)
      )
    ), grouped AS (
      SELECT e.*, CASE
        WHEN e.steam_app_id IN (10,80,240,730,4465480) THEN 'special:counter-strike'
        WHEN e.year_suffix OR f.canonical_title IS NOT NULL OR e.steam_app_id IS NULL THEN 'title:' || e.canonical_title
        ELSE 'steam:' || e.steam_app_id::text END AS canonical_group
      FROM eligible e LEFT JOIN forced_titles f USING (canonical_title)
    ), representatives AS (
      SELECT DISTINCT ON (canonical_group) g.*
      FROM grouped g ORDER BY canonical_group, representative_score DESC, id
    ), filtered AS MATERIALIZED (
      SELECT id, slug, coalesce(review_count,0) AS popularity FROM representatives WHERE platform_match
    ), page_rows AS MATERIALIZED (
      SELECT * FROM filtered ORDER BY popularity DESC, slug COLLATE "en-US-x-icu"
      OFFSET (p_page-1)*p_page_size LIMIT p_page_size
    ), page AS (
      SELECT id, row_number() OVER (ORDER BY popularity DESC,slug COLLATE "en-US-x-icu") AS position FROM page_rows
    )
    SELECT jsonb_build_object(
      'count',(SELECT count(*) FROM filtered),
      'fetchedAt',now(),
      'rows',coalesce(jsonb_agg(jsonb_build_object(
        'id',g.id,'rawg_id',g.rawg_id,'slug',g.slug,'title',g.title,'release_date',g.release_date,
        'release_status',g.release_status,'cover_image',g.cover_image,'header_image',g.header_image,
        'steam_app_id',g.steam_app_id,'score',g.score,'verdict_score',g.verdict_score,'confidence',g.confidence,
        'review_count',g.review_count,'platforms',g.platforms,'genres',g.genres,'tags',g.tags,'created_at',g.created_at,
        'ranking_score',CASE WHEN coalesce(g.verdict_score,0) > 0
          THEN g.verdict_score::text::double precision * (0.5 + coalesce(g.confidence,0)::text::double precision * 0.5)
            + 70::double precision * (0.5 - coalesce(g.confidence,0)::text::double precision * 0.5)
          ELSE (coalesce(g.score,0)::text::double precision * coalesce(g.review_count,0)::double precision + 75::double precision * 200)
            / (coalesce(g.review_count,0)::double precision + 200) END,'rank',NULL::bigint
      ) ORDER BY p.position),'[]'::jsonb)
    ) FROM page p JOIN public.games g ON g.id=p.id
    );
    END IF;
$branch$, E'\r\n', E'\n');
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
  -- The source digest pins the insertion point as well as the unchanged fallback.
  IF mode='apply' THEN
    body := overlay(body placing branch from strpos(body,'    RETURN (') for 0);
  ELSE
    body := overlay(body placing '' from strpos(body,branch) for length(branch));
  END IF;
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
