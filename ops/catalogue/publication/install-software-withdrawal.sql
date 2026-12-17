-- Additive only. An independently reviewed owner transaction must populate
-- the exact allowlist. Installation alone cannot withdraw any game.
BEGIN;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='1500ms';
SET LOCAL transaction_timeout='4500ms';
SET LOCAL search_path=pg_catalog;
SET LOCAL createrole_self_grant='set';

CREATE ROLE catalogue_software_executor NOLOGIN NOINHERIT;
CREATE TABLE catalogue_mutation.reviewed_software (
  command_id uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  CHECK (valid_until>valid_from AND valid_until<=valid_from+interval '60 minutes'),
  game_id uuid PRIMARY KEY,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{1,100}$'),
  steam_app_id bigint NOT NULL UNIQUE CHECK (steam_app_id BETWEEN 1 AND 4294967295)
);
ALTER TABLE catalogue_mutation.reviewed_software ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON catalogue_mutation.reviewed_software FROM PUBLIC, anon, authenticated, service_role,
  catalogue_mutation_worker, catalogue_mutation_bridge, catalogue_mutation_automation;
GRANT USAGE ON SCHEMA public,catalogue_mutation TO catalogue_software_executor;
GRANT SELECT ON catalogue_mutation.reviewed_software TO catalogue_software_executor;
CREATE POLICY software_scope_read ON catalogue_mutation.reviewed_software
  FOR SELECT TO catalogue_software_executor USING (true);
GRANT SELECT (id,slug,title,steam_app_id,is_adult) ON public.games TO catalogue_software_executor;
GRANT SELECT (game_id,source_name,source_game_id) ON public.game_sources TO catalogue_software_executor;
CREATE POLICY software_identity_read ON public.games FOR SELECT TO catalogue_software_executor USING (true);
CREATE POLICY software_provider_read ON public.game_sources FOR SELECT TO catalogue_software_executor USING (true);
GRANT SELECT (command_id,actor_id,source_xid,targets,outcome,automated,result)
  ON catalogue_mutation.receipts TO catalogue_software_executor;
GRANT EXECUTE ON FUNCTION catalogue_mutation.verify_admin(uuid) TO catalogue_software_executor;
GRANT SELECT (game_id) ON catalogue_mutation.scoped_withdrawal TO catalogue_software_executor;
GRANT INSERT (game_id,command_id) ON catalogue_mutation.scoped_withdrawal TO catalogue_software_executor;

CREATE FUNCTION catalogue_mutation.software_freeze_valid() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $check$
  SELECT EXISTS (
    SELECT FROM pg_catalog.pg_proc WHERE oid='catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure
    AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.replace(prosrc,E'\r\n',E'\n'),'UTF8')),'hex')
      ='13ad09a589ac4cd21cd459c7e7bb19a8df2a44c14f4d689fe7f72ec4cf97f5b4'
  ) AND (SELECT count(*)=5 FROM pg_catalog.pg_trigger t
    JOIN (VALUES
      ('public.games'::regclass,'scoped_publication_games_membership',46),
      ('public.games'::regclass,'scoped_publication_games_update',17),
      ('public.game_sources'::regclass,'scoped_publication_provider',62),
      ('public.mobile_store_listings'::regclass,'scoped_publication_store',62),
      ('catalogue_mutation.slug_owner'::regclass,'scoped_publication_alias',62)
    ) expected(rel,name,kind) ON (t.tgrelid,t.tgname,t.tgtype)=(expected.rel,expected.name,expected.kind)
    WHERE t.tgfoid='catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure
      AND NOT t.tgisinternal AND t.tgenabled='A' AND t.tgattr=''::int2vector
      AND CASE WHEN t.tgname='scoped_publication_games_update' THEN
        -- The frozen production trigger compares 83 signed fields. Pin the
        -- complete definition, including the predicate and its ordering.
        t.tgqual IS NOT NULL AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
          pg_catalog.pg_get_triggerdef(t.oid,false),'UTF8')),'hex')
          ='7ae6f7d670af16d39fb7b35d9b16421cfb0eae09298396bd638f2e9ab372c31f'
      ELSE t.tgqual IS NULL END)
$check$;
REVOKE ALL ON FUNCTION catalogue_mutation.software_freeze_valid() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION catalogue_mutation.software_freeze_valid() TO catalogue_software_executor;
DO $required$
BEGIN
  IF catalogue_mutation.software_freeze_valid() IS NOT TRUE THEN
    RAISE EXCEPTION 'Required catalogue freeze is absent' USING ERRCODE='55000';
  END IF;
END;
$required$;

CREATE FUNCTION catalogue_mutation.reviewed_software_ready(p_command uuid,p_actor uuid,p_game uuid,p_slug text,p_app bigint)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path='' AS $ready$
  SELECT catalogue_mutation.software_freeze_valid() IS TRUE AND EXISTS (
    SELECT TRUE FROM public.games g
    JOIN catalogue_mutation.reviewed_software s ON (s.game_id,s.slug,s.steam_app_id)=(g.id,g.slug,g.steam_app_id)
    WHERE (g.id,g.slug,g.steam_app_id)=(p_game,p_slug,p_app) AND g.is_adult IS FALSE
      AND NOT EXISTS (SELECT FROM public.games x WHERE x.steam_app_id=p_app AND x.id<>p_game)
      AND EXISTS (SELECT FROM public.game_sources m WHERE m.game_id=p_game AND m.source_name='steam'
        AND m.source_game_id=p_app::text)
      AND NOT EXISTS (SELECT FROM public.game_sources m WHERE m.source_name='steam' AND
        ((m.source_game_id=p_app::text AND m.game_id IS DISTINCT FROM p_game)
          OR (m.game_id=p_game AND m.source_game_id IS DISTINCT FROM p_app::text)))
      AND s.command_id=p_command AND s.actor_id=p_actor
      AND s.valid_from<=pg_catalog.clock_timestamp() AND s.valid_until>pg_catalog.clock_timestamp()
      AND catalogue_mutation.verify_admin(p_actor)=p_actor
      AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=p_game)
  )
$ready$;
CREATE FUNCTION catalogue_mutation.withdraw_reviewed_software(p_command uuid,p_game uuid,p_slug text,p_app bigint)
RETURNS TABLE(id uuid,slug text,title text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $software$
BEGIN
  IF p_game IS NULL OR catalogue_mutation.software_freeze_valid() IS NOT TRUE OR NOT EXISTS (
    SELECT FROM catalogue_mutation.receipts r
    WHERE r.command_id=p_command AND r.source_xid=pg_catalog.pg_current_xact_id_if_assigned()
      AND r.outcome='committed' AND NOT r.automated AND r.result IS NULL
      AND r.targets=pg_catalog.jsonb_build_object('games',pg_catalog.jsonb_build_array(p_game))
      AND catalogue_mutation.verify_admin(r.actor_id)=r.actor_id
  ) THEN
    RAISE EXCEPTION 'Software denial requires a frozen, single-game current admin claim' USING ERRCODE='55000';
  END IF;

  IF NOT EXISTS (SELECT FROM catalogue_mutation.reviewed_software s
    JOIN catalogue_mutation.receipts r USING (command_id,actor_id)
    WHERE s.command_id=p_command AND s.game_id=p_game
      AND s.valid_from<=pg_catalog.clock_timestamp() AND s.valid_until>pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'No current owner authorization' USING ERRCODE='55000';
  END IF;

  IF NOT EXISTS (SELECT FROM catalogue_mutation.receipts r WHERE r.command_id=p_command
     AND catalogue_mutation.reviewed_software_ready(p_command,r.actor_id,p_game,p_slug,p_app)) THEN
    RAISE EXCEPTION 'Unreviewed or conflicting software identity' USING ERRCODE='VG002';
  END IF;
  RETURN QUERY SELECT g.id,g.slug::text,g.title::text FROM public.games g
    WHERE (g.id,g.slug,g.steam_app_id)=(p_game,p_slug,p_app) AND g.is_adult IS FALSE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unreviewed or conflicting software identity' USING ERRCODE='VG002'; END IF;
  INSERT INTO catalogue_mutation.scoped_withdrawal(game_id,command_id)
    SELECT p_game,p_command FROM catalogue_mutation.reviewed_software s
    WHERE (s.command_id,s.game_id,s.slug,s.steam_app_id)=(p_command,p_game,p_slug,p_app)
      AND s.valid_from<=pg_catalog.clock_timestamp() AND s.valid_until>pg_catalog.clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'Software authorization expired' USING ERRCODE='55000'; END IF;
END;
$software$;
GRANT CREATE ON SCHEMA catalogue_mutation TO catalogue_software_executor;
ALTER FUNCTION catalogue_mutation.withdraw_reviewed_software(uuid,uuid,text,bigint) OWNER TO catalogue_software_executor;
ALTER FUNCTION catalogue_mutation.reviewed_software_ready(uuid,uuid,uuid,text,bigint) OWNER TO catalogue_software_executor;
REVOKE CREATE ON SCHEMA catalogue_mutation FROM catalogue_software_executor;
SET LOCAL ROLE catalogue_software_executor;
REVOKE ALL ON FUNCTION catalogue_mutation.reviewed_software_ready(uuid,uuid,uuid,text,bigint),
  catalogue_mutation.withdraw_reviewed_software(uuid,uuid,text,bigint)
  FROM PUBLIC,anon,authenticated,service_role,catalogue_mutation_automation,catalogue_mutation_bridge;
GRANT EXECUTE ON FUNCTION catalogue_mutation.reviewed_software_ready(uuid,uuid,uuid,text,bigint),
  catalogue_mutation.withdraw_reviewed_software(uuid,uuid,text,bigint) TO catalogue_mutation_worker;
RESET ROLE;
REVOKE SET OPTION FOR catalogue_software_executor FROM postgres;
COMMIT;
