import {catalogueIssues} from './catalogue-integrity.mjs';
import {createHash} from 'node:crypto';
import {matchesSlot, parseUtcMinute, slots, maxSlotAgeMs} from '../../ops/maintenance-cron/slots.mjs';

export function maintenanceSource(env, job) {
  const {AUTOMATIC_SLOT:slot,GITHUB_RUN_ID:run}=env;
  if (!slot) return {github_run_id:run||null};
  const at=parseUtcMinute(slot);
  if (!Number.isSafeInteger(at) || !/^[1-9]\d{0,19}$/.test(run??'') || env.CATALOGUE_BUDGET_JOB!==job ||
      env.CATALOGUE_ROTATION_CLAIMED!=='true' ||
      !Object.entries(slots).some(([cron,[name]])=>name===job && matchesSlot(cron,at)))
    throw Error('Invalid maintenance receipt slot');
  return {github_run_id:run,nominal_slot:slot};
}

// One bounded primary-key read AFTER the individual guarded commits. A count
// alone cannot distinguish an old observation from this run's full writes.
export async function verifyFullWrites(sql, rows, coverage, env=process.env) {
  const journal=Boolean(env.VERDICT_VERCEL_HOME_CHUNK || env.CATALOGUE_VERCEL_ROTATION);
  if (journal && rows.some(r=>!Number.isFinite(Date.parse(r.lease)) || Date.parse(r.lease)>Date.parse(r.at) ||
      (r.prior!==null && !Number.isFinite(Date.parse(r.prior)))))
    throw Error('Missing Vercel lease or prior observation');
  const ids=new Set(rows.map(r=>r.id));
  if (rows.length>124 || ids.size!==rows.length || rows.length!==coverage.fullSuccess ||
      rows.filter(r=>r.rotation).length!==coverage.fullRotationSuccess || coverage.compactSuccess!==0 ||
      rows.some(r=>!r.id || typeof r.rotation!=='boolean' || !Number.isSafeInteger(Date.parse(r.at))))
    throw Error('Invalid complete enrichment cohort');
  const saved=rows.length ? await sql.begin('read only',async tx=>{
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    // Match the exact (game, lease) primary key, never the most recent
    // journal entry. Check the live checkpoint in the same snapshot.
    if (journal) return tx`
      SELECT g.id,g.last_enriched_at,g.steam_app_id,g.steam_positive_count,g.steam_total_count,g.review_count,
        g.slug,g.rawg_id,g.igdb_id,g.release_date::text,g.release_status,g.is_provisional,g.is_adult,
        g.developer,g.publisher,g.tags,g.platforms,g.genres,g.cover_image,g.header_image,g.current_players,
        g.players_updated_at,g.score_source,g.manual_score,g.verdict_score,g.confidence,g.igdb_rating,g.rawg_metacritic,
        (j.prior->>'last_enriched_at')::timestamptz AS prior
      FROM unnest(${[...ids]}::uuid[],${rows.map(r=>r.lease)}::timestamptz[]) AS batch(id,lease)
      JOIN public.games g ON g.id=batch.id
      JOIN catalogue_mutation.rotation_undo j ON j.game_id=g.id AND j.lease=batch.lease
      JOIN public.maintenance_item_due_state d ON d.game_id=g.id AND d.job='re-enrich'
      WHERE g.is_refreshing IS FALSE AND g.refresh_started_at IS NULL
        AND j.reverted_at IS NULL AND j.due_after=to_jsonb(d) AND d.failures=0
        AND j.identity_keys=jsonb_build_array(g.slug,g.rawg_id,g.igdb_id,g.steam_app_id)
        AND j.prior ? 'last_enriched_at' AND j.applied ? 'last_enriched_at'
        AND (j.prior->>'last_enriched_at')::timestamptz IS DISTINCT FROM g.last_enriched_at
        AND (j.applied->>'last_enriched_at')::timestamptz=g.last_enriched_at
        AND g.last_enriched_at BETWEEN j.lease AND now()
        AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
      LIMIT 125`;
    return tx`SELECT id, last_enriched_at, steam_app_id, steam_positive_count, steam_total_count, review_count FROM public.games WHERE id=ANY(${[...ids]}::uuid[]) AND last_enriched_at<=now() LIMIT 125`;
  }) : [];
  const byId=new Map(saved.map(r=>[r.id,r.last_enriched_at]));
  if (saved.length!==rows.length || rows.some(r=>!byId.get(r.id) || new Date(byId.get(r.id)).getTime()!==Date.parse(r.at)))
    throw Error('Full enrichment readback did not match committed games');
  const stored=new Map(saved.map(r=>[r.id,r]));
  if (journal && rows.some(r=>r.prior===null ? stored.get(r.id).prior!==null :
      stored.get(r.id).prior?.getTime()!==Date.parse(r.prior)))
    throw Error('Full enrichment prior observation drift');
  const observed=rows.filter(r=>r.steam);
  for(const {id,steam} of observed) {
    const row=stored.get(id);
    if(![steam.app,steam.positive,steam.total].every(Number.isSafeInteger) ||
       steam.app<=0 || steam.positive<0 || steam.total<=0 || steam.positive>steam.total ||
       row.steam_app_id!==steam.app || row.steam_positive_count!==steam.positive ||
       row.steam_total_count!==steam.total || row.review_count!==steam.total)
      throw Error('Stored Steam counts did not match the provider observation');
  }
  // Reuse the sealed batch snapshot. Counts concern only this cohort and
  // flag review candidates, never a mandate to reassign provider ownership.
  const review = journal ? catalogueIssues(saved,new Date().toISOString()) : {};
  const batchReview = Object.fromEntries(Object.entries(review).map(([key,ids])=>[key,ids.length]));
  const proof=rows.map(r=>[r.id,r.at,r.rotation,...(journal?[r.lease,r.prior]:[]),...(r.steam?[r.steam.app,r.steam.positive,r.steam.total]:[])]).sort(([a],[b])=>a.localeCompare(b));
  return {verified:rows.length,...(journal?{journalVerified:rows.length,batchReview}:{}),steamVerified:observed.length,rotating:coverage.fullRotationSuccess,
    digest:createHash('sha256').update(JSON.stringify(proof)).digest('hex')};
}

// A feed success precedes the insertion transaction. Require the separate
// acknowledgement and the same published identity, even if the job is green.
export function inspectStorefrontReceipts(rows) {
  const slots = new Set(), games = new Set(), generations = new Set();
  let invalid = 0;
  for (const row of rows) {
    const {slot, reservation, confirmation, generation, game_id:game} = row;
    if (!Number.isFinite(parseUtcMinute(slot)) || !/T(08|20):53:00\.000Z$/.test(slot) ||
        !/^[0-9a-f]{64}$/.test(reservation) || confirmation !== reservation ||
        generation !== reservation || !game || row.visible !== true ||
        slots.has(slot) || games.has(game) || generations.has(generation)) {
      invalid++;
      continue;
    }
    slots.add(slot);
    games.add(game);
    generations.add(generation);
  }
  return {confirmed:games.size, invalid};
}

export function discoveryOutcome(selected,created,existing,failed,failedLists) {
  if (![selected,created,existing,failed,failedLists].every(n=>Number.isSafeInteger(n)&&n>=0) ||
      selected!==created+existing+failed) throw Error('Invalid discovery counters');
  if (failed && failed===selected) return 'error';
  if (failed || failedLists) return 'deferred';
  return 'success';
}

// The active Vercel writer requires a rollback receipt for every full update. Distinct current games come from games,
// not the sum of run counts (one game can be refreshed in multiple slots).
export function inspectFullSlots(rows) {
  return checkFullSlots(rows);
}

function checkFullSlots(rows, reject = () => {}, accept = () => {}) {
  const slotsSeen = new Set(), runs = new Set(), digests = new Set();
  let verified = 0, rotating = 0, invalid = 0;
  for (const {metadata:m, started_at:start, rows_updated:updates} of rows) {
    const proof = m?.fullReadback, counters = m?.selectedMetadataCoverage;
    const slot = m?.nominal_slot, time = parseUtcMinute(slot);
    const run = m?.github_run_id;
    let reason;
    if (!Number.isFinite(time) || !Object.entries(slots).some(([cron,[name]]) =>
          name === 're-enrich' && matchesSlot(cron,time)) ||
        !(start instanceof Date && start >= time && start <= time + maxSlotAgeMs) ||
        typeof run !== 'string' || !/^[1-9]\d{0,19}$/.test(run)) reason = 'slotOrRun';
    else if (m?.fullOnly !== true || !proof) reason = 'missingProof';
    else if (!Number.isSafeInteger(proof.verified) ||
        proof.verified < 1 || proof.verified > 124 || proof.verified !== updates ||
        proof.journalVerified !== proof.verified) reason = 'journalCount';
    else if (!Number.isSafeInteger(proof.steamVerified) || proof.steamVerified<0 || proof.steamVerified>updates ||
        counters?.compactSuccess !== 0 || counters.fullSuccess !== proof.verified ||
        !Number.isSafeInteger(proof.rotating) || proof.rotating < 0 || proof.rotating > updates ||
        counters.fullRotationSuccess !== proof.rotating) reason = 'cohortCounts';
    else if (typeof proof.digest !== 'string' || !/^[a-f0-9]{64}$/.test(proof.digest)) reason = 'digest';
    else if (slotsSeen.has(slot) || runs.has(run) || digests.has(proof.digest)) reason = 'duplicate';
    if (reason) {
      invalid++;
      reject(reason);
      continue;
    }
    accept(proof.verified);
    slotsSeen.add(slot);
    runs.add(run);
    digests.add(proof.digest);
    verified += proof.verified;
    rotating += proof.rotating;
  }
  return {slots: slotsSeen.size, verified, rotating, invalid};
}
// A deferred slot can commit valid rows. Keep its credit separate from
// healthy runs and reject duplicates across the two populations.
export function inspectEnrichmentWindow(rows) {
  const successful = rows.filter(row => row.status === 'success');
  const complete = inspectFullSlots(successful);
  const pending = [...successful, ...rows.filter(row => row.status === 'deferred')];
  const deferred = inspectFullSlots(pending);
  const rejected = {};
  const all = checkFullSlots([...pending, ...rows.filter(row => row.status === 'error')],
    reason => { rejected[reason] = (rejected[reason] ?? 0) + 1; });
  return {...complete, invalid:all.invalid, ...(all.invalid ? { rejected } : {}),
    deferredSlots:deferred.slots-complete.slots, deferredWrites:deferred.verified-complete.verified,
    errorSlots:all.slots-deferred.slots, errorWrites:all.verified-deferred.verified};
}

// One rejected identity makes a slot deferred, so a success label cannot show
// whether the catalogue keeps pace. Two slots share the live daily target. A
// slot counts only with complete journal proof of at least half that target.
export function slotPace(rows, requiredPerDay) {
  if (!Number.isSafeInteger(requiredPerDay) || requiredPerDay < 1) return null;
  const pace = {paced:0, low:0};
  // Share the window's duplicate checks and success-first precedence.
  checkFullSlots([...rows.filter(row => row.status === 'success'),
    ...rows.filter(row => row.status === 'deferred')], undefined, verified => {
    pace[verified * 2 >= requiredPerDay ? 'paced' : 'low']++;
  });
  return pace;
}

// An intentionally disabled schedule has no claims to reconcile. Report the
// reduced coverage separately so an empty interval cannot pass as healthy.
export function rotationGateAlerts(env) {
  if (env.CATALOGUE_INDEPENDENT_HEALTH !== 'true' || !env.VERDICT_VERCEL_HOME_CHUNK) return [];
  const alerts = [];
  if (!env.CATALOGUE_VERCEL_ROTATION) alerts.push('Vercel enrichment pin absent');
  for (const gate of ['CATALOGUE_CRON_ENABLED', 'CATALOGUE_PLAYER_CRON_ENABLED',
    'CATALOGUE_UPCOMING_CRON_ENABLED', 'CATALOGUE_FOLLOWUP_CRON_ENABLED']) {
    if (env[gate] !== 'true') alerts.push(gate + ' disabled or missing');
  }
  return alerts;
}

// Every essential claim needs a unique, subsequent terminal worker receipt.
// Newer successes must not hide an earlier missed, failed or empty slot.
export function inspectSlotOutcomes(claims, receipts) {
  const missing = [], failed = [], empty = [];
  const runs = new Map();
  for (const row of receipts) runs.set(row.run_id, (runs.get(row.run_id) || 0) + 1);
  for (const {job, slot, state, claimedAt} of claims) {
    const key = job + ' ' + slot.slice(5,16);
    const matches = receipts.filter(row => row.job_name === job && row.slot === slot);
    const [row] = matches;
    const nominal = parseUtcMinute(slot), claim = new Date(claimedAt).getTime();
    const started = new Date(row?.started_at).getTime(), ended = new Date(row?.finished_at).getTime();
    if (state !== 'claimed' || matches.length !== 1 ||
        !(nominal <= claim && claim <= nominal + maxSlotAgeMs && claim <= started && started <= ended) ||
        !/^[1-9]\d{0,19}$/.test(row.run_id) || runs.get(row.run_id) !== 1 ||
        !['success','deferred','error'].includes(row.status)) {
      missing.push(key);
    } else if (row.status === 'error') {
      failed.push(key);
    } else if (['refresh-trending', 'refresh-player-counts'].includes(job) &&
        !(Number.isSafeInteger(row.rows_updated) && row.rows_updated > 0)) {
      empty.push(key);
    }
  }
  return {missing, failed, empty};
}

// A failed or deferred slot can commit some games without satisfying the
// successful-slot SLA. Only count writes that passed the journal checks.
export function enrichmentAlerts(window, pace = null) {
  const alerts = [];
  if (window.invalid) alerts.push('invalid full enrichment receipts');
  if (pace ? !pace.paced : !window.slots) alerts.push(pace
    ? 'no full enrichment slot at the required pace in 24 hours' : 'no successful full enrichment slot in 24 hours');
  if (pace?.low) alerts.push('full enrichment slot below the required pace');
  if (window.errorSlots) alerts.push('failed full enrichment slot in 24 hours');
  if (window.verified + window.deferredWrites + window.errorWrites === 0)
    alerts.push('no verified scheduled enrichment writes in 24 hours');
  return alerts;
}

// Collection spends at most eight requests across four games per six-hour slot.
// A successful queue write is evidence preparation only.
export function inspectSteamCollection(rows) {
  const seen = new Set();
  let scanned = 0, prepared = 0, waiting = false;
  for (const row of rows) {
    const {nominal_slot:slot, collection:c, progress} = row.metadata ?? {};
    const outcomes = ['prepared','identityConflicted','insufficientEvidence','sourceChanged','unavailable','leaseLost'];
    const time = parseUtcMinute(slot);
    if (!Number.isSafeInteger(time) || !matchesSlot('13 1,7,13,19 * * *',time) || seen.has(slot) ||
        !Array.isArray(progress) || !Number.isInteger(c?.scanned) || c.scanned > 4 ||
        outcomes.some(k => !Number.isInteger(c[k]) || c[k] < 0) ||
        outcomes.reduce((n,k)=>n+c[k],0) !== c.scanned ||
        c.scanned !== row.rows_scanned || c.prepared !== row.rows_updated)
      return {invalid:true};
    seen.add(slot);
    scanned += c.scanned;
    prepared += c.prepared;
    waiting ||= progress.some(p=>p.status==='queued' && p.count>0);
  }
  return {slots:seen.size, scanned, prepared, stalled: !prepared && (waiting || scanned>0)};
}

// Include partial runs only when the existing sealed proof checks out.
// Older receipts predate reserveFull and cannot establish reserve yield.
export function reserveYield(rows) {
  let selected=0, written=0, measured=0;
  if (inspectFullSlots(rows).invalid) return null;
  for (const {metadata:{selectedMetadataCoverage:c}} of rows) {
    if (c.reserveFull === undefined) continue;
    if (![c.reserveFull,c.reserveSelected].every(n=>Number.isSafeInteger(n) && n>=0) ||
        c.reserveSelected>50 || c.reserveFull>c.reserveSelected ||
        c.reserveFull>c.fullRotationSuccess) return null;
    selected+=c.reserveSelected;
    written+=c.reserveFull;
    measured++;
  }
  return {selected,written,measured};
}
