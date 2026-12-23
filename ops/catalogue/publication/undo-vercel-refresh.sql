-- Owner only, inside an explicit transaction. Bind verdict.undo_game and
-- verdict.undo_lease locally after checking the approved game and receipt.
-- No permanent exception to the publication guard. Only this transaction can
-- see the exact-postimage exception, and the original function is restored.
DO $undo$
DECLARE
  j catalogue_mutation.rotation_undo%ROWTYPE;
  g public.games%ROWTYPE;
  checkpoint jsonb;
  original text;
  fields text;
  expected jsonb;
BEGIN
  IF current_user<>'postgres' OR session_user<>'postgres' OR
     catalogue_mutation.software_freeze_valid() IS NOT TRUE THEN
    RAISE EXCEPTION 'Unexpected operator or publication guard';
  END IF;
  SELECT * INTO STRICT j FROM catalogue_mutation.rotation_undo
    WHERE game_id=current_setting('verdict.undo_game')::uuid
      AND lease=current_setting('verdict.undo_lease')::timestamptz AND reverted_at IS NULL FOR UPDATE;
  SELECT * INTO STRICT g FROM public.games WHERE id=j.game_id FOR UPDATE;
  SELECT to_jsonb(d) INTO checkpoint FROM public.maintenance_item_due_state d
    WHERE d.game_id=g.id AND job='re-enrich' FOR UPDATE;
  IF g.is_adult IS NOT FALSE OR g.is_refreshing::boolean IS TRUE OR
     EXISTS(SELECT FROM catalogue_mutation.scoped_withdrawal WHERE game_id=g.id) OR
     j.identity_keys<>jsonb_build_array(g.slug,g.rawg_id,g.igdb_id,g.steam_app_id) OR
     NOT (j.applied ? 'last_enriched_at') OR
     EXISTS(SELECT FROM jsonb_each(j.applied) x WHERE to_jsonb(g)->x.key IS DISTINCT FROM x.value) OR
     checkpoint IS DISTINCT FROM coalesce(j.due_after,j.due_before) THEN
    RAISE EXCEPTION 'Recovery state changed';
  END IF;
  SELECT string_agg(format('%I',key),',' ORDER BY key) INTO fields FROM jsonb_object_keys(j.prior) key;
  expected:=(to_jsonb(g)||j.prior)-'updated_at';
  original:=pg_get_functiondef('catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure);
  PERFORM set_config('verdict.undo_expected',expected::text,true);
  EXECUTE replace(original,'BEGIN',format($body$
BEGIN
  IF TG_RELID='public.games'::regclass AND TG_LEVEL='ROW' AND TG_OP='UPDATE' AND
     current_user='postgres' AND session_user='postgres' AND
     OLD.id=%L::uuid AND (to_jsonb(NEW)-'updated_at')=current_setting('verdict.undo_expected')::jsonb THEN RETURN NULL; END IF;
$body$,g.id));
  EXECUTE format('UPDATE public.games SET (%s)=(SELECT %s FROM jsonb_populate_record(NULL::public.games,$1)) WHERE id=$2',fields,fields)
    USING j.prior,g.id;
  EXECUTE original;
  IF catalogue_mutation.software_freeze_valid() IS NOT TRUE OR
    (SELECT to_jsonb(x)-'updated_at' FROM public.games x WHERE id=j.game_id) IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Recovery readback failed';
  END IF;
  IF j.due_before IS NULL THEN
    DELETE FROM public.maintenance_item_due_state WHERE game_id=j.game_id AND job='re-enrich';
  ELSIF j.due_after IS NOT NULL THEN
    UPDATE public.maintenance_item_due_state d SET
      (next_attempt_at,failures,compact_at,gallery_at,gallery_igdb_id,listing_at,listing_app_id)=
      (SELECT next_attempt_at,failures,compact_at,gallery_at,gallery_igdb_id,listing_at,listing_app_id
       FROM jsonb_populate_record(NULL::public.maintenance_item_due_state,j.due_before))
      WHERE d.game_id=j.game_id AND d.job='re-enrich';
  END IF;
  IF (SELECT to_jsonb(d) FROM public.maintenance_item_due_state d
      WHERE d.game_id=j.game_id AND d.job='re-enrich') IS DISTINCT FROM j.due_before THEN
    RAISE EXCEPTION 'Checkpoint readback failed';
  END IF;
  UPDATE catalogue_mutation.rotation_undo SET reverted_at=now() WHERE game_id=j.game_id AND lease=j.lease;
END $undo$;
