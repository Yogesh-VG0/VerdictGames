-- Source-side candidate. Install only with a protected successor that seals the
-- resulting source-control digest and excludes the committed D1 deny set.
BEGIN;
SET LOCAL lock_timeout = '250ms';
SET LOCAL statement_timeout = '1500ms';
SET LOCAL transaction_timeout = '4500ms';
SET LOCAL search_path = pg_catalog;
SET LOCAL createrole_self_grant = 'set';

CREATE ROLE catalogue_withdrawal_executor NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA public, catalogue_mutation TO catalogue_withdrawal_executor;
GRANT SELECT (id, slug, title, is_adult), UPDATE (is_adult)
  ON public.games TO catalogue_withdrawal_executor;
GRANT SELECT (command_id, actor_id, source_xid, targets, outcome, automated, result)
  ON catalogue_mutation.receipts TO catalogue_withdrawal_executor;
GRANT EXECUTE ON FUNCTION catalogue_mutation.verify_admin(uuid) TO catalogue_withdrawal_executor;
CREATE TABLE catalogue_mutation.scoped_withdrawal (
  game_id uuid PRIMARY KEY,
  command_id uuid NOT NULL REFERENCES catalogue_mutation.receipts(command_id)
);
REVOKE ALL ON catalogue_mutation.scoped_withdrawal FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT ON catalogue_mutation.scoped_withdrawal TO catalogue_withdrawal_executor;

CREATE FUNCTION catalogue_mutation.scoped_withdrawn_ids() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $ids$
  SELECT ARRAY(SELECT game_id FROM catalogue_mutation.scoped_withdrawal)
$ids$;
REVOKE ALL ON FUNCTION catalogue_mutation.scoped_withdrawn_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalogue_mutation.scoped_withdrawn_ids() TO anon, authenticated;

DO $policies$
DECLARE rule record;
DECLARE changed integer := 0;
BEGIN
  FOR rule IN
    SELECT c.relname, pg_get_expr(p.polqual,p.polrelid) AS original,
      CASE WHEN c.relname IN ('games','explore_inputs') THEN 'id' ELSE 'game_id' END AS identity
    FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT p.polpermissive AND p.polcmd='r'
      AND p.polname='scoped_public_catalogue_read' AND c.relname IN
        ('games','game_sources','explore_inputs','player_snapshots','mobile_store_listings')
  LOOP
    EXECUTE format('ALTER POLICY scoped_public_catalogue_read ON public.%I USING ((%s) AND %I <> ALL ((SELECT catalogue_mutation.scoped_withdrawn_ids())::uuid[]))',
      rule.relname, rule.original, rule.identity);
    changed := changed + 1;
  END LOOP;
  IF changed <> 5 THEN RAISE EXCEPTION 'The exact scoped read policies are required'; END IF;
END;
$policies$;

CREATE POLICY scoped_withdrawal_executor_read ON public.games FOR SELECT TO catalogue_withdrawal_executor USING (true);
CREATE POLICY scoped_withdrawal_executor_update ON public.games FOR UPDATE TO catalogue_withdrawal_executor
  USING (true) WITH CHECK (is_adult IS TRUE);

CREATE FUNCTION catalogue_mutation.verify_scoped_withdrawal_targets(p_targets jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $targets$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_targets) IS DISTINCT FROM 'array' THEN false
    WHEN pg_catalog.jsonb_array_length(p_targets) NOT BETWEEN 1 AND 100 THEN false
    ELSE (SELECT count(*) = pg_catalog.jsonb_array_length(p_targets)
          AND count(DISTINCT g.id) = pg_catalog.jsonb_array_length(p_targets)
          FROM pg_catalog.jsonb_to_recordset(p_targets) t(id uuid, slug text)
          JOIN public.games g ON (g.id,g.slug)=(t.id,t.slug)
          WHERE t.slug ~ '^[a-z0-9-]{1,100}$') END
$targets$;

CREATE FUNCTION catalogue_mutation.apply_scoped_withdrawal(p_command uuid, p_game uuid, p_expected_slug text)
RETURNS TABLE(id uuid, slug text, title text, is_adult boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $withdraw$
BEGIN
  IF p_command IS NULL OR p_game IS NULL OR p_expected_slug IS NULL
    OR p_expected_slug !~ '^[a-z0-9-]{1,100}$' OR NOT EXISTS (
      SELECT FROM catalogue_mutation.receipts r
      WHERE r.command_id = p_command AND r.source_xid = pg_catalog.pg_current_xact_id_if_assigned()
        AND r.outcome = 'committed' AND NOT r.automated AND r.result IS NULL
        AND (r.targets -> 'games') @> pg_catalog.jsonb_build_array(p_game)
        AND catalogue_mutation.verify_admin(r.actor_id) = r.actor_id
    ) THEN
    RAISE EXCEPTION 'Withdrawal requires the current administrator source claim' USING ERRCODE = '55000';
  END IF;

  RETURN QUERY UPDATE public.games AS g SET is_adult = true
    WHERE g.id = p_game AND g.slug = p_expected_slug
    RETURNING g.id, g.slug, g.title, g.is_adult;
  IF NOT FOUND THEN RAISE EXCEPTION 'Withdrawal identity changed' USING ERRCODE = 'VG002'; END IF;
  INSERT INTO catalogue_mutation.scoped_withdrawal (game_id,command_id) VALUES (p_game,p_command)
    ON CONFLICT DO NOTHING;
END;
$withdraw$;

CREATE OR REPLACE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = 'pg_catalog' AS $guard$
BEGIN
  IF current_user = 'catalogue_discovery_materializer' AND TG_OP = 'INSERT' AND TG_LEVEL = 'STATEMENT'
     AND TG_RELID IN ('public.games'::regclass, 'public.game_sources'::regclass, 'catalogue_mutation.slug_owner'::regclass) THEN
    RETURN NULL;
  END IF;
  IF current_user = 'catalogue_withdrawal_executor' AND TG_OP = 'UPDATE' AND TG_LEVEL = 'ROW'
     AND TG_RELID = 'public.games'::regclass THEN
    -- The production timestamp trigger may update updated_at.
    IF NEW.is_adult IS TRUE
       AND (to_jsonb(OLD) - ARRAY['is_adult','updated_at']) = (to_jsonb(NEW) - ARRAY['is_adult','updated_at']) THEN
      RETURN NULL;
    END IF;
  END IF;
  RAISE EXCEPTION 'Catalogue changes require a closed publication window' USING ERRCODE = '55000';
END;
$guard$;

GRANT CREATE ON SCHEMA catalogue_mutation TO catalogue_withdrawal_executor;
ALTER FUNCTION catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text) OWNER TO catalogue_withdrawal_executor;
ALTER FUNCTION catalogue_mutation.verify_scoped_withdrawal_targets(jsonb) OWNER TO catalogue_withdrawal_executor;
REVOKE CREATE ON SCHEMA catalogue_mutation FROM catalogue_withdrawal_executor;
SET LOCAL ROLE catalogue_withdrawal_executor;
REVOKE ALL ON FUNCTION catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text),
  catalogue_mutation.verify_scoped_withdrawal_targets(jsonb)
  FROM PUBLIC, anon, authenticated, service_role, catalogue_mutation_bridge, catalogue_mutation_automation;
GRANT EXECUTE ON FUNCTION catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text),
  catalogue_mutation.verify_scoped_withdrawal_targets(jsonb) TO catalogue_mutation_worker;
RESET ROLE;
REVOKE SET OPTION FOR catalogue_withdrawal_executor FROM postgres;
COMMIT;
