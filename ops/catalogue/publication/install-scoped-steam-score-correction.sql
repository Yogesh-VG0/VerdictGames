-- Reviewed operator install after the scoped non-delete withdrawal migration.
-- Requalify the exact source-control digest before staging any successor.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;
SET LOCAL createrole_self_grant = 'set';

DO $required$
BEGIN
  IF to_regprocedure('catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text)') IS NULL
     OR to_regclass('catalogue_score_maintenance.queue') IS NULL THEN
    RAISE EXCEPTION 'The reviewed withdrawal and score evidence schemas are required';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('catalogue_mutation.reject_scoped_publication_mutation()')
      AND encode(sha256(convert_to(replace(prosrc,E'\r\n',E'\n'),'UTF8')),'hex')
        ='c304d162a06ee8f7cefb92244d734ca61325fc8a627364f1de980a73ff90d365'
  ) OR (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled='A'
        AND tgfoid=to_regprocedure('catalogue_mutation.reject_scoped_publication_mutation()')
        AND tgname LIKE 'scoped_publication_%')<>5 THEN
    RAISE EXCEPTION 'The reviewed five-trigger catalogue freeze has changed';
  END IF;
END;
$required$;

CREATE ROLE catalogue_steam_score_executor NOLOGIN NOINHERIT;
CREATE ROLE catalogue_steam_score_reader NOLOGIN NOINHERIT;
CREATE ROLE catalogue_steam_score_operator NOLOGIN INHERIT;
GRANT catalogue_steam_score_reader TO catalogue_steam_score_operator WITH INHERIT TRUE, SET FALSE;

GRANT USAGE ON SCHEMA public, catalogue_score_maintenance TO catalogue_steam_score_reader;
GRANT USAGE ON SCHEMA catalogue_mutation TO catalogue_steam_score_operator;
GRANT SELECT (id, slug, title, developer, steam_app_id, release_date, release_status, is_adult,
  is_provisional, manual_score, steam_positive_count, steam_total_count, review_count, igdb_rating,
  rawg_metacritic, score, verdict_score, user_score, community_score, critic_score, confidence,
  score_source, updated_at) ON public.games TO catalogue_steam_score_reader;
GRANT SELECT (game_id, status, lease_id, expires_at, observation) ON catalogue_score_maintenance.queue
  TO catalogue_steam_score_reader;
CREATE POLICY steam_score_reader_games ON public.games
  FOR SELECT TO catalogue_steam_score_reader USING (true);
CREATE POLICY steam_score_reader_queue ON catalogue_score_maintenance.queue
  FOR SELECT TO catalogue_steam_score_reader USING (status='prepared');

GRANT USAGE ON SCHEMA public, catalogue_mutation, catalogue_score_maintenance TO catalogue_steam_score_executor;
GRANT SELECT (id, slug, steam_app_id, updated_at, release_date, release_status, is_adult,
  is_provisional, manual_score, steam_positive_count, steam_total_count, review_count)
  ON public.games TO catalogue_steam_score_executor;
GRANT UPDATE (steam_positive_count, steam_total_count, review_count, user_score, score_source, confidence,
  community_score, critic_score, critic_source_count, score, verdict_score, verdict_label)
  ON public.games TO catalogue_steam_score_executor;
GRANT SELECT (command_id, source_xid, targets, outcome, automated, result)
  ON catalogue_mutation.receipts TO catalogue_steam_score_executor;
GRANT SELECT ON catalogue_score_maintenance.queue TO catalogue_steam_score_executor;
GRANT UPDATE (status) ON catalogue_score_maintenance.queue TO catalogue_steam_score_executor;
CREATE POLICY steam_score_executor_queue ON catalogue_score_maintenance.queue
  FOR SELECT TO catalogue_steam_score_executor USING (true);
CREATE POLICY steam_score_executor_queue_write ON catalogue_score_maintenance.queue
  FOR UPDATE TO catalogue_steam_score_executor USING (status='prepared') WITH CHECK (status='applied');
CREATE POLICY steam_score_executor_read ON public.games
  FOR SELECT TO catalogue_steam_score_executor USING (true);
CREATE POLICY steam_score_executor_write ON public.games
  FOR UPDATE TO catalogue_steam_score_executor USING (true)
  WITH CHECK (is_adult IS NOT TRUE AND manual_score IS NULL AND is_provisional IS NOT TRUE);

CREATE FUNCTION catalogue_mutation.apply_scoped_steam_score(p_command uuid, p_game uuid,
  p_slug text, p_revision timestamptz, p_evidence jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $score$
DECLARE
  observed timestamptz;
  votes integer;
  positive integer;
  app integer;
  proposal jsonb;
BEGIN
  IF p_game IS NULL OR p_revision IS NULL OR p_slug IS NULL OR p_slug !~ '^[a-z0-9-]{1,100}$'
     OR NOT EXISTS (
       SELECT 1 FROM catalogue_mutation.receipts r WHERE r.command_id=p_command
         AND r.source_xid=pg_catalog.pg_current_xact_id_if_assigned() AND r.automated
         AND r.outcome='committed' AND r.result IS NULL
         AND pg_catalog.jsonb_array_length(r.targets->'games') BETWEEN 1 AND 5
         AND (r.targets->'games') @> pg_catalog.jsonb_build_array(p_game)
     )
     OR NOT EXISTS (
       SELECT 1 FROM catalogue_score_maintenance.queue q WHERE q.game_id=p_game
         AND q.status='prepared' AND q.lease_id IS NULL AND q.expires_at>pg_catalog.statement_timestamp()
         AND q.observation=p_evidence
     ) THEN
    RAISE EXCEPTION 'A current scoped claim and prepared observation are required' USING ERRCODE='55000';
  END IF;

  observed := (p_evidence#>>'{observation,observedAt}')::timestamptz;
  votes := (p_evidence#>>'{observation,total}')::integer;
  positive := (p_evidence#>>'{observation,positive}')::integer;
  app := (p_evidence->>'appId')::integer;
  proposal := p_evidence->'proposed';
  IF p_evidence->>'id' IS DISTINCT FROM p_game::text
     OR p_evidence->>'canonicalSlug' IS DISTINCT FROM p_slug
     OR p_evidence#>>'{observation,provider}' IS DISTINCT FROM 'steam'
     OR p_evidence#>>'{observation,formula}' IS DISTINCT FROM 'verdict-v2-steam-wilson-half-up'
     OR observed IS NULL OR observed>pg_catalog.statement_timestamp()
     OR observed<=pg_catalog.statement_timestamp()-interval '48 hours'
     OR app IS NULL OR app<=0 OR votes IS NULL OR votes<=0
     OR positive IS NULL OR positive NOT BETWEEN 0 AND votes
     OR (p_evidence#>>'{observation,negative}')::integer IS DISTINCT FROM votes-positive
     OR (proposal->>'steam_positive_count')::integer IS DISTINCT FROM positive
     OR (proposal->>'steam_total_count')::integer IS DISTINCT FROM votes
     OR (proposal->>'review_count')::integer IS DISTINCT FROM votes
     OR proposal->>'score_source' IS DISTINCT FROM 'steam' THEN
    RAISE EXCEPTION 'The prepared Steam observation is outside its scope' USING ERRCODE='VG002';
  END IF;

  UPDATE public.games AS g SET steam_positive_count=positive, steam_total_count=votes, review_count=votes,
    user_score=(proposal->>'user_score')::integer, score_source='steam',
    confidence=(proposal->>'confidence')::double precision, community_score=(proposal->>'community_score')::integer,
    critic_score=(proposal->>'critic_score')::integer, critic_source_count=(proposal->>'critic_source_count')::integer,
    score=(proposal->>'score')::integer, verdict_score=(proposal->>'verdict_score')::integer,
    verdict_label=proposal->>'verdict_label'
    WHERE (g.id,g.slug,g.steam_app_id,g.updated_at)=(p_game,p_slug,app,p_revision)
      AND g.manual_score IS NULL AND g.is_adult IS NOT TRUE AND g.is_provisional IS NOT TRUE
      AND g.release_date<=observed::date AND g.steam_total_count<>g.review_count
      AND NOT EXISTS(SELECT 1 FROM public.games o WHERE o.steam_app_id=app AND o.id<>p_game);
  IF NOT FOUND THEN RAISE EXCEPTION 'The exact score source changed before writeback' USING ERRCODE='VG002'; END IF;

  UPDATE catalogue_score_maintenance.queue SET status='applied'
  WHERE game_id=p_game AND status='prepared' AND lease_id IS NULL AND expires_at>pg_catalog.statement_timestamp()
    AND observation=p_evidence;
  IF NOT FOUND THEN RAISE EXCEPTION 'The prepared observation changed before writeback' USING ERRCODE='VG002'; END IF;
  RETURN true;
END;
$score$;

CREATE OR REPLACE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = 'pg_catalog' AS $guard$
BEGIN
  IF current_user = 'catalogue_discovery_materializer' AND TG_OP = 'INSERT' AND TG_LEVEL = 'STATEMENT'
     AND TG_RELID IN ('public.games'::regclass, 'public.game_sources'::regclass, 'catalogue_mutation.slug_owner'::regclass) THEN
    RETURN NULL;
  END IF;
  IF current_user = 'catalogue_withdrawal_executor' AND TG_OP = 'UPDATE' AND TG_LEVEL = 'ROW'
     AND TG_RELID = 'public.games'::regclass AND NEW.is_adult IS TRUE
     AND (to_jsonb(OLD) - ARRAY['is_adult','updated_at']) = (to_jsonb(NEW) - ARRAY['is_adult','updated_at']) THEN
    RETURN NULL;
  END IF;
  IF current_user = 'catalogue_steam_score_executor' AND TG_OP='UPDATE' AND TG_LEVEL='ROW'
     AND TG_RELID='public.games'::regclass THEN
    IF (to_jsonb(OLD) - ARRAY['steam_positive_count','steam_total_count','review_count','user_score','score_source',
        'confidence','community_score','critic_score','critic_source_count','score','verdict_score','verdict_label','updated_at'])
     = (to_jsonb(NEW) - ARRAY['steam_positive_count','steam_total_count','review_count','user_score','score_source',
        'confidence','community_score','critic_score','critic_source_count','score','verdict_score','verdict_label','updated_at']) THEN
      RETURN NULL;
    END IF;
  END IF;
  RAISE EXCEPTION 'Catalogue changes require a closed publication window' USING ERRCODE='55000';
END;
$guard$;

GRANT CREATE ON SCHEMA catalogue_mutation TO catalogue_steam_score_executor;
ALTER FUNCTION catalogue_mutation.apply_scoped_steam_score(uuid,uuid,text,timestamptz,jsonb)
  OWNER TO catalogue_steam_score_executor;
REVOKE CREATE ON SCHEMA catalogue_mutation FROM catalogue_steam_score_executor;
SET LOCAL ROLE catalogue_steam_score_executor;
REVOKE ALL ON FUNCTION catalogue_mutation.apply_scoped_steam_score(uuid,uuid,text,timestamptz,jsonb)
  FROM PUBLIC, anon, authenticated, service_role, catalogue_mutation_bridge, catalogue_mutation_worker;
GRANT EXECUTE ON FUNCTION catalogue_mutation.apply_scoped_steam_score(uuid,uuid,text,timestamptz,jsonb)
  TO catalogue_steam_score_operator;
RESET ROLE;
GRANT EXECUTE ON FUNCTION catalogue_mutation.claim_automation(uuid,uuid,text,jsonb,text),
  catalogue_mutation.record_result(uuid,jsonb) TO catalogue_steam_score_operator;
REVOKE SET OPTION FOR catalogue_steam_score_executor FROM postgres;
REVOKE SET OPTION FOR catalogue_steam_score_reader FROM postgres;
REVOKE SET OPTION FOR catalogue_steam_score_operator FROM postgres;
COMMIT;
