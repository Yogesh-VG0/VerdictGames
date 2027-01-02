import {allowance} from './review-allowance.mjs';
import {pagingWithinBudget} from './supabase-host-metrics.mjs';
import { legacySharedSteamKeys } from '../../src/lib/utils/steam-identity.mjs';
import { hourlyPlayersCron, isFreshSlot, matchesSlot, parseUtcMinute } from '../../ops/maintenance-cron/slots.mjs';

// The companion runs inside a player workflow. Its parent slot is not a
// separate scheduled Steam slot and must never earn player refresh credit.
export function reviewCompanionSource(env, now = Date.now()) {
  const slot = env.AUTOMATIC_SLOT;
  const time = parseUtcMinute(slot);
  if (env.GITHUB_ACTIONS !== 'true' || !/^[1-9]\d{0,19}$/.test(env.GITHUB_RUN_ID ?? '') ||
      env.CATALOGUE_BUDGET_JOB !== 'refresh-steam-reviews' ||
      env.PRIMARY_JOB !== 'refresh-player-counts' || env.STEAM_REVIEW_CLAIMED !== 'true' ||
      env.CATALOGUE_BOUNDED_STEAM_REVIEWS !== 'true' ||
      !isFreshSlot(slot, now) || !matchesSlot(hourlyPlayersCron, time) ||
      ((env.STEAM_REVIEW_ROTATION==='auto4'||new Date(time).getUTCHours() % 6 !== 4) && !reviewWindow(env, now))) return {};
  return { github_run_id: env.GITHUB_RUN_ID, parent_slot: slot };
}

// An expansion requires two recent, independently passing intervals from
// this same workflow. The database guard, charged bytes and provider budget
// are separate gates. Older dispatchers retain their baseline limits.
export function reviewCap(env,now){
  const base=allowance(now).cap;
  if(env.STEAM_REVIEW_BATCH_EVIDENCE===undefined)return base;
  try {
    const {ready,rates,checkedAt,run}=JSON.parse(env.STEAM_REVIEW_BATCH_EVIDENCE);
    if(ready!==true || !/^[1-9]\d{0,19}$/.test(run) || run!==env.GITHUB_RUN_ID ||
       !Number.isSafeInteger(checkedAt) || checkedAt>now || checkedAt<parseUtcMinute(env.AUTOMATIC_SLOT) ||
       !Array.isArray(rates) || rates.length!==2 ||
       rates.some(r=>!Array.isArray(r)||r.length!==3||!r.every(Number.isFinite)))return 0;
    const fits=factor=>rates.every(([a,b,c])=>pagingWithinBudget({
      swapInPerSecond:a*factor,swapOutPerSecond:b*factor,majorFaultsPerSecond:c*factor
    }));
    if(!fits(1))return 0;
    if(now-checkedAt>180000)return base;
    // At most half of each threshold for the largest tier. These are ceilings,
    // not targets. The short time window and per-slot transfer can bind first.
    return fits(2)?16:fits(1.25)?Math.max(base,8):base;
  }catch{return 0;}
}

// 127 is coprime with 22 hourly slots per day. A missed hour therefore
// doesn't always cost the same UUID partition. Use the actual run slot,
// never the runner start time. Preserve the one-game probe by default.
export function reviewWindow(env, now = Date.now(), priorShard = null) {
  const time = parseUtcMinute(env.AUTOMATIC_SLOT);
  if (env.PRIMARY_JOB !== 'refresh-player-counts' || env.CATALOGUE_BOUNDED_STEAM_REVIEWS !== 'true' ||
      env.STEAM_REVIEW_CLAIMED !== 'true' ||
      (env.STEAM_REVIEW_ROTATION === 'auto4'
        ? env.STEAM_REVIEW_GUARD !== 'ready'
        : env.STEAM_REVIEW_ROTATION !== 'v1' || env.CATALOGUE_SCOPED_PUBLICATION_HOLD !== 'false' || env.CATALOGUE_PUBLISHER_ENABLED !== 'true') ||
      env.CATALOGUE_PLAYER_CRON_ENABLED !== 'true' || env.CATALOGUE_ADAPTIVE_STEAM_ENABLED !== 'true' ||
      !isFreshSlot(env.AUTOMATIC_SLOT, now) || !matchesSlot(hourlyPlayersCron, time)) return null;
  const hour = new Date(time).getUTCHours();
  const slot = Math.floor(time / 86400000) * 22 + hour - (hour > 12 ? 2 : 1);
  // A pressure-deferred slot never reaches the collector. For the automatic
  // companion resume at the next unvisited shard after the last completed
  // scan. Bootstrap from the UTC slot, retaining the original v1 schedule.
  if(priorShard!==null && (!Number.isInteger(priorShard)||priorShard<0||priorShard>=127))return null;
  const shard = env.STEAM_REVIEW_ROTATION==='auto4' && priorShard!==null
    ? (priorShard+1)%127 : slot % 127;
  const start = n => Math.floor(n * 65536 / 127).toString(16).padStart(4, '0') + '0000-0000-0000-0000-000000000000';
  const cap=env.STEAM_REVIEW_ROTATION==='auto4'?reviewCap(env,now):16;
  if(!cap)return null;
  return { shard, after: start(shard), last: shard === 126 ? 'ffffffff-ffff-ffff-ffff-ffffffffffff' :
    (Math.floor((shard + 1) * 65536 / 127) - 1).toString(16).padStart(4, '0') + 'ffff-ffff-ffff-ffff-ffffffffffff',
    cap };
}

export function reviewOrder(games, states) {
  const state = new Map(states.map(s => [s.game_id, s]));
  const age = g => new Date(state.get(g.id)?.attempted_at ?? 0).getTime();
  return games.filter(g => !state.get(g.id)?.waiting)
    .sort((a,b) => age(a) - age(b) || a.id.localeCompare(b.id));
}

// Measure actual cached payload ages across all positive mappings. A
// successful empty provider response does not establish fresh excerpts.
export async function reviewCoverage(tx) {
  // A Steam ID can have owners on opposite sides of the UUID split.
  // Compute global ownership, attempts and the denominator just once in
  // the caller's repeatable-read transaction. Only rejected IDs travel
  // between statements. Never return them in a health receipt.
  const ownersQuery = tx`
    WITH excluded AS MATERIALIZED (
      SELECT g.id FROM unnest(${legacySharedSteamKeys}::text[]) AS legacy(key)
      JOIN public.games g ON g.slug=split_part(legacy.key, ':', 1)
        AND g.steam_app_id=split_part(legacy.key, ':', 2)::integer
    ), inventory AS NOT MATERIALIZED (
      SELECT g.id,g.steam_app_id,g.id NOT IN (SELECT id FROM excluded) AS eligible,
        s.failures,s.attempted_at
      FROM public.games g LEFT JOIN public.steam_review_refresh_state s ON s.game_id=g.id
      WHERE g.steam_app_id>0
    ), owners AS (
      SELECT id,eligible,failures,attempted_at, count(*) FILTER (WHERE eligible) OVER (PARTITION BY steam_app_id) AS n
      FROM inventory
    )
    SELECT count(*)::int AS total,
      coalesce(array_agg(id) FILTER (WHERE NOT eligible OR n<>1),'{}'::uuid[]) AS rejected,
      count(*) FILTER (WHERE failures>0)::int AS failed,
      count(*) FILTER (WHERE attempted_at IS NULL OR attempted_at>now() OR attempted_at<now()-interval '45 days')::int AS unattended
      FROM owners`;
  // Check exact source keys separately so the global owner window never
  // sorts a claims join. Neither check may be restricted to cached games.
  const claimsQuery = tx`
    SELECT coalesce(array_agg(id),'{}'::uuid[]) AS mismatched FROM (
      SELECT g.id FROM (SELECT id,steam_app_id FROM public.games WHERE steam_app_id>0) g
      LEFT JOIN (SELECT source_name,source_game_id,game_id FROM public.game_sources WHERE source_name='steam') m
        ON m.source_name='steam' AND m.source_game_id COLLATE "C"=g.steam_app_id::text
      WHERE g.steam_app_id>0
      GROUP BY g.id
      HAVING count(*)<>1 OR NOT bool_and(m.game_id IS NOT DISTINCT FROM g.id)
    ) invalid`;
  const [[{total,rejected:shared,failed,unattended}],[{mismatched}]]=await Promise.all([ownersQuery,claimsQuery]);
  if (!Array.isArray(shared) || shared.length>total) throw Error('Invalid Steam owner count');
  if (!Array.isArray(mismatched)) throw Error('Invalid Steam source observation');
  const rejected = [...new Set([...shared, ...mismatched])];
  if (rejected.length>total) throw Error('Invalid Steam ownership observation');
  const keys = ['cached','fresh72','fresh45','week'];
  const row = { total, unverified:rejected.length, failed, unattended,
    ...Object.fromEntries(keys.map(key => [key, 0])), oldest_hours: null };
  // Bound each aggregation without widening the transaction or retrying reads.
  // Pipeline on the same connection to avoid four network round trips.
  const parts = await Promise.all([0, 4, 8, 12].map(async first => {
    const lower = first.toString(16) + '0000000-0000-0000-0000-000000000000';
    const upper = (first+3).toString(16) + 'fffffff-ffff-ffff-ffff-ffffffffffff';
    const [part] = await tx`
    WITH inventory AS MATERIALIZED (
      -- Read this UUID range once instead of looking up every reviewed game
      -- separately. Shared-owner exclusions still cover the entire catalogue.
      SELECT id, steam_app_id FROM public.games
      WHERE id BETWEEN ${lower}::uuid AND ${upper}::uuid AND steam_app_id>0
    ), cached AS (
      SELECT game_id, min(steam_app_id) AS lo, max(steam_app_id) AS hi,
        min(fetched_at) AS oldest, max(fetched_at) AS newest,
        bool_and(fetched_at IS NOT NULL AND steam_app_id IS NOT NULL) AS complete
      FROM public.steam_reviews
      WHERE game_id BETWEEN ${lower}::uuid AND ${upper}::uuid
      GROUP BY game_id
    ), observations AS (
      SELECT c.oldest AS observed
      FROM cached c JOIN inventory g ON g.id=c.game_id
      WHERE g.id NOT IN (SELECT unnest(${rejected}::uuid[]))
        AND c.complete AND c.lo=g.steam_app_id AND c.hi=g.steam_app_id AND c.newest<=now()
    )
    SELECT count(observed)::int AS cached,
      count(*) FILTER (WHERE observed>=now()-interval '72 hours')::int AS fresh72,
      count(*) FILTER (WHERE observed>=now()-interval '45 days')::int AS fresh45,
      count(*) FILTER (WHERE observed>=now()-interval '7 days')::int AS week,
      ceil(extract(epoch FROM now()-min(observed))/3600)::int AS oldest_hours
    FROM observations`;
    return part;
  }));
  for (const part of parts) {
    for (const key of keys) row[key] += part[key];
    if (part.oldest_hours != null) row.oldest_hours = Math.max(row.oldest_hours ?? 0, part.oldest_hours);
  }
  if (row.cached>total-row.unverified) throw Error('Inconsistent Steam coverage observation');
  return { ...row, backlog: row.total-row.fresh45, missingOrInconsistent: row.total-row.cached,
    belowPace: row.week < Math.ceil(row.total * 7 / 45) };
}

// Review ownership and all four ranges of the cache need one consistent snapshot.
// Do not spend that transaction's budget on unrelated job and catalogue reads.
export async function inspectReviewSnapshot(sql) {
  try {
    return await sql.begin('isolation level repeatable read read only', async tx => {
      await tx`SELECT set_config('jit','off',true), set_config('lock_timeout','250ms',true),
        set_config('statement_timeout','1200ms',true),
        set_config('transaction_timeout','4500ms',true)`;
      return reviewCoverage(tx);
    });
  } catch (error) {
    // A transaction deadline closes the session, beyond savepoint recovery.
    if (error?.code !== '57014' && error?.code !== '25P04') throw error;
    return null;
  }
}
