import { connectDb, closeDb } from './lib/db-connect.mjs';
import { acquireLock, releaseLock, startRun, finishRun, isInfrastructureDbError } from './lib/scheduler-logger.mjs';
import { fetchSteamReviews } from '../src/lib/external/steam-reviews-api.mjs';
import { pathToFileURL } from 'node:url';
import { legacySharedSteamKeys, isLegacySharedSteamListing } from '../src/lib/utils/steam-identity.mjs';
import { createHash } from 'node:crypto';

import {allowance,reviewReservation} from './lib/review-allowance.mjs';
import { reviewWindow, reviewCompanionSource } from './lib/review-rotation.mjs';
import { collectReviewCoverage } from './lib/review-incremental-coverage.mjs';
import { isPublicContentAllowed } from '../src/lib/utils/public-safety.mjs';

const integer = value => Math.max(0, Math.trunc(Number(value) || 0));
function malformed() {
  throw Object.assign(new Error('Inconsistent Steam review evidence'), {steamReviewReason:'invalid_review'});
}
const count = value => value == null ? null :
  Number.isSafeInteger(value) && value>=0 && value<=2147483647 ? value : malformed();
const timestamp = value => value == null ? null :
  Number.isSafeInteger(value) && value>0 && value<=Date.now()/1000+300 ? new Date(value*1000).toISOString() : malformed();
const flag = value => value == null ? null : typeof value==='boolean' ? value : malformed();
const weight = value => {
  if(value==null)return null;
  const n=typeof value==='string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  return Number.isFinite(n) && n>=0 && n<=1 ? n : malformed();
};
const validId = value => typeof value==='string' && /^[1-9][0-9]{0,19}$/.test(value);
const matchesApp = (row,id) => ['appid','app_id','steam_app_id'].every(key=>
  !Object.hasOwn(row,key) || row[key]===id || row[key]===String(id));
function observations(game,payload,fetchedAt) {
  const total=payload?.query_summary?.total_reviews;
  if(!Number.isSafeInteger(total) || total<0 || !Array.isArray(payload.reviews) ||
    payload.reviews.length>Math.min(21,total) || (total>0 && !payload.reviews.length) ||
    !matchesApp(payload,game.steam_app_id) || !matchesApp(payload.query_summary,game.steam_app_id))malformed();
  const seen=new Set();
  return payload.reviews.map(r=>{
    if(!validId(r?.recommendationid) || seen.has(r.recommendationid) ||
        !matchesApp(r,game.steam_app_id) || typeof r.review!=='string' || !r.review.trim() ||
        r.review.includes('\0') || r.language!=='english' || typeof r.voted_up!=='boolean' ||
        (r.author?.steamid!=null && !validId(r.author.steamid)))malformed();
    seen.add(r.recommendationid);
    return {game_id:game.id,steam_app_id:game.steam_app_id,recommendation_id:r.recommendationid,
      language:r.language,voted_up:r.voted_up,review_text:r.review.trim(),
      playtime_at_review:count(r.author?.playtime_at_review),playtime_forever:count(r.author?.playtime_forever),
      author_steam_id:r.author?.steamid??null,author_playtime_forever:count(r.author?.playtime_forever),
      authored_at:timestamp(r.timestamp_created),updated_at:timestamp(r.timestamp_updated),
      votes_up:count(r.votes_up),votes_funny:count(r.votes_funny),weighted_vote_score:weight(r.weighted_vote_score),
      steam_purchase:flag(r.steam_purchase),received_for_free:flag(r.received_for_free),fetched_at:fetchedAt};
  });
}

const REVIEW_COLUMNS = [
  'steam_app_id', 'language', 'voted_up', 'review_text', 'playtime_at_review', 'playtime_forever',
  'author_steam_id', 'author_playtime_forever', 'authored_at', 'updated_at', 'votes_up', 'votes_funny',
  'weighted_vote_score', 'steam_purchase', 'received_for_free', 'fetched_at',
];

// Reuse the existing TOAST pointer when a provider returns the exact same
// excerpt. Keep updating every observation timestamp, vote and author field.
const OBSERVATION_COLUMNS = REVIEW_COLUMNS.filter(column=>column!=='review_text');

async function shortReviewTransaction(tx) {
  await tx`SELECT set_config('lock_timeout','250ms',true),
    set_config('statement_timeout','1200ms',true),
    set_config('transaction_timeout','4500ms',true)`;
}

// Resolve only due candidates in order. Each lateral subquery uses the
// existing Steam app or provider key index and stops on the second owner.
// Review writes still recheck all claims under locks with the writer role.
export async function selectReviewOwners(tx,ordered,cap) {
  if (!Number.isInteger(cap) || cap<1 || cap>16 || ordered.length>256) throw Error('Invalid Steam review window');
  const pending=ordered.filter(g=>!isLegacySharedSteamListing(g.slug,g.steam_app_id));
  const chosen=[];
  let bytes=0;
  for(let i=0;i<pending.length && chosen.length<cap;){
    // Grow only after seeing a collision. Never skip later eligible owners.
    const batch=pending.slice(i,i+(i===0?cap:Math.max(16,cap)));
    i+=batch.length;
    const rows=await tx`SELECT c.id
      FROM unnest(${batch.map(g=>g.id)}::uuid[],${batch.map(g=>g.steam_app_id)}::integer[]) c(id,app)
      WHERE (SELECT array_agg(owner.id) FROM (
        SELECT id FROM public.games WHERE steam_app_id=c.app
          AND concat(slug, ':', steam_app_id) <> ALL(${legacySharedSteamKeys}::text[]) LIMIT 2
        ) owner)=ARRAY[c.id]
      AND (SELECT array_agg(claim.game_id) FROM (
        SELECT game_id FROM public.game_sources WHERE source_name='steam'
          AND source_game_id=c.app::text LIMIT 2
        ) claim)=ARRAY[c.id]`;
    bytes+=Buffer.byteLength(JSON.stringify(rows));
    const verified=new Set(rows.map(r=>r.id));
    for(const game of batch)if(verified.has(game.id)&&chosen.length<cap)chosen.push(game);
  }
  return {chosen,bytes};
}

// Only the ordered positions of due games need to cross the connection.
// Never include a future retry, even for a game with no successful fetch.
export async function dueReviewGames(tx,eligible) {
  if(eligible.length>256 || new Set(eligible.map(g=>g.id)).size!==eligible.length)
    throw Error('Invalid review shard');
  const order=await tx`SELECT (c.ordinal-1)::int AS idx
    FROM unnest(${eligible.map(g=>g.id)}::uuid[]) WITH ORDINALITY c(id,ordinal)
    LEFT JOIN public.steam_review_refresh_state s ON s.game_id=c.id
    WHERE s.game_id IS NULL OR s.next_attempt_at<=now()
    ORDER BY s.attempted_at ASC NULLS FIRST, c.id`;
  const ids=new Set();
  const games=order.map(({idx})=>{
    if(!Number.isInteger(idx)||idx<0||idx>=eligible.length||ids.has(idx))throw Error('Invalid review position');
    ids.add(idx);
    return eligible[idx];
  });
  return {games,bytes:Buffer.byteLength(JSON.stringify(order))};
}

// Keep the public listing read under anon. Only compact owner positions leave
// this privileged query, so an adaptive slot does not shuttle a second shard
// of due IDs across the pooler before selecting a small number of owners.
export async function selectDueReviewOwners(tx,candidates,cap) {
  if(!Number.isInteger(cap)||cap<1||cap>16||candidates.length>256||
      new Set(candidates.map(g=>g.id)).size!==candidates.length)throw Error('Invalid review queue');
  const eligible=candidates.filter(g=>!isLegacySharedSteamListing(g.slug,g.steam_app_id));
  if(!eligible.length)return {chosen:[],bytes:0};
  const rows=[];
  let bytes=0;
  const pageSize=16;
  for(let offset=0;offset<eligible.length && rows.length<cap;offset+=pageSize){
    const page=await tx`WITH due AS MATERIALIZED (
      SELECT c.id,c.app,s.attempted_at,(c.ordinal-1)::int AS idx
      FROM unnest(${eligible.map(g=>g.id)}::uuid[],${eligible.map(g=>g.steam_app_id)}::integer[])
        WITH ORDINALITY c(id,app,ordinal)
      LEFT JOIN public.steam_review_refresh_state s ON s.game_id=c.id
      WHERE s.game_id IS NULL OR s.next_attempt_at<=now()
      ORDER BY s.attempted_at ASC NULLS FIRST,c.id
      LIMIT ${pageSize} OFFSET ${offset}
    )
    SELECT c.idx,
      (SELECT array_agg(owner.id) FROM (
        SELECT id FROM public.games WHERE steam_app_id=c.app
          AND concat(slug, ':', steam_app_id) <> ALL(${legacySharedSteamKeys}::text[]) LIMIT 2
      ) owner)=ARRAY[c.id]
      AND (SELECT array_agg(claim.game_id) FROM (
        SELECT game_id FROM public.game_sources WHERE source_name='steam'
          AND source_game_id=c.app::text LIMIT 2
      ) claim)=ARRAY[c.id] AS owned
    FROM due c
    ORDER BY c.attempted_at ASC NULLS FIRST,c.id`;
    if(page.length>pageSize||new Set(page.map(r=>r.idx)).size!==page.length||
      page.some(({idx})=>!Number.isInteger(idx)||idx<0||idx>=eligible.length))
      throw Error('Invalid review queue position');
    bytes+=Buffer.byteLength(JSON.stringify(page));
    rows.push(...page.filter(row=>row.owned===true).slice(0,cap-rows.length));
    if(page.length<pageSize)break;
  }
  if(rows.length>cap||new Set(rows.map(r=>r.idx)).size!==rows.length||
    rows.some(({idx})=>!Number.isInteger(idx)||idx<0||idx>=eligible.length))
    throw Error('Invalid review queue position');
  return {chosen:rows.map(({idx})=>eligible[idx]),bytes};
}

export async function refreshReviewBatch(sql, { limit = 50, pauseMs = 1000, hosted = false, reservation = null } = {}) {
  const start = Date.now();
  const window = hosted && process.env.CATALOGUE_BUDGET_JOB === 'refresh-steam-reviews' ? reviewWindow(process.env, start,reservation?.priorShard) : null;
  if(hosted && process.env.STEAM_REVIEW_ROTATION==='auto4' &&
      (!window||reservation?.reserve!==allowance(start).reserve))throw Error('Expired Steam review reservation');
  const cap = hosted ? 1 : Math.max(1, Math.min(1000, limit));
  const select = tx => tx`
    SELECT g.id, g.slug, g.steam_app_id FROM public.games g
    LEFT JOIN public.steam_review_refresh_state s ON s.game_id = g.id
    WHERE g.steam_app_id > 0 AND (s.next_attempt_at IS NULL OR s.next_attempt_at <= now())
      AND concat(g.slug, ':', g.steam_app_id) <> ALL(${legacySharedSteamKeys}::text[])
      AND NOT EXISTS (SELECT FROM public.games rival WHERE rival.steam_app_id=g.steam_app_id
        AND rival.id<>g.id AND concat(rival.slug, ':', rival.steam_app_id) <> ALL(${legacySharedSteamKeys}::text[]))
      AND EXISTS (SELECT FROM public.game_sources s2 WHERE s2.source_name='steam'
        AND s2.source_game_id=g.steam_app_id::text AND s2.game_id=g.id)
      AND NOT EXISTS (SELECT FROM public.game_sources other WHERE other.source_name='steam'
        AND other.source_game_id=g.steam_app_id::text AND other.game_id IS DISTINCT FROM g.id)
    ORDER BY s.last_success_at ASC NULLS FIRST, g.trending DESC, g.review_count DESC
    LIMIT ${cap}
  `;
  let payloadBytes=0;
  const games = hosted ? await sql.begin(window ? 'isolation level repeatable read read only' : 'read only', async tx => {
    await shortReviewTransaction(tx);
    const seed = createHash('sha256').update(process.env.AUTOMATIC_SLOT ?? new Date().toISOString()).digest('hex');
    const after = `${seed.slice(0, 8)}-${seed.slice(8, 12)}-${seed.slice(12, 16)}-${seed.slice(16, 20)}-${seed.slice(20, 32)}`;
    // Limit the primary-key walk before the join and due-state filter.
    // A sparse page defers to the next rotating slot.
    await tx`SET LOCAL ROLE anon`;
    const candidates = window ? await tx`SELECT id, slug, steam_app_id FROM public.games
      WHERE id BETWEEN ${window.after}::uuid AND ${window.last}::uuid AND steam_app_id>0 ORDER BY id LIMIT 257`
      : await tx`SELECT id, slug, steam_app_id, title, tags, genres, is_adult, description FROM public.games
      WHERE id >= ${after}::uuid ORDER BY id LIMIT 32`;
    await tx`RESET ROLE`;
    if (candidates.length > 256) throw Error('Steam review shard exceeds bounded capacity');
    const eligible = candidates.filter(game => game.steam_app_id > 0 && (window || isPublicContentAllowed(game)));
    if (!eligible.length) return [];
    if(!window){
      const due=await dueReviewGames(tx,eligible);
      return (await selectReviewOwners(tx,due.games,1)).chosen;
    }
    const {chosen,bytes}=await selectDueReviewOwners(tx,eligible,window.cap);
    if(!chosen.length)return [];
    payloadBytes=Buffer.byteLength(JSON.stringify(candidates))+bytes;
    // Keep the pre-existing 32 KB framing/control cushion. Charge an extra
    // 2 KB of the same reservation for every transaction above the base tier.
    const budget=allowance(start);
    const remaining=budget.reserve-payloadBytes-32000-2000*Math.max(0,chosen.length-budget.cap);
    if(remaining<=0) return [];
    await tx`SET LOCAL ROLE anon`;
    const visible=await tx`WITH selected AS (
      SELECT id,slug,steam_app_id,title,tags,genres,is_adult,description FROM public.games
      WHERE id=ANY(${chosen.map(g=>g.id)}::uuid[])
    ) SELECT id,slug,steam_app_id,title,tags,genres,is_adult,description FROM
      (SELECT *,sum(octet_length(row_to_json(s)::text)) OVER (ORDER BY id) AS cost FROM selected s) limited
      WHERE cost<=${remaining}`;
    await tx`RESET ROLE`;
    payloadBytes+=Buffer.byteLength(JSON.stringify(visible));
    return chosen.filter(g=>visible.some(v=>v.id===g.id && v.slug===g.slug &&
      v.steam_app_id===g.steam_app_id && isPublicContentAllowed(v)));
  }) : await select(sql);
  const stats = { scanned: 0, refreshed: 0, emptyResponses: 0, deferred: 0, failed: 0, deletedReviews: 0, writtenReviews: 0, failureReasons: {} };
  if (window) Object.assign(stats, { shard: window.shard, batch_cap: window.cap, selected: games.length, selection_bytes:payloadBytes });
  for (const game of games) {
    // Reserve time for the ten-second fetch timeout, transaction and receipt.
    if (window && (Date.now()-start >= 24_000 ||
        stats.scanned>=(reviewWindow(process.env,Date.now(),reservation?.priorShard)?.cap??0))) {
      stats.unattempted = games.length - stats.scanned;
      break;
    }
    stats.scanned++;
    if(isLegacySharedSteamListing(game.slug,game.steam_app_id))continue;
    try {
      const payload = await fetchSteamReviews(game.steam_app_id, { languages: ['english'], limit: 21 });
      const fetchedAt = new Date().toISOString();
      const reviews = observations(game,payload,fetchedAt);
      // Keep retained review IDs and creation times. fetched_at records the
      // latest successful observation even when the retained text is unchanged.
      const persisted = await sql.begin(async tx => {
        if(hosted)await shortReviewTransaction(tx);
        // Recheck under the writer role so RLS cannot hide a conflicting
        // owner. Known retired rows never contribute provider evidence.
        const owners=await tx`SELECT id,slug FROM public.games WHERE steam_app_id=${game.steam_app_id}
          AND concat(slug, ':', steam_app_id) <> ALL(${legacySharedSteamKeys}::text[])
          ORDER BY id LIMIT 2 FOR SHARE`;
        if(owners.length!==1 || owners[0].id!==game.id || owners[0].slug!==game.slug)return null;
        const claims=await tx`SELECT game_id FROM public.game_sources WHERE source_name='steam'
          AND source_game_id=${String(game.steam_app_id)} LIMIT 2 FOR SHARE`;
        if(claims.length!==1 || claims[0].game_id!==game.id)return null;
        if (hosted) {
          await tx`SET LOCAL ROLE anon`;
          const [visible] = await tx`SELECT id FROM public.games WHERE id=${game.id} AND NOT is_adult`;
          await tx`RESET ROLE`;
          if (!visible) return null;
        }
        // Never erase a previous non-empty snapshot based solely on an
        // empty response, or replace another AppID's historical evidence.
        const [conflict]=await tx`SELECT 1 FROM public.steam_reviews WHERE game_id=${game.id}
          AND (steam_app_id IS DISTINCT FROM ${game.steam_app_id} OR ${reviews.length===0})
          LIMIT 1 FOR SHARE`;
        if (conflict) {
          // Preserve the prior snapshot. Record an unsuccessful attempt so
          // permanently ambiguous caches cannot pin the front of a shard.
          if (window) await tx`INSERT INTO public.steam_review_refresh_state (game_id, attempted_at, next_attempt_at, failures)
            VALUES (${game.id}, now(), now()+interval '72 hours', 1)
            ON CONFLICT (game_id) DO UPDATE SET attempted_at=now(), next_attempt_at=now()+interval '72 hours',
              failures=steam_review_refresh_state.failures+1`;
          return null;
        }
        const removed = reviews.length ? await tx`DELETE FROM public.steam_reviews
          WHERE game_id = ${game.id} AND recommendation_id <> ALL(${reviews.map(review => review.recommendation_id)}::text[])` : null;
        const retained = reviews.length ? await tx`INSERT INTO public.steam_reviews ${tx(reviews, 'game_id', 'recommendation_id', ...REVIEW_COLUMNS)}
          ON CONFLICT (game_id, recommendation_id) DO UPDATE
          SET review_text=CASE WHEN steam_reviews.review_text COLLATE "C"=excluded.review_text
              THEN steam_reviews.review_text ELSE excluded.review_text END,
            (${tx(OBSERVATION_COLUMNS)}) = (${tx(OBSERVATION_COLUMNS.map(column => `excluded.${column}`))})` : null;
        if (reviews.length && retained?.count!==reviews.length) throw Error('Partial review write');
        await tx`INSERT INTO public.steam_review_refresh_state (game_id, attempted_at, next_attempt_at, last_success_at, failures)
          VALUES (${game.id}, now(), now() + interval '72 hours', CASE WHEN ${!!reviews.length} THEN now() END, 0)
          ON CONFLICT (game_id) DO UPDATE SET attempted_at = now(), next_attempt_at = now() + interval '72 hours', last_success_at = coalesce(excluded.last_success_at, steam_review_refresh_state.last_success_at), failures = 0`;
        return { deleted: removed?.count ?? 0, written: retained?.count ?? 0 };
      });
      if (!persisted) stats.deferred++;
      // An empty provider result advances the retry marker only. Do not
      // report a new cache entry or a publication candidate.
      else if (!persisted.written) stats.emptyResponses++;
      else {
        stats.deletedReviews += persisted.deleted;
        stats.writtenReviews += persisted.written;
        stats.refreshed++;
        if (hosted) stats.lastRefresh = { slug: game.slug, fetchedAt };
      }
    } catch (error) {
      // Do not issue another database write to record a capacity failure.
      // Leave the durable refresh marker and last good snapshot unchanged.
      if (isInfrastructureDbError(error)) throw error;
      stats.failed++;
      const reason = error.steamReviewReason ?? (error.name === 'TimeoutError' ? 'timeout' : 'processing_error');
      stats.failureReasons[reason] = (stats.failureReasons[reason] ?? 0) + 1;
      const malformed = ['invalid_review','missing_envelope','invalid_summary','missing_reviews','zero_summary_without_reviews','invalid_json','non_json'].includes(reason);
      const baseDelayHours = malformed ? 72 : 1;
      const defer = tx => tx`INSERT INTO public.steam_review_refresh_state (game_id, attempted_at, next_attempt_at, failures)
        VALUES (${game.id}, now(), now() + ${baseDelayHours} * interval '1 hour', 1)
        ON CONFLICT (game_id) DO UPDATE SET attempted_at = now(), failures = steam_review_refresh_state.failures + 1,
          next_attempt_at = now() + least(336, ${baseDelayHours} * power(2, least(steam_review_refresh_state.failures, 5))) * interval '1 hour'`;
      if (hosted) await sql.begin(async tx => { await shortReviewTransaction(tx); await defer(tx); });
      else await defer(sql);
      console.warn(`Steam review refresh failed (${stats.failed}, ${reason})`);
      // A provider outage must not fan out across hundreds of games.
      if (!malformed || stats.failed >= 3) break;
    }
    if (pauseMs) await new Promise(resolve => setTimeout(resolve, pauseMs));
  }
  return stats;
}

async function main() {
  const started=Date.now();
  const sql = connectDb('refresh-steam-reviews');
  let locked = false;
  let run;
  let source = {};
  try {
    locked = await acquireLock(sql, 'refresh-steam-reviews');
    if (!locked) return;
    const hosted = process.argv.includes('--hosted-bounded');
    source = hosted ? reviewCompanionSource(process.env) : {};
    let reservation=null;
    if(hosted && process.env.STEAM_REVIEW_ROTATION==='auto4') {
      if(!source.parent_slot)return;
      reservation=await reviewReservation(sql);
      if(!reservation)return;
      source.review_reserved=reservation.reserve;
    }
    run = await startRun(sql, 'refresh-steam-reviews', source, { strict: hosted });
    const limitArg = process.argv.find(arg => arg.startsWith('--limit='));
    const requestedLimit = limitArg ? integer(limitArg.split('=')[1]) : integer(process.env.STEAM_REVIEW_LIMIT || 25);
    const stats = await refreshReviewBatch(sql, { limit: Math.max(1, Math.min(25, requestedLimit)), hosted,reservation });
    const error = stats.failed ? `${stats.failed} Steam refreshes failed; remaining work deferred` : null;
    // Query only after a verified refresh in a still-current hosted slot.
    // A diagnostic timeout neither spoils the review receipt nor earns credit.
    const checkoutAge=Date.now()-started;
    if(hosted&&reservation&&stats.refreshed>0&&!error&&checkoutAge<29000&&
      reviewWindow(process.env,Date.now(),reservation.priorShard)) {
      try { stats.coveragePartition=await collectReviewCoverage(sql); }
      catch { console.warn('Steam review coverage partition unavailable'); }
    }
    await finishRun(sql, run.id, { rows_scanned: stats.scanned, rows_updated: stats.refreshed, error_message: error,
      outcome: !error && !stats.refreshed && (hosted || stats.emptyResponses > 0) ? 'deferred' : undefined, metadata: { ...stats, ...source }, strict: hosted });
    console.log(JSON.stringify(stats));
    if (error) process.exitCode = 1;
  } catch (error) {
    if (run) await finishRun(sql, run.id, { error_message: error.message, metadata: source });
    throw error;
  } finally {
    if (locked) await releaseLock(sql, 'refresh-steam-reviews');
    await closeDb(sql, 'refresh-steam-reviews');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
