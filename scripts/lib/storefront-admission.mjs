import {saveRatingObservation} from './rating-observations.mjs';
import assert from 'node:assert/strict';
import {isHeld} from './steam-intake-policy.mjs';
import {matchesWriter} from '../../ops/maintenance-cron/vercel-rotation.mjs';
import {isFreshSlot} from '../../ops/maintenance-cron/slots.mjs';
import {observeVercel} from '../observe-vercel.mjs';
import {assertRotationGuards,readRotationGuards} from './vercel-rotation-source.mjs';
import {readDiscoveryReadiness} from './vercel-discovery-readiness.mjs';
import {confirmDiscovery,publishOneDiscovery,quarantineDiscovery,rehearseDiscovery} from './vercel-discovery-rehearsal.mjs';

import {storefrontOperator as operator,storefrontAdmissionConfig,storefrontDailyLimit,storefrontSlotLimit} from './storefront-admission-config.mjs';

// The scheduler has already verified the persisted feed and its own slot.
// No manual dispatch, backfill, failed feed or provider-only preview is eligible.
export function eligibleAdmission(env,slot,proof,attempt,now=Date.now()) {
  if(!env.VERDICT_STOREFRONT_ADMISSION || !slot || !proof ||
     !/^\d{4}-\d\d-\d\dT(02|08|14|20):53:00\.000Z$/.test(slot) ||
     !proof.record || isHeld(proof.record.igdb_id,proof.record.steam_app_id) || attempt?.lane!==(proof.record.console_store?'igdb-nintendo':'igdb-storefront') || attempt.providerId!==proof.record?.igdb_id ||
     attempt.slug!==proof.record.slug || (proof.record.release_status!=='released' &&
       !(proof.record.release_status==='upcoming' && Date.parse(proof.record.release_date)>now))) return false;
  const {GITHUB_SHA:sha,VERDICT_VERCEL_HOME_CHUNK:chunk}=env;
  const config=storefrontAdmissionConfig(env.VERDICT_STOREFRONT_ADMISSION);
  assert.ok(config && (attempt.queue===undefined || (config.expansion!==null && attempt.queue===config.expansion)) &&
    env.GITHUB_REPOSITORY==='Yogesh-VG0/VerdictGames' && env.GITHUB_REF==='refs/heads/main' &&
    env.CATALOGUE_ROTATION_CLAIMED==='true' && env.GITHUB_RUN_ATTEMPT==='1' && env.GITHUB_ACTIONS==='true' && env.AUTOMATIC_SLOT===slot &&
    env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true' && !env.CATALOGUE_PAIR_POLICY_ENABLED &&
    /^[a-f0-9]{40}$/.test(sha) && /^[a-zA-Z0-9_-]{8,80}\.js$/.test(chunk) &&
    (env.VERIFIED_STOREFRONT_CHECKOUT === undefined
      ? env.CATALOGUE_VERCEL_ROTATION===sha+':'+chunk
      : matchesWriter(env,env.VERIFIED_STOREFRONT_CHECKOUT)) &&
    isFreshSlot(slot,now) &&
    proof.state==='qualified-private-proposal' && proof.record.rawg_id===null &&
    Date.parse(proof.observedAt)>=Date.parse(slot) && Date.parse(proof.observedAt)<=now,
    'Storefront admission pins or evidence changed');
  return true;
}

export async function reserveAdmission(sql,run,source,proof,generation) {
  return sql.begin('isolation level serializable',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1400ms';SET LOCAL transaction_timeout='4500ms'").simple();
    const result=await tx`UPDATE public.scheduler_runs r SET metadata=jsonb_set(metadata,
      '{storefront_reservation}',to_jsonb(${generation}::text),true)
      WHERE r.id=${run} AND r.status='success' AND r.job_name='refresh-upcoming-snapshot'
        AND coalesce(r.metadata->>'nominal_slot',r.metadata->>'admission_slot')=${source.nominal_slot}
        AND r.metadata->>'github_run_id'=${source.github_run_id}
        AND r.metadata->'qualified_identity'=${tx.json(proof)}::jsonb
        AND NOT (r.metadata ? 'storefront_reservation')
        AND NOT EXISTS(SELECT FROM public.scheduler_runs s WHERE s.job_name=r.job_name
          AND s.metadata->>'nominal_slot'=${source.nominal_slot} AND s.id<>coalesce((r.metadata->>'admission_parent')::uuid,r.id))
        AND (SELECT count(*) FROM public.scheduler_runs d WHERE d.job_name=r.job_name
          AND d.metadata ? 'storefront_reservation'
          AND left(coalesce(d.metadata->>'nominal_slot',d.metadata->>'admission_slot'),10)=${source.nominal_slot.slice(0,10)})<${storefrontDailyLimit}
        AND NOT EXISTS(SELECT FROM public.scheduler_runs s WHERE s.job_name=r.job_name
          AND s.metadata ? 'storefront_reservation'
          AND s.metadata->>'storefront_confirmation' IS DISTINCT FROM s.metadata->>'storefront_reservation')
        AND NOT EXISTS(SELECT FROM public.scheduler_runs WHERE status='running' AND finished_at IS NULL
          AND started_at>now()-interval '3 hours')
        AND NOT EXISTS(SELECT FROM catalogue_mutation.discovery_release WHERE published_at IS NULL OR run_id=r.id)
        AND pg_try_advisory_xact_lock(1464297291,41603)
      RETURNING id`;
    return result.length===1;
  });
}

export async function acknowledgeAdmission(sql,saved) {
  const committed=await sql.begin('isolation level serializable',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1400ms';SET LOCAL transaction_timeout='4500ms'").simple();
    return tx`UPDATE public.scheduler_runs r SET metadata=jsonb_set(metadata,
      '{storefront_confirmation}',to_jsonb(${saved.generation}::text),true)
      WHERE r.id=${saved.run} AND r.status='success' AND r.job_name='refresh-upcoming-snapshot'
        AND r.metadata->>'storefront_reservation'=${saved.generation}
        AND NOT (r.metadata ? 'storefront_confirmation')
        AND EXISTS(SELECT FROM catalogue_mutation.discovery_release d
          WHERE d.run_id=r.id AND d.game_id=${saved.id} AND d.published_at IS NOT NULL
          AND d.generation=${saved.generation} AND d.proposal_digest=${saved.proposalDigest})
      RETURNING id`;
  });
  assert.equal(committed.length,1,'Discovery acknowledgement drift');
}

// Check for a prior interrupted publication before the rollback rehearsal.
// The serializable reservation repeats this check under the single-use lock.
export async function checkAdmissionPressure(sql) {
  const [pressure]=await sql.begin('read only',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1400ms';SET LOCAL transaction_timeout='4500ms'").simple();
    return tx`SELECT pg_database_size(current_database())<294000000 AND
      NOT EXISTS(SELECT FROM pg_locks WHERE relation IN ('public.games'::regclass,'public.game_sources'::regclass)
        AND mode<>'AccessShareLock') AND NOT EXISTS(SELECT FROM public.scheduler_runs
        WHERE status='running' AND finished_at IS NULL AND started_at>now()-interval '3 hours') AS safe,
      NOT EXISTS(SELECT FROM public.scheduler_runs WHERE job_name='refresh-upcoming-snapshot'
        AND metadata ? 'storefront_reservation'
        AND metadata->>'storefront_confirmation' IS DISTINCT FROM metadata->>'storefront_reservation')
        AS resolved`;
  });
  assert.ok(pressure.resolved===true,'Unresolved storefront reservation');
  assert.ok(pressure.safe===true,'Discovery write pressure');
}

// Admit one scheduled batch against one short-lived observation. The exact
// origin/asset, anonymous-denial and cache policy checks still run before the
// first write and again when the previous proof is no longer current.
export function createAdmissionOriginProbe(observe=observeVercel,clock=Date.now) {
  let proof;
  return async chunk=>{
    const now=clock();
    if(proof?.chunk===chunk && proof.at<=now && now-proof.at<30000) return proof;
    proof=undefined;
    const measured=await observe({chunk});
    if(measured?.chunk!==chunk || measured.denied!==true || measured.detail!==true ||
      !Number.isSafeInteger(measured.at) || measured.at>clock() || clock()-measured.at>=30000)
      throw Error('Invalid origin observation');
    proof=measured;
    return proof;
  };
}

export async function admitStorefront(sql,run,source,proof,attempt,env=process.env,ratings,
    verifyOrigin=chunk=>observeVercel({chunk})) {
  // A persisted feed can be followed by an admission failure. Only report the
  // bounded stage and known timeout category, never SQL or provider payloads.
  let stage='eligibility';
  try {
    const slot=source.nominal_slot;
    if(!eligibleAdmission(env,slot,proof,attempt)) return;
    assert.equal(source.github_run_id,env.GITHUB_RUN_ID);
    stage='identity';
    const expected=await readDiscoveryReadiness(sql,run);
    assert.equal(expected.operator,operator);
    assert.equal(expected.slug,proof.record.slug);
    stage='withdrawal-guards';
    assertRotationGuards(await readRotationGuards(sql));
    stage='pressure-and-reservations';
    await checkAdmissionPressure(sql);
    stage='origin';
    await verifyOrigin(env.VERDICT_VERCEL_HOME_CHUNK);
    stage='rehearsal';
    const trial=await rehearseDiscovery(sql,expected);
    const saved=await publishOneDiscovery(sql,expected,trial,async({generation})=>{
      stage='reservation';
      assert.ok(isFreshSlot(slot),'Discovery slot expired');
      const reserved=await reserveAdmission(sql,run,source,proof,generation);
      if(reserved) stage='publication';
      return reserved;
    });
    stage='readback';
    try {
      await confirmDiscovery(sql,saved);
    } catch(error) {
      stage='quarantine';
      await quarantineDiscovery(sql,saved);
      stage='readback-quarantined';
      throw error;
    }
    stage='acknowledgement';
    await acknowledgeAdmission(sql,saved);
    if (ratings?.source === proof.record.igdb_id) {
      // A committed admission must never be retried over supplementary counts.
      try { await saveRatingObservation(sql,saved.id,ratings); }
      catch { console.warn('Rating counts unavailable at intake. Retry during normal enrichment.'); }
    }
    console.log(JSON.stringify({outcome:'confirmed-storefront-admission',slot,run,game:saved.id,generation:saved.generation}));
    return true;
  } catch (error) {
    const code=['57014','25P04','55P03','40001'].includes(error?.code) ? error.code : undefined;
    console.error(JSON.stringify({outcome:'storefront-admission-stopped',stage,code}));
    throw error;
  }
}


// The materializer consumes one immutable proposal per run ID. Additional
// receipts attest individual completed qualifications, never a second feed.
// They have no nominal_slot or snapshot_receipt and report zero feed writes.
export async function admitBatch(sql,parent,source,qualified,expansion) {
  const slot=source.nominal_slot;
  const pin=storefrontAdmissionConfig(process.env.VERDICT_STOREFRONT_ADMISSION)?.expansion;
  assert.ok(!expansion || (pin && pin===expansion.generation),'Discovery queue changed');
  const limit=storefrontSlotLimit(slot,expansion?.generation);
  assert.ok(!expansion || (Number.isInteger(expansion.capacity)&&expansion.capacity>=0&&expansion.capacity<=limit),
    'Invalid discovery reservation capacity');
  assert.ok(qualified.length<=(expansion?.capacity??limit),'Discovery slot capacity exceeded');
  let prior=parent;
  const verifyOrigin=createAdmissionOriginProbe();
  for (const [ordinal,{proof,attempt,ratings}] of qualified.entries()) {
    if(!eligibleAdmission(process.env,slot,proof,attempt)) break;
    if(ordinal) {
      const rows=await sql.begin('isolation level serializable',async tx=>{
        await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1400ms';SET LOCAL transaction_timeout='4500ms'").simple();
        return tx`INSERT INTO public.scheduler_runs(job_name,status,started_at,finished_at,rows_updated,metadata)
          SELECT r.job_name,r.status,r.started_at,r.finished_at,0,
          jsonb_build_object('admission_parent',r.id,'admission_ordinal',${ordinal}::int,
          'admission_slot',r.metadata->>'nominal_slot','github_run_id',r.metadata->>'github_run_id',
          'expansion',r.metadata->'expansion',
          'identity_attempt',(SELECT a FROM jsonb_array_elements(r.metadata->'identity_attempts') a
            WHERE a->>'providerId'=${String(proof.record.igdb_id)} LIMIT 1),
          'qualified_identity',r.metadata->'admission_candidates'->${ordinal}::int)
          FROM public.scheduler_runs r JOIN public.scheduler_runs prev ON prev.id=${prior}
          WHERE r.id=${parent} AND r.status='success' AND r.job_name='refresh-upcoming-snapshot'
          AND r.metadata->>'nominal_slot'=${slot} AND r.metadata->>'github_run_id'=${source.github_run_id}
          AND r.metadata->'admission_candidates'->${ordinal}::int=${tx.json(proof)}::jsonb
          AND r.metadata#>>'{expansion,generation}' IS NOT DISTINCT FROM ${expansion?.generation??null}
          AND r.metadata#>>'{expansion,capacity}' IS NOT DISTINCT FROM ${expansion ? String(expansion.capacity) : null}
          AND prev.metadata->>'storefront_confirmation'=prev.metadata->>'storefront_reservation'
          AND (prev.id=r.id OR prev.metadata->>'admission_parent'=r.id::text)
          AND NOT EXISTS(SELECT FROM public.scheduler_runs s WHERE s.job_name=r.job_name
             AND s.metadata->>'admission_parent'=r.id::text AND s.metadata->>'admission_ordinal'=${String(ordinal)})
          AND pg_try_advisory_xact_lock(1464297291,41603) RETURNING id`;
      });
      assert.equal(rows.length,1,'Missing or duplicate qualification');
      prior=rows[0].id;
    }
    if(!await admitStorefront(sql,prior,source,proof,attempt,process.env,ratings,verifyOrigin)) break;
  }
}
