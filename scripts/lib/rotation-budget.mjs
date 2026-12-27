import {bindRotationLease} from './vercel-rotation-source.mjs';
import {rotationPublisher} from '../../ops/maintenance-cron/vercel-rotation.mjs';
import {selectLandscapeArtwork} from '../../src/lib/utils/artwork-policy.mjs';
import {rawgSlotLimit} from './rawg-allocation.mjs';
import {isFreshSlot} from '../../ops/maintenance-cron/slots.mjs';

// The existing durable slot claim and shared maintenance lock are mandatory.
// Never expand a manual dispatch or a held publication. The opt-in represents
// reserved provider and publication headroom, not a grant to bypass either.
export function rotationBudget(env,now=Date.now()){
  const slot=env.AUTOMATIC_SLOT;
  if(env.CATALOGUE_BUDGET_JOB!=='re-enrich'||!['v1','full-v2'].includes(env.CATALOGUE_ROTATION_CAPACITY)||
    env.CATALOGUE_ROTATION_CLAIMED!=='true'||env.CATALOGUE_SOURCE_MUTATION_GUARD!=='1'||
    env.CATALOGUE_FOLLOWUP_CRON_ENABLED!=='true'||
    !rotationPublisher(env)||!isFreshSlot(slot,now)||!/T(06|13):47:00\.000Z$/.test(slot))return null;
  // The rotation share is fixed within the combined allocation.
  if (env.CATALOGUE_ROTATION_CAPACITY === 'full-v2') {
    if (env.CATALOGUE_ROTATION_RAWG_RESERVED !== '15500') return null;
    return {games:124,rawg:rawgSlotLimit(env,'re-enrich',now),steam:260,igdb:100,other:100,fullOnly:true};
  }
  return {games:124,rawg:140,steam:260,igdb:100,other:100};
}

// A missed or malformed batch must not count as a successful observation.
// Only accept exact, unique, requested IDs. Missing IDs stay unobserved.
export async function collectRotationEvidence(rows,read,rejected=new Map()){
  const ids=[...new Set(rows.map(row=>Number(row.igdb_id)).filter(id=>Number.isSafeInteger(id)&&id>0))];
  const evidence=new Map();
  for(let i=0;i<ids.length;i+=25){
    const part=ids.slice(i,i+25);
    const games=await read(part);
    if(!Array.isArray(games)||games.length>part.length||new Set(games.map(g=>g?.id)).size!==games.length||
        games.some(g=>!part.includes(g?.id)||typeof g.name!=='string'||!g.name.trim()))
      throw Error('Invalid IGDB metadata cohort');
    // Query the same bounded IDs once. A filtered query hid the difference
    // between a stale ID and an existing edition outside the writer's scope.
    const returned=new Map(games.map(g=>[g.id,g]));
    for(const id of part){
      const game=returned.get(id);
      const type=game?.game_type;
      if(!game) rejected.set(id,'absent');
      else if(!Number.isSafeInteger(type)||type<0) rejected.set(id,'unknown');
      else if(type!==0) rejected.set(id,'nonbase');
      else evidence.set(id,game);
    }
  }
  return evidence;
}

export function rotationRejectionCounts(rows,rejected){
  const counts={absent:0,unknown:0,nonbase:0};
  for(const row of rows){
    const reason=rejected.get(Number(row.igdb_id));
    if(reason) counts[reason]++;
  }
  return counts;
}

// Never let absent base-game evidence monopolize the entire oldest-first
// queue. Keep the first half untouched for durable retries. For the rest,
// take confirmed IDs in due order before filling any gaps with older misses.
// A skipped row stays due. No extra lease, checkpoint or freshness credit.
export function selectRotationWindow(rows, slots, evidence, rejected = new Map()) {
  if (!Number.isSafeInteger(slots) || slots < 0 || slots > 124 || !(evidence instanceof Map))
    throw Error('Invalid rotation window');
  const oldest = Math.ceil(slots / 2);
  const picked = rows.slice(0, oldest);
  const missing = [];
  // Two local counters can agree long after Steam has changed. Within the
  // already screened reserve, use recent activity only to schedule a fresh
  // observation. Never displace the oldest half or infer votes from players.
  const matched = [];
  const overdue = [];
  for (const row of rows.slice(oldest)) {
    const id = Number(row.igdb_id);
    if (!Number.isSafeInteger(id) || id <= 0 || evidence.get(id)?.id !== id) missing.push(row);
    else if (row.steam_overdue === true && overdue.length < 2) overdue.push(row);
    else matched.push(row);
  }
  const selected = [...picked,...overdue,...matched,...missing].slice(0,slots);
  // All candidates were screened this slot, including the oldest half.
  // Replace only confirmed non-base misses with already verified reserves.
  // Unknown and absent IDs retain retry rights. No new lease or provider call.
  if (!rejected.size || rows.length <= slots) return selected;
  const chosen = new Set(selected);
  const spare = rows.filter(row => {
    const id = Number(row.igdb_id);
    return !chosen.has(row) && Number.isSafeInteger(id) && id > 0 &&
      !rejected.has(id) && evidence.get(id)?.id === id;
  });
  const replacements = [];
  const retained = selected.filter(row => {
    if (rejected.get(Number(row.igdb_id)) !== 'nonbase' || replacements.length >= spare.length) return true;
    replacements.push(spare[replacements.length]);
    return false;
  });
  return retained.concat(replacements);
}

// Only the scoped full rotation supplies a tail. Use one optional IGDB
// cohort when confirmed editions would still occupy ordinary write slots.
// Keep the initial selection on provider failure or missing capacity.
export async function extendRotationWindow(pool, tail, slots, evidence, rejected, read, allowed) {
  const picked = selectRotationWindow(pool, slots, evidence, rejected);
  const result = { picked, screened: pool, outcome: 'unused' };
  const blocked = row => rejected.get(Number(row.igdb_id)) === 'nonbase';
  if (!picked.some(blocked) || !tail.length) return result;
  if (!allowed()) return { ...result, outcome: 'capacity' };
  const seen = new Set([...evidence.keys(), ...rejected.keys()]);
  const candidates = tail.slice(0, 25).filter(row => {
    const id = Number(row.igdb_id);
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (!candidates.length) return result;
  const misses = new Map();
  let extra;
  try {
    extra = await collectRotationEvidence(candidates, read, misses);
  } catch {
    return { ...result, outcome: 'unavailable' };
  }
  for (const [id, game] of extra) evidence.set(id, game);
  for (const [id, reason] of misses) rejected.set(id, reason);
  const spare = candidates.filter(row => extra.has(Number(row.igdb_id)));
  const replacements = [];
  const retained = picked.filter(row => {
    if (!blocked(row) || replacements.length === spare.length) return true;
    replacements.push(spare[replacements.length]);
    return false;
  });
  return { picked: retained.concat(replacements), screened: pool.concat(candidates),
    outcome: 'screened', substituted: replacements.length };
}

// Rows whose place went to a verified reserve. Left due, they would head every
// later window and refill the reserve with the same misses within three slots.
export function replacedRotationRows(rows, selected, rejected) {
  const chosen = new Set(selected);
  return rows.filter(row => !chosen.has(row) && rejected.get(Number(row.igdb_id)) === 'nonbase');
}

// Give a confirmed non-base row the retry date a leased attempt would record.
// This never touches the game, its freshness, its lease or a provider budget.
// Unknown and absent IDs keep their place. One bounded transaction.
export async function deferReplacedRows(sql, rows) {
  const igdb = rows.map(row => Number(row.igdb_id));
  if (rows.length > 50 || new Set(rows.map(row => row.id)).size !== rows.length || rows.some(row => !row.id) ||
      new Set(igdb).size !== rows.length || igdb.some(id => !Number.isSafeInteger(id) || id <= 0))
    throw Error('Invalid replaced rotation rows');
  if (!rows.length) return 0;
  await sql.begin(async tx => {
    await tx`SET LOCAL lock_timeout='200ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    // Match recordMaintenanceAttempt's failure backoff in one round trip.
    // Screening happened before the network round trip. Recheck the pair
    // without locking games or withdrawals. Never replace a newer cooldown.
    const result = await tx`
      INSERT INTO public.maintenance_item_due_state (job, game_id, next_attempt_at, failures)
      SELECT 're-enrich', g.id, now() + interval '1 day', 1
      FROM unnest(${rows.map(row => row.id)}::uuid[], ${igdb}::bigint[]) AS replaced(id,igdb_id)
      JOIN public.games g ON g.id=replaced.id AND g.igdb_id=replaced.igdb_id
      WHERE g.is_adult IS FALSE AND g.is_refreshing IS NOT TRUE
        AND (g.last_enriched_at IS NULL OR g.last_enriched_at>now()
          OR g.last_enriched_at<=now()-interval '42 days')
        AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
      ORDER BY g.id
      ON CONFLICT (job, game_id) DO UPDATE SET
        failures = LEAST(10, maintenance_item_due_state.failures + 1),
        next_attempt_at = now() + LEAST(30, power(2, maintenance_item_due_state.failures)) * interval '1 day'
      WHERE maintenance_item_due_state.next_attempt_at IS NULL OR maintenance_item_due_state.next_attempt_at <= now()
    `;
    if (result.count !== rows.length)
      throw Object.assign(Error('Incomplete non-base checkpoint'), {code:'ROTATION_CHECKPOINT_INCOMPLETE'});
  });
  return rows.length;
}

// Reserve the oldest rotating rows before priority games. Use up to seven
// supplemental pairs only when fully covered by the existing slot budget.
// Unmapped rows already require full lookups. Leave two attempts for retries.
export function supplementalCohort(priority, rotating, budget, evidence) {
  const selected = new Set();
  const rows = [...priority, ...rotating];
  // Admission still reserves every provider retry before acquiring a lease.
  // A short budget leaves the tail due instead of marking it compact-fresh.
  if (budget.fullOnly) return new Set(rows.map(row => row.id));
  const missing = rows.filter(g => g.unmapped).length;
  const slots = Math.max(0, Math.min(7, Math.floor((budget.rawg - rows.length - 3 * missing - 2) / 2)));
  const age = g => {
    const t = new Date(g.last_enriched_at ?? NaN).getTime();
    return Number.isFinite(t) && t <= Date.now() ? t : 0;
  };
  const needsGallery = row => {
    const id = Number(row.igdb_id);
    const game = evidence?.get(id);
    return !game || game.id !== id || supplementalEvidence(game, null, null).galleryId === null;
  };
  for (const group of [rotating, priority]) {
    const candidates = group.filter(g => !g.unmapped).sort((a,b) => age(a)-age(b));
    // Protect two oldest rotating rows even under continuous artwork debt.
    const oldest = group === rotating ? 2 : 0;
    const rest = candidates.slice(oldest);
    const ordered = [...candidates.slice(0,oldest), ...rest.filter(needsGallery),
      ...rest.filter(row => !needsGallery(row))];
    const limit = group === rotating
      ? Math.max(4, slots - Number(priority.some(g => !g.unmapped))) : 1;
    for (const game of ordered.slice(0,limit)) {
      if (selected.size < slots) selected.add(game.id);
    }
  }
  return selected;
}

// Use only identity-matched provider responses already in this batch.
// Record observation scope separately from the public row's last full pass.
export function supplementalEvidence(igdb, steam, appId) {
  const shots = igdb?.screenshots;
  const gallery = Number.isSafeInteger(igdb?.id) && igdb.id>0 && Array.isArray(shots) && shots.length>0 &&
    shots.slice(0,6).every(item=>typeof item?.image_id==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(item.image_id));
  const listing = Number.isSafeInteger(appId) && appId>0 && steam?.steam_appid===appId && steam.type==='game';
  return { galleryId:gallery ? igdb.id : null, listingId:listing ? appId : null };
}

// Called only after the catalogue identity and provider observations pass.
// Six distinct usable IGDB screenshots fill the rendered gallery. Every one
// also outranks the RAWG screenshot fallback for the landscape header.
export function fullRotationGallery(confirmed, mappedId) {
  if (!Number.isSafeInteger(mappedId) || mappedId<=0 ||
      supplementalEvidence(confirmed, null, null).galleryId!==mappedId) return false;
  const shots=confirmed.screenshots.slice(0,6);
  return shots.length===6 && new Set(shots.map(shot=>shot.image_id)).size===6 &&
    shots.every(shot=>Boolean(selectLandscapeArtwork({
      igdb:{cover:confirmed.cover, screenshots:[shot]},
    })));
}

export async function rotationGallery(confirmed, mappedId, readRawg) {
  if (fullRotationGallery(confirmed, mappedId)) return {screenshots:[], reusedGallery:true};
  return {screenshots:await readRawg(), reusedGallery:false};
}

// A compact pass is an observation of core metadata only. Never let it
// relabel supplemental information or claim a full enrichment.
export function preserveCompactFields(patch, observed={}, current={}) {
  const gallery=patch.screenshots;
  for (const key of ['last_enriched_at','enrichment_sources','play_store_url','steam_url',
    'wikipedia_url','wikipedia_excerpt','screenshots','trailer_url','trailer_thumbnail',
    'website_url','reddit_url','metacritic_url','igdb_url']) delete patch[key];
  if (!current.screenshots?.length && observed.galleryId && Array.isArray(gallery) && gallery.length &&
      gallery.every(url=>/^https:\/\/images\.igdb\.com\/igdb\/image\/upload\/t_screenshot_big\/[a-zA-Z0-9_-]+\.jpg$/.test(url)))
    patch.screenshots=gallery;
  if (!current.steam_url && observed.listingId)
    patch.steam_url='https://store.steampowered.com/app/'+observed.listingId;
}

// The durable retry cursor belongs to the same lease as the write. A process
// resuming after another owner took over cannot release or reschedule it.
export async function finishRefresh(sql, id, lease, succeeded, days, compact, checkpoint, evidence) {
  return sql.begin(async tx=>{
    await bindRotationLease(tx,id,lease);
    const [owned]=await tx`UPDATE public.games SET is_refreshing=false,refresh_started_at=NULL
      WHERE id=${id} AND is_refreshing IS TRUE AND refresh_started_at=${lease}::timestamptz RETURNING id`;
    if(!owned)throw Error('Refresh lease changed before checkpoint');
    await checkpoint(tx,'re-enrich',id,succeeded,days);
    if(succeeded && (compact || evidence)) {
      const [recorded]=await tx`UPDATE public.maintenance_item_due_state SET
        compact_at=CASE WHEN ${compact} THEN now() ELSE compact_at END,
        gallery_at=CASE WHEN ${evidence?.galleryId ?? null}::bigint IS NOT NULL THEN now() ELSE gallery_at END,
        gallery_igdb_id=coalesce(${evidence?.galleryId ?? null}::bigint,gallery_igdb_id),
        listing_at=CASE WHEN ${evidence?.listingId ?? null}::bigint IS NOT NULL THEN now() ELSE listing_at END,
        listing_app_id=coalesce(${evidence?.listingId ?? null}::bigint,listing_app_id)
        WHERE game_id=${id} AND job='re-enrich' RETURNING game_id`;
      if(!recorded)throw Error('Missing compact refresh checkpoint');
    }
    if(succeeded && (process.env.VERDICT_VERCEL_HOME_CHUNK || process.env.CATALOGUE_VERCEL_ROTATION)) {
      const [sealed]=await tx`UPDATE catalogue_mutation.rotation_undo j SET due_after=to_jsonb(d)
        FROM public.maintenance_item_due_state d
        WHERE j.game_id=${id} AND j.lease=${lease}::timestamptz AND j.due_after IS NULL
          AND d.game_id=j.game_id AND d.job='re-enrich' RETURNING j.game_id`;
      if(!sealed)throw Error('Enrichment recovery checkpoint mismatch');
    }
  });
}

// Reject partial provider failures even in the smaller non-rotation job.
// A zero-review observation is distinct from a missing summary. A zero
// cannot replace a previously populated Steam pool during metadata refresh.
export function completeRefreshEvidence({rawg, mappedId, igdb, appId, reviews, previousTotal}) {
  if (!rawg?.name?.trim() || !rawg.slug || (mappedId > 0 && igdb?.id !== mappedId)) return false;
  if (!appId) return true;
  const {total_positive:positive, total_negative:negative, total_reviews:total} = reviews ?? {};
  return [positive,negative,total].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647) &&
    positive + negative === total && (total > 0 || !(previousTotal > 0));
}
