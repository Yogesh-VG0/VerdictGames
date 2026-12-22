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
export async function reviewCoverage(tx) {
  // Read the two disjoint halves of the coverage index under separate
  // statement budgets, using one repeatable-read snapshot. Never combine
  // observations from different clocks or commit a partial denominator.
  const keys = ['total','cached','unverified','fresh72','fresh45','week','failed','unattended'];
  const row = { ...Object.fromEntries(keys.map(key => [key, 0])), oldest_hours: null };
  for (const first of [0, 8]) {
    const lower = first + '0000000-0000-0000-0000-000000000000';
    const upper = (first+7).toString(16) + 'fffffff-ffff-ffff-ffff-ffffffffffff';
    const [part] = await tx`
    WITH cached AS (
      SELECT game_id, min(steam_app_id) AS lo, max(steam_app_id) AS hi,
        min(fetched_at) AS oldest, max(fetched_at) AS newest,
        bool_and(fetched_at IS NOT NULL AND steam_app_id IS NOT NULL) AS complete
      FROM public.steam_reviews WHERE game_id BETWEEN ${lower}::uuid AND ${upper}::uuid GROUP BY game_id
    ), excluded AS MATERIALIZED (
      SELECT g.id FROM unnest(${legacySharedSteamKeys}::text[]) AS legacy(key)
      JOIN public.games g ON g.slug=split_part(legacy.key, ':', 1)
        AND g.steam_app_id=split_part(legacy.key, ':', 2)::integer
    ), inventory AS MATERIALIZED (
      SELECT id,steam_app_id,id NOT IN (SELECT id FROM excluded) AS eligible
      FROM public.games WHERE steam_app_id>0
    ), owners AS MATERIALIZED (
      SELECT *,count(*) FILTER (WHERE eligible) OVER (PARTITION BY steam_app_id) AS n
      FROM inventory
    ), claims AS MATERIALIZED (
      SELECT source_game_id,min(game_id::text) AS owner
      FROM public.game_sources WHERE source_name='steam'
      GROUP BY source_game_id HAVING count(*)=1
    -- Evaluate identity and payload eligibility once per game, shared
    -- by the age buckets and the oldest-observation aggregate.
    ), observations AS MATERIALIZED (
      SELECT s.failures, s.attempted_at,
        g.eligible AND g.n=1 AND m.owner IS NOT NULL AS verified,
        CASE WHEN g.eligible AND g.n=1 AND m.owner IS NOT NULL
          AND c.complete AND c.lo=g.steam_app_id AND c.hi=g.steam_app_id AND c.newest<=now()
          THEN c.oldest END AS observed
      FROM owners g LEFT JOIN cached c ON c.game_id=g.id
      LEFT JOIN claims m ON m.source_game_id=g.steam_app_id::text AND m.owner=g.id::text
      LEFT JOIN public.steam_review_refresh_state s ON s.game_id=g.id
      -- A shared Steam ID may have owners on opposite sides of the split.
      WHERE g.id BETWEEN ${lower}::uuid AND ${upper}::uuid
    )
    SELECT count(*)::int AS total, count(observed)::int AS cached,
      count(*) FILTER (WHERE NOT verified)::int AS unverified,
      count(*) FILTER (WHERE observed>=now()-interval '72 hours')::int AS fresh72,
      count(*) FILTER (WHERE observed>=now()-interval '45 days')::int AS fresh45,
      count(*) FILTER (WHERE observed>=now()-interval '7 days')::int AS week,
      count(*) FILTER (WHERE failures>0)::int AS failed,
      count(*) FILTER (WHERE attempted_at IS NULL OR attempted_at>now() OR attempted_at<now()-interval '45 days')::int AS unattended,
      ceil(extract(epoch FROM now()-min(observed))/3600)::int AS oldest_hours
    FROM observations`;
    for (const key of keys) row[key] += part[key];
    if (part.oldest_hours != null) row.oldest_hours = Math.max(row.oldest_hours ?? 0, part.oldest_hours);
  }
  return { ...row, backlog: row.total-row.fresh45, missingOrInconsistent: row.total-row.cached,
    belowPace: row.week < Math.ceil(row.total * 7 / 45) };
}

// Keep the completed job and enrichment observations when this independent
// check is cancelled. The caller must fail monitoring on missing evidence.
export async function inspectReviewCoverage(tx) {
  try {
    return await tx.savepoint(reviewCoverage);
  } catch (error) {
    if (error?.code !== '57014') throw error;
    return null;
  }
}
