import { legacySharedSteamKeys } from '../../src/lib/utils/steam-identity.mjs';
import { hourlyPlayersCron, isFreshSlot, matchesSlot, parseUtcMinute } from '../../ops/maintenance-cron/slots.mjs';

// 127 is coprime with 22 hourly slots per day. A missed hour therefore
// doesn't always cost the same UUID partition. Use the actual run slot,
// never the runner start time. Preserve the one-game probe by default.
export function reviewWindow(env, now = Date.now()) {
  const time = parseUtcMinute(env.AUTOMATIC_SLOT);
  if (env.PRIMARY_JOB !== 'refresh-player-counts' || env.CATALOGUE_BOUNDED_STEAM_REVIEWS !== 'true' ||
      env.STEAM_REVIEW_ROTATION !== 'v1' || env.STEAM_REVIEW_CLAIMED !== 'true' ||
      env.CATALOGUE_SCOPED_PUBLICATION_HOLD !== 'false' || env.CATALOGUE_PUBLISHER_ENABLED !== 'true' ||
      env.CATALOGUE_PLAYER_CRON_ENABLED !== 'true' || env.CATALOGUE_ADAPTIVE_STEAM_ENABLED !== 'true' ||
      !isFreshSlot(env.AUTOMATIC_SLOT, now) || !matchesSlot(hourlyPlayersCron, time)) return null;
  const hour = new Date(time).getUTCHours();
  const slot = Math.floor(time / 86400000) * 22 + hour - (hour > 12 ? 2 : 1);
  const shard = slot % 127;
  const start = n => Math.floor(n * 65536 / 127).toString(16).padStart(4, '0') + '0000-0000-0000-0000-000000000000';
  return { shard, after: start(shard), last: shard === 126 ? 'ffffffff-ffff-ffff-ffff-ffffffffffff' :
    (Math.floor((shard + 1) * 65536 / 127) - 1).toString(16).padStart(4, '0') + 'ffff-ffff-ffff-ffff-ffffffffffff',
    cap: 16 };
}

export function reviewOrder(games, states) {
  const state = new Map(states.map(s => [s.game_id, s]));
  const age = g => new Date(state.get(g.id)?.attempted_at ?? 0).getTime();
  return games.filter(g => !state.get(g.id)?.waiting)
    .sort((a,b) => age(a) - age(b) || a.id.localeCompare(b.id));
}

// Measure actual cached payload ages across all positive mappings. A
// successful empty provider response does not establish fresh excerpts.
export async function reviewCoverage(tx, phase = () => {}) {
  // A transaction-local cursor lets each FETCH run one aggregate under
  // its own statement deadline. Keep the inventory server-side and scan
  // games once, without exporting every owner or splitting rivals by UUID.
  // Both reads and all excerpts still share one snapshot and deadline.
  phase('inventory-open');
  await tx`
    DECLARE steam_review_coverage NO SCROLL CURSOR WITHOUT HOLD FOR
    WITH excluded AS MATERIALIZED (
      SELECT g.id FROM unnest(${legacySharedSteamKeys}::text[]) AS legacy(key)
      JOIN public.games g ON g.slug=split_part(legacy.key, ':', 1)
        AND g.steam_app_id=split_part(legacy.key, ':', 2)::integer
    ), inventory AS MATERIALIZED (
      SELECT id,steam_app_id,id NOT IN (SELECT id FROM excluded) AS eligible
      FROM public.games WHERE steam_app_id>0
    ), owners AS (
      SELECT *,count(*) FILTER (WHERE eligible) OVER (PARTITION BY steam_app_id) AS n
      FROM inventory
    ), claims AS (
      SELECT source_game_id,any_value(game_id) AS owner
      FROM public.game_sources WHERE source_name='steam'
      GROUP BY source_game_id HAVING count(*)=1
    )
    SELECT 'inventory' AS part, count(*)::int AS total, NULL::uuid[] AS rejected,
      count(*) FILTER (WHERE failures>0)::int AS failed,
      count(*) FILTER (WHERE attempted_at IS NULL OR attempted_at>now() OR attempted_at<now()-interval '45 days')::int AS unattended
      FROM inventory g LEFT JOIN public.steam_review_refresh_state s ON s.game_id=g.id
    UNION ALL
    SELECT 'ownership', count(*)::int,
      coalesce(array_agg(g.id) FILTER (WHERE NOT g.eligible OR g.n<>1 OR m.owner IS DISTINCT FROM g.id
        OR EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)), '{}'::uuid[]),
      NULL::int, NULL::int
      FROM owners g
      LEFT JOIN claims m ON m.source_game_id=g.steam_app_id::text`;
  phase('inventory');
  const [first] = await tx`FETCH NEXT FROM steam_review_coverage`;
  phase('ownership');
  const [second] = await tx`FETCH NEXT FROM steam_review_coverage`;
  phase('inventory-close');
  await tx`CLOSE steam_review_coverage`;
  // UNION ALL has no ordering contract. Validate both parts before using
  // either. Withdrawn owners count as rivals but never earn cache credit.
  const parts = [first, second];
  const {total,failed,unattended} = parts.find(row => row?.part === 'inventory') ?? {};
  const ownership = parts.find(row => row?.part === 'ownership');
  const rejected = ownership?.rejected;
  if (![total,failed,unattended].every(n => Number.isInteger(n) && n>=0 && n<=total) ||
      ownership?.total !== total || !Array.isArray(rejected) || rejected.length>total ||
      rejected.some(id => !id) || new Set(rejected).size !== rejected.length) {
    throw Error('Invalid Steam ownership observation');
  }
  const keys = ['cached','fresh72','fresh45','week'];
  const row = { total, unverified:rejected.length, failed, unattended,
    ...Object.fromEntries(keys.map(key => [key, 0])), oldest_hours: null };
  // Bound each aggregation without widening the transaction or retrying reads.
  for (const first of [0, 4, 8, 12]) {
    phase("excerpts-" + (first / 4 + 1));
    const lower = first.toString(16) + '0000000-0000-0000-0000-000000000000';
    const upper = (first+3).toString(16) + 'fffffff-ffff-ffff-ffff-ffffffffffff';
    const [part] = await tx`
    WITH cached AS (
      SELECT game_id, min(steam_app_id) AS lo, max(steam_app_id) AS hi,
        min(fetched_at) AS oldest, max(fetched_at) AS newest,
        bool_and(fetched_at IS NOT NULL AND steam_app_id IS NOT NULL) AS complete
      FROM public.steam_reviews WHERE game_id BETWEEN ${lower}::uuid AND ${upper}::uuid GROUP BY game_id
    ), observations AS (
      SELECT c.oldest AS observed
      FROM cached c JOIN public.games g ON g.id=c.game_id
      WHERE g.steam_app_id>0 AND g.id NOT IN (SELECT unnest(${rejected}::uuid[]))
        AND c.complete AND c.lo=g.steam_app_id AND c.hi=g.steam_app_id AND c.newest<=now()
    )
    SELECT count(observed)::int AS cached,
      count(*) FILTER (WHERE observed>=now()-interval '72 hours')::int AS fresh72,
      count(*) FILTER (WHERE observed>=now()-interval '45 days')::int AS fresh45,
      count(*) FILTER (WHERE observed>=now()-interval '7 days')::int AS week,
      ceil(extract(epoch FROM now()-min(observed))/3600)::int AS oldest_hours
    FROM observations`;
    for (const key of keys) row[key] += part[key];
    if (part.oldest_hours != null) row.oldest_hours = Math.max(row.oldest_hours ?? 0, part.oldest_hours);
  }
  if (row.cached>total-row.unverified) throw Error('Inconsistent Steam coverage observation');
  return { ...row, backlog: row.total-row.fresh45, missingOrInconsistent: row.total-row.cached,
    belowPace: row.week < Math.ceil(row.total * 7 / 45) };
}

// Review ownership and all four ranges of the cache need one consistent snapshot.
// Do not spend that transaction's budget on unrelated job and catalogue reads.
export async function inspectReviewSnapshot(sql, reportDeadline = () => {}) {
  let stage = 'begin';
  const started = performance.now();
  let entered = started;
  const phase = next => {
    stage = next;
    entered = performance.now();
  };
  try {
    return await sql.begin('isolation level repeatable read read only', async tx => {
      await tx`SELECT set_config('lock_timeout','250ms',true),
        set_config('statement_timeout','1200ms',true),
        set_config('transaction_timeout','4500ms',true)`;
      const result = await reviewCoverage(tx, phase);
      phase('commit');
      return result;
    });
  } catch (error) {
    // A transaction deadline closes the session, beyond savepoint recovery.
    if (error?.code !== '57014' && error?.code !== '25P04') throw error;
    // No provider or database messages, parameters, IDs or partial counts.
    const now = performance.now();
    reportDeadline({ stage, code: error.code, stageMs: Math.round(now - entered),
      elapsedMs: Math.round(now - started) });
    return null;
  }
}
