\set ON_ERROR_STOP on
\ir check-discovery-materializer.sql

CREATE ROLE catalogue_mutation_bridge NOLOGIN;
CREATE ROLE catalogue_mutation_automation NOLOGIN;
CREATE ROLE catalogue_mutation_worker NOLOGIN IN ROLE catalogue_mutation_bridge;
GRANT USAGE ON SCHEMA catalogue_mutation TO catalogue_mutation_bridge;
ALTER TABLE public.games ADD COLUMN is_adult boolean NOT NULL DEFAULT false;
ALTER TABLE public.games ADD COLUMN updated_at timestamptz;
ALTER TABLE public.games ENABLE ALWAYS TRIGGER scoped_publication_games_update;
CREATE TABLE catalogue_mutation.receipts (
  command_id uuid PRIMARY KEY, actor_id uuid NOT NULL, source_xid xid8 NOT NULL,
  targets jsonb NOT NULL, outcome text NOT NULL, automated boolean NOT NULL DEFAULT false, result jsonb
);
CREATE FUNCTION catalogue_mutation.verify_admin(uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT $1 WHERE $1='00000000-0000-4000-8000-000000000001'::uuid $$;
REVOKE ALL ON FUNCTION catalogue_mutation.verify_admin(uuid) FROM PUBLIC;

\ir install-scoped-withdrawal.sql

DO $test$
BEGIN
  IF has_function_privilege('anon','catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text)','EXECUTE')
    OR has_function_privilege('authenticated','catalogue_mutation.apply_scoped_withdrawal(uuid,uuid,text)','EXECUTE')
    OR pg_has_role('catalogue_mutation_worker','catalogue_withdrawal_executor','MEMBER')
    OR has_column_privilege('catalogue_withdrawal_executor','public.games','slug','UPDATE') THEN
    RAISE EXCEPTION 'The scoped executor was granted broader access';
  END IF;
  BEGIN
    UPDATE public.games SET is_adult=true WHERE slug='incumbent';
    RAISE EXCEPTION 'The ordinary freeze did not block a direct write';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
END;
$test$;

BEGIN;
INSERT INTO catalogue_mutation.receipts VALUES (
  '00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',pg_current_xact_id(),
  '{"games":["00000000-0000-4000-8000-000000000040"]}', 'committed', false, NULL
);
SET LOCAL ROLE catalogue_mutation_worker;
DO $test$
DECLARE game constant uuid := '00000000-0000-4000-8000-000000000040';
DECLARE command constant uuid := '00000000-0000-4000-8000-000000000002';
BEGIN
  BEGIN
    PERFORM catalogue_mutation.apply_scoped_withdrawal(command, game, 'wrong-slug');
    RAISE EXCEPTION 'A mismatched canonical slug was accepted';
  EXCEPTION WHEN SQLSTATE 'VG002' THEN NULL;
  END;
  IF NOT catalogue_mutation.verify_scoped_withdrawal_targets(
      jsonb_build_array(jsonb_build_object('id',game,'slug','incumbent')))
    OR catalogue_mutation.verify_scoped_withdrawal_targets(
      jsonb_build_array(jsonb_build_object('id',game,'slug','wrong-slug'))) THEN
    RAISE EXCEPTION 'Preflight accepted a mismatched exact target';
  END IF;
  BEGIN
    PERFORM catalogue_mutation.apply_scoped_withdrawal(command, '00000000-0000-4000-8000-000000000050', 'withdrawn');
    RAISE EXCEPTION 'A missing target claim was accepted';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  IF (SELECT w.is_adult FROM catalogue_mutation.apply_scoped_withdrawal(command, game, 'incumbent') w) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'The exact reserved withdrawal did not set the source bit';
  END IF;
END;
$test$;
RESET ROLE;
SET LOCAL ROLE anon;
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.games WHERE slug='incumbent') THEN RAISE EXCEPTION 'The source row remained publicly visible'; END IF;
END $$;
RESET ROLE;
ROLLBACK;

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM public.games WHERE slug='incumbent' AND NOT is_adult)
    OR EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal) THEN
    RAISE EXCEPTION 'A rolled-back source write left a durable denial or lost the record';
  END IF;
END $$;

INSERT INTO public.player_snapshots VALUES ('00000000-0000-4000-8000-000000000020');
BEGIN;
INSERT INTO catalogue_mutation.receipts VALUES
  ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001',pg_current_xact_id(),
    '{"games":["00000000-0000-4000-8000-000000000020"]}', 'committed', true, NULL),
  ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005',pg_current_xact_id(),
    '{"games":["00000000-0000-4000-8000-000000000020"]}', 'committed', false, NULL),
  ('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000001',pg_current_xact_id(),
    '{"games":["00000000-0000-4000-8000-000000000020"]}', 'committed', false, NULL);
SET LOCAL ROLE catalogue_mutation_worker;
DO $test$
DECLARE game constant uuid := '00000000-0000-4000-8000-000000000020';
DECLARE refused uuid;
BEGIN
  FOREACH refused IN ARRAY ARRAY[
    '00000000-0000-4000-8000-000000000003'::uuid, '00000000-0000-4000-8000-000000000004'::uuid] LOOP
    BEGIN
      PERFORM catalogue_mutation.apply_scoped_withdrawal(refused, game, 'test-game');
      RAISE EXCEPTION 'An automated or unauthorized claim was accepted';
    EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
    END;
  END LOOP;
  PERFORM catalogue_mutation.apply_scoped_withdrawal('00000000-0000-4000-8000-000000000006', game, 'test-game');
END;
$test$;
COMMIT;

SET ROLE authenticated;
DO $test$
DECLARE game constant uuid := '00000000-0000-4000-8000-000000000020';
BEGIN
  IF EXISTS (SELECT FROM public.games WHERE id=game)
    OR EXISTS (SELECT FROM public.game_sources WHERE game_id=game)
    OR EXISTS (SELECT FROM public.player_snapshots WHERE game_id=game)
    OR EXISTS (SELECT FROM public.explore_inputs WHERE id=game) THEN
    RAISE EXCEPTION 'A committed withdrawal remained visible on a dependent source surface';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE game constant uuid := '00000000-0000-4000-8000-000000000020';
BEGIN
  IF NOT EXISTS (SELECT FROM public.games WHERE id=game AND is_adult)
    OR (SELECT count(*) FROM public.game_sources WHERE game_id=game) <> 2
    OR NOT EXISTS (SELECT FROM public.player_snapshots WHERE game_id=game) THEN
    RAISE EXCEPTION 'The committed withdrawal removed source history';
  END IF;
END;
$test$;

SET ROLE catalogue_mutation_worker;
DO $$ BEGIN
  BEGIN
    PERFORM catalogue_mutation.apply_scoped_withdrawal(
      '00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000020','test-game');
    RAISE EXCEPTION 'A prior transaction claim was accepted for a new source write';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
END $$;
RESET ROLE;
