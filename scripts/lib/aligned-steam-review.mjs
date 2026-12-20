import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {migrationDigest} from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import {steamCorrectionEvidenceLifetime,verifyPreparedSteamCorrection} from './prepare-steam-score-corrections.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const installed = '18a854a4b447dacdf45cf7743d939bb7922961b20a495ae47f49d0933e8d56b1';
const guard = '13ad09a589ac4cd21cd459c7e7bb19a8df2a44c14f4d689fe7f72ec4cf97f5b4';
const fingerprint = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

// Offline only. Neither an audit nor this candidate constitutes a write permit.
// The reviewed plan must subsequently pass the normal source and package gates.
export function alignedCandidate(source, audit, now=Date.now()) {
  assert.ok(Number.isSafeInteger(now) && typeof source?.id==='string' && typeof source.slug==='string' &&
    typeof source.source_revision==='string' && Date.parse(source.source_revision)<=Date.parse(audit?.observation?.observedAt) &&
    audit?.status==='counts-stale' && uuid.test(source.id) &&
    /^[a-z0-9-]{1,100}$/.test(source.slug) && Number.isSafeInteger(source.steam_app_id) && source.steam_app_id>0 &&
    source.score_source==='steam' && source.is_provisional===false && source.steam_total_count===source.review_count &&
    Number.isSafeInteger(source.review_count) && source.review_count>0 &&
    Number.isSafeInteger(source.steam_positive_count) && source.steam_positive_count>=0 &&
    source.steam_positive_count<=source.review_count && audit.observation?.total>source.review_count &&
    audit.observation.positive>=source.steam_positive_count &&
    audit.observation.negative>=source.review_count-source.steam_positive_count &&
    Number.isFinite(Date.parse(source.source_revision)), 'Expected one exact, increasing Steam observation');
  const observation={...audit,status:'prepared',sourceRevision:source.source_revision,
    qualification:'reviewed-aligned-steam-v1'};
  verifyPreparedSteamCorrection(source,observation,now);
  const plan=[{game_id:source.id,observation,source}];
  return {plan,planSha256:migrationDigest(plan),auditSha256:migrationDigest(audit),
    expiresAt:new Date(Date.parse(observation.observation.observedAt)+steamCorrectionEvidenceLifetime).toISOString()};
}

// Generate a reviewable installation and reversal, never execute SQL or
// grant privileges. Refuse any different function, evidence or source row.
export function alignedReviewScripts(source,audit,reviewed,now=Date.now()) {
  const c=alignedCandidate(source,audit,now);
  assert.ok(fingerprint.test(reviewed?.planSha256) && reviewed.planSha256===c.planSha256 &&
    reviewed.auditSha256===c.auditSha256 &&
    typeof reviewed.until==='string' && Date.parse(reviewed.until)>now && Date.parse(reviewed.until)<=Date.parse(c.expiresAt) &&
    Date.parse(reviewed.until)-now<=86400000,'Review must bind the plan, observation and deadline');
  const sql=readFileSync(new URL('../../ops/catalogue/publication/install-scoped-steam-score-correction.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
  const body=sql.split('$score$')[1];
  assert.equal(sha(body),installed);
  const literal=value=>"pg_catalog.convert_from(pg_catalog.decode('"+Buffer.from(value).toString('hex')+"','hex'),'UTF8')";
  const evidence=literal(JSON.stringify(c.plan[0].observation))+'::jsonb';
  const revision=literal(source.source_revision)+'::timestamptz';
  const until=literal(new Date(reviewed.until).toISOString())+'::timestamptz';
  const predicate='g.steam_total_count<>g.review_count';
  const replacement=`(${predicate} OR (
        p_game='${source.id}'::uuid AND p_slug='${source.slug}' AND app=${source.steam_app_id}
        AND p_revision=${revision} AND p_evidence=${evidence}
        AND g.steam_total_count=${source.review_count} AND g.review_count=${source.review_count}
        AND g.steam_positive_count=${source.steam_positive_count}
        AND pg_catalog.statement_timestamp()<${until}
        AND EXISTS (SELECT 1 FROM catalogue_mutation.receipts r WHERE r.command_id=p_command
          AND r.targets=pg_catalog.jsonb_build_object('games',pg_catalog.jsonb_build_array(p_game)))
      ))`;
  const next=body.replace(predicate,replacement);
  assert.notEqual(next,body);
  const queue=`DO $queue$
BEGIN
  IF statement_timestamp()>=${until} OR NOT EXISTS (
    SELECT 1 FROM public.games WHERE id='${source.id}'::uuid AND slug='${source.slug}'
      AND steam_app_id=${source.steam_app_id} AND updated_at=${revision}
      AND review_count=${source.review_count} AND steam_total_count=review_count
      AND steam_positive_count=${source.steam_positive_count} AND score_source='steam'
      AND manual_score IS NULL AND is_provisional IS NOT TRUE AND is_adult IS NOT TRUE FOR UPDATE
  ) OR EXISTS(SELECT FROM public.games WHERE steam_app_id=${source.steam_app_id} AND id<>'${source.id}'::uuid)
  THEN RAISE EXCEPTION 'Approved Steam source changed or expired'; END IF;
  INSERT INTO catalogue_score_maintenance.queue(game_id,status,observation,expires_at)
    VALUES ('${source.id}'::uuid,'prepared',${evidence},${until});
END;
$queue$;`;
  const unqueue=`DELETE FROM catalogue_score_maintenance.queue WHERE game_id='${source.id}'::uuid AND
    status='prepared' AND lease_id IS NULL AND observation=${evidence} AND expires_at=${until};`;
  const statement=(from,to,queueStep)=>`BEGIN;
SET LOCAL lock_timeout='250ms';
SET LOCAL statement_timeout='1500ms';
SET LOCAL transaction_timeout='4500ms';
SET LOCAL search_path=pg_catalog;
DO $pre$
BEGIN
  IF NOT EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('catalogue_mutation.apply_scoped_steam_score(uuid,uuid,text,timestamptz,jsonb)')
    AND prosecdef AND proowner='catalogue_steam_score_executor'::regrole
    AND encode(sha256(convert_to(replace(prosrc,E'\\r\\n',E'\\n'),'UTF8')),'hex')='${sha(from)}')
    OR NOT EXISTS(SELECT FROM pg_proc WHERE oid=to_regprocedure('catalogue_mutation.reject_scoped_publication_mutation()')
    AND encode(sha256(convert_to(replace(prosrc,E'\\r\\n',E'\\n'),'UTF8')),'hex')='${guard}')
    OR (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'scoped_publication_%' AND tgenabled='A'
      AND tgfoid=to_regprocedure('catalogue_mutation.reject_scoped_publication_mutation()'))<>5 THEN
    RAISE EXCEPTION 'Steam controls changed';
  END IF;
END;
$pre$;
${queueStep}
CREATE OR REPLACE FUNCTION catalogue_mutation.apply_scoped_steam_score(p_command uuid,p_game uuid,p_slug text,p_revision timestamptz,p_evidence jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $score$${to}$score$;
COMMIT;`;
  return {install:statement(body,next,queue),restore:statement(next,body,unqueue),evidence:c.plan[0].observation,expiresAt:c.expiresAt};
}
