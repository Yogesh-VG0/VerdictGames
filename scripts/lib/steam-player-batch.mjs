import { isFreshSlot, parseUtcMinute, recoveryPlayerSlots } from "../../ops/maintenance-cron/slots.mjs";
import { legacySharedSteamKeys } from "../../src/lib/utils/steam-identity.mjs";

const PRIORITY_LIMIT = 12;
// This is the indexed candidate read bound. The selected Steam request
// budget stays at twelve priority and twenty-four rotating observations.
const PRIORITY_POOL_LIMIT = 72;
const ANCHOR_LIMIT = 6;
const PRIORITY_REFRESH_AGE_MS = 4 * 60 * 60 * 1000;
const ROTATION_LIMIT = 24;
const EMPTY_CURSOR = "00000000-0000-0000-0000-000000000000";

export function legacySteamRotationLimit({ playersOnly, eventName, recoveryWindow, recoverySlot, now = Date.now() }) {
  return playersOnly && eventName === "schedule" && isFreshSlot(recoverySlot, now) &&
    recoveryPlayerSlots(recoveryWindow).includes(parseUtcMinute(recoverySlot)) ? 12 : ROTATION_LIMIT;
}

export function observedSteamPlayers(payload) {
  const { result, player_count: count } = payload?.response ?? {};
  return result === 1 && Number.isInteger(count) && count >= 0 && count <= 2_147_483_647 ? count : null;
}

// One attempt per distinct AppID. Only fixed categories reach the receipt.
// A legitimate zero is an observation, unlike an unavailable player count.
export async function readPlayerObservation(url, request = fetch) {
  const signal = AbortSignal.timeout(8000);
  try {
    const res = await request(url, { signal });
    if (!res.ok) return { reason: res.status === 429 ? 'rateLimited'
      : res.status >= 500 ? 'upstream' : 'http' };
    const players = observedSteamPlayers(await res.json());
    return players === null ? { reason: 'invalidObservation' } : { players };
  } catch (error) {
    if (signal.aborted || error?.name === 'TimeoutError') return { reason: 'timeout' };
    return { reason: error instanceof SyntaxError ? 'invalidJson' : 'transport' };
  }
}

export function collectPlayerResults(batch, results, evidence) {
  const updates = [];
  for (const [index, result] of results.entries()) {
    const group = batch[index];
    evidence.requests++;
    if (result.reason) {
      evidence.failures[result.reason] = (evidence.failures[result.reason] ?? 0) + 1;
      evidence.missingRows += group.rows.length;
      continue;
    }
    evidence.observed++;
    for (const row of group.rows) {
      updates.push({ id: row.id, appId: group.appId, players: result.players });
    }
  }
  return updates;
}

export function selectSteamPriority(rows, now = Date.now(), { hourly = false } = {}) {
  const eligible = [];
  const appIds = new Set();
  for (const row of rows) {
    if (appIds.has(row.steam_app_id)) continue;
    appIds.add(row.steam_app_id);
    eligible.push(row);
  }
  const due = row => !hourly || isSteamObservationDue(row, now);
  const anchors = eligible.slice(0, ANCHOR_LIMIT).filter(due);
  const remaining = eligible.slice(ANCHOR_LIMIT).filter(due);
  const stale = remaining.map((row, rank) => ({ row, rank,
    observed: Date.parse(row.players_updated_at ?? '') || 0 }))
    .filter(({ observed }) => observed <= now - PRIORITY_REFRESH_AGE_MS)
    .sort((a, b) => a.observed - b.observed || a.rank - b.rank)
    .slice(0, PRIORITY_LIMIT - anchors.length)
    .map(({ row }) => row);
  const selected = new Set(stale.map(row => row.id));
  return [...anchors, ...stale, ...remaining.filter(row => !selected.has(row.id))].slice(0, PRIORITY_LIMIT);
}

export function isSteamObservationDue(row, now = Date.now()) {
  const observed = Date.parse(row.players_updated_at ?? "");
  const interval = (Number(row.current_players) >= 1000 ? 1.5 : 4) * 60 * 60 * 1000;
  return !Number.isFinite(observed) || observed > now || now - observed >= interval;
}

export function withSteamObservationWriter(sql, enabled, write) {
  if (!enabled) return write(sql);
  return sql.begin(async tx => {
    // Transaction poolers can reuse a backend with a different startup label.
    // Mark only the actual Steam write on the connection that runs its trigger.
    await tx`SELECT set_config('application_name', 'verdict-steam-observation-writer', true)`;
    return write(tx);
  });
}

// Exclude reviewed shadow editions first. An unreviewed collision or
// conflicting provider claim makes even the apparent primary ineligible.
// Recheck in the mutation statement after the external request completes.
function uncontestedSteamOwner(sql) {
  return sql`concat(g.slug, ':', g.steam_app_id) <> ALL(${legacySharedSteamKeys}::text[])
    AND NOT EXISTS (
      SELECT FROM public.games rival
      WHERE rival.steam_app_id = g.steam_app_id AND rival.id <> g.id
        AND concat(rival.slug, ':', rival.steam_app_id) <> ALL(${legacySharedSteamKeys}::text[])
    )
    AND NOT EXISTS (
      SELECT FROM public.game_sources claim
      WHERE claim.source_name = 'steam' AND claim.source_game_id = g.steam_app_id::text
        AND claim.game_id IS DISTINCT FROM g.id
    )`;
}

// Read once per scheduled batch. Do not infer an old schema from a failed
// query: errors and unexpected column types must abort before any write.
export async function steamSnapshotMode(sql) {
  const [row] = await sql`
    SELECT CASE
      WHEN count(*) FILTER (WHERE attname IN ('id','game_id','player_count','recorded_at')) <> 4 THEN 'invalid'
      WHEN count(*) FILTER (WHERE attname='steam_app_id') = 0 THEN 'current-only'
      WHEN bool_or(attname='steam_app_id' AND atttypid='bigint'::regtype) THEN 'identity'
      ELSE 'invalid'
    END AS mode
    FROM pg_catalog.pg_attribute
    WHERE attrelid='public.player_snapshots'::regclass AND attnum>0 AND NOT attisdropped`;
  if (!['current-only','identity'].includes(row?.mode)) throw Error('Unsupported Steam snapshot schema');
  return row.mode;
}

export async function applySteamObservations(sql, updates, timestamp, mode) {
  if (updates.length > PRIORITY_LIMIT + ROTATION_LIMIT || !Number.isFinite(Date.parse(timestamp))) {
    throw new RangeError("Invalid Steam observation batch.");
  }
  if (!updates.length) return [];
  const ids = new Set();
  for (const { id, appId, players } of updates) {
    if (!id || ids.has(id) || !Number.isSafeInteger(appId) || appId <= 0 ||
        !Number.isInteger(players) || players < 0 || players > 2_147_483_647) {
      throw new TypeError("Invalid Steam observation.");
    }
    ids.add(id);
  }
  const schema = mode ?? await steamSnapshotMode(sql);
  if (schema === 'current-only') {
    // Preserve direct observations before the protected migration. An
    // unbound historical sample is never evidence of same-app growth.
    return await sql`
      WITH incoming AS (
        SELECT id::uuid, app_id::bigint, count::integer FROM
          (VALUES ${sql(updates.map(({ id, appId, players }) => [id, appId, players]))}) AS batch(id, app_id, count)
      )
      UPDATE public.games AS g
      SET current_players = incoming.count, players_updated_at = ${timestamp}::timestamptz, momentum = 0
      FROM incoming
      WHERE g.id = incoming.id AND g.steam_app_id = incoming.app_id
        AND ${uncontestedSteamOwner(sql)}
        AND (g.players_updated_at IS NULL OR g.players_updated_at < ${timestamp}::timestamptz)
      RETURNING g.id, g.current_players
    `;
  }
  if (schema !== 'identity') throw Error('Unsupported Steam snapshot mode');
  return await sql`
    WITH incoming AS (
      SELECT id::uuid, app_id::bigint, count::integer FROM
        (VALUES ${sql(updates.map(({ id, appId, players }) => [id, appId, players]))}) AS batch(id, app_id, count)
    ), measured AS (
    UPDATE public.games AS g
    SET current_players = incoming.count,
        players_updated_at = ${timestamp}::timestamptz,
        momentum = CASE WHEN incoming.count > 0 THEN COALESCE((
          SELECT ROUND(LN((incoming.count::numeric + 1)) - LN((snap.player_count::numeric + 1)), 4)
          FROM public.player_snapshots AS snap
          WHERE snap.game_id = g.id AND snap.steam_app_id = incoming.app_id AND snap.player_count > 0
            AND snap.recorded_at >= ${timestamp}::timestamptz - interval '27 hours'
            AND snap.recorded_at <= ${timestamp}::timestamptz - interval '21 hours'
          -- Compare similar times of day even when maintenance slots drift.
          ORDER BY abs(extract(epoch from (snap.recorded_at - (${timestamp}::timestamptz - interval '24 hours')))),
                   snap.recorded_at DESC, snap.id LIMIT 1
        ), 0) ELSE 0 END
    FROM incoming
    WHERE g.id = incoming.id AND g.steam_app_id = incoming.app_id
      AND ${uncontestedSteamOwner(sql)}
      AND (g.players_updated_at IS NULL OR g.players_updated_at < ${timestamp}::timestamptz)
    RETURNING g.id, g.current_players, g.steam_app_id, g.players_updated_at
    ), recorded AS (
      INSERT INTO public.player_snapshots(game_id, steam_app_id, player_count, recorded_at)
      SELECT id, steam_app_id, current_players, players_updated_at FROM measured WHERE current_players > 0
    )
    SELECT id, current_players FROM measured
  `;
}

export async function readSteamPlayerBatch(sql, { playersOnly = false, now = Date.now() } = {}) {
  const priorityPool = await sql`
    SELECT id, title, steam_app_id, players_updated_at, current_players FROM public.games AS g
    WHERE steam_app_id > 0 AND ${uncontestedSteamOwner(sql)}
      AND (trending IS TRUE OR is_featured_manual IS TRUE OR current_players >= 1000)
    ORDER BY current_players DESC NULLS LAST, id
    LIMIT ${PRIORITY_POOL_LIMIT}
  `;
  // Keep the established Trending collection intact. Hourly work can reuse a
  // verified observation from either job until its activity interval elapses.
  const selected = selectSteamPriority(priorityPool, now);
  const due = row => !playersOnly || isSteamObservationDue(row, now);
  const priority = selected.filter(due);
  const [lastRun] = await sql`
    SELECT metadata->>'player_cursor' AS cursor FROM public.scheduler_runs
    WHERE job_name IN ('refresh-trending', 'refresh-player-counts') AND metadata ? 'player_cursor'
    ORDER BY started_at DESC LIMIT 1
  `;
  const cursor = lastRun?.cursor ?? EMPTY_CURSOR;
  const priorityIds = selected.map(row => row.id);
  const rotating = await sql`
    SELECT id, title, steam_app_id, players_updated_at, current_players FROM public.games AS g
    WHERE steam_app_id > 0 AND ${uncontestedSteamOwner(sql)} AND id > ${cursor}::uuid AND id <> ALL(${priorityIds}::uuid[])
    ORDER BY id LIMIT ${ROTATION_LIMIT}
  `;
  const remaining = ROTATION_LIMIT - rotating.length;
  const wrapped = remaining > 0 && cursor !== EMPTY_CURSOR ? await sql`
    SELECT id, title, steam_app_id, players_updated_at, current_players FROM public.games AS g
    WHERE steam_app_id > 0 AND ${uncontestedSteamOwner(sql)} AND id <= ${cursor}::uuid AND id <> ALL(${priorityIds}::uuid[])
    ORDER BY id LIMIT ${remaining}
  ` : [];
  const scannedRotation = [...rotating, ...wrapped];
  const dueRotation = scannedRotation.filter(due);
  return {
    rows: [...priority, ...dueRotation],
    deferred: selected.length - priority.length + scannedRotation.length - dueRotation.length,
    cursor: wrapped.at(-1)?.id ?? rotating.at(-1)?.id ?? cursor,
  };
}

export async function readLegacySteamPlayerBatch(sql, options = {}) {
  const limit = legacySteamRotationLimit(options);
  const now = options.now ?? Date.now();
  const hourly = options.playersOnly === true && limit === ROTATION_LIMIT;
  const priorityPool = hourly ? await sql`
    WITH eligible AS MATERIALIZED (
      SELECT id, title, steam_app_id, current_players, players_updated_at FROM public.games AS g
      WHERE steam_app_id > 0 AND is_adult IS NOT TRUE
        AND ${uncontestedSteamOwner(sql)}
        AND (trending = TRUE OR is_featured_manual = TRUE OR current_players >= 1000)
    ), anchors AS MATERIALIZED (
      SELECT * FROM eligible ORDER BY current_players DESC NULLS LAST, id LIMIT ${ANCHOR_LIMIT}
    ), oldest AS (
      SELECT * FROM eligible WHERE id NOT IN (SELECT id FROM anchors)
      ORDER BY players_updated_at ASC NULLS FIRST, id LIMIT ${PRIORITY_POOL_LIMIT}
    )
    SELECT * FROM (
      SELECT 0 AS cohort, * FROM anchors UNION ALL SELECT 1 AS cohort, * FROM oldest
    ) AS candidates
    ORDER BY cohort, CASE WHEN cohort = 0 THEN current_players END DESC NULLS LAST,
      CASE WHEN cohort = 1 THEN players_updated_at END ASC NULLS FIRST, id
  ` : await sql`
    SELECT id, title, steam_app_id, current_players, players_updated_at FROM public.games AS g
    WHERE steam_app_id > 0 AND ${uncontestedSteamOwner(sql)}
      AND (trending IS TRUE OR is_featured_manual IS TRUE OR current_players >= 1000)
    ORDER BY current_players DESC NULLS LAST, id
    LIMIT ${limit === ROTATION_LIMIT ? PRIORITY_POOL_LIMIT : PRIORITY_LIMIT}
  `;
  // The normal writer and adaptive writer share the priority rotation. Keep
  // the observed contender set and request count of a short recovery slot.
  const priority = limit === ROTATION_LIMIT ? selectSteamPriority(priorityPool, now, { hourly }) : priorityPool;
  const [lastRun] = await sql`
    SELECT metadata->>'player_cursor' AS cursor FROM public.scheduler_runs
    WHERE job_name IN ('refresh-trending', 'refresh-player-counts') AND metadata ? 'player_cursor'
    ORDER BY started_at DESC LIMIT 1
  `;
  const cursor = lastRun?.cursor ?? EMPTY_CURSOR;
  const priorityIds = priority.map(row => row.id);
  const scanLimit = hourly ? limit * 2 : limit;
  const rotating = await sql`
    SELECT id, title, steam_app_id, players_updated_at, current_players FROM public.games AS g
    WHERE steam_app_id > 0 AND ${uncontestedSteamOwner(sql)} AND id > ${cursor}::uuid AND id <> ALL(${priorityIds}::uuid[])
    ORDER BY id LIMIT ${scanLimit}
  `;
  const remaining = scanLimit - rotating.length;
  const wrapped = remaining > 0 && cursor !== EMPTY_CURSOR ? await sql`
    SELECT id, title, steam_app_id, players_updated_at, current_players FROM public.games AS g
    WHERE steam_app_id > 0 AND ${uncontestedSteamOwner(sql)} AND id <= ${cursor}::uuid AND id <> ALL(${priorityIds}::uuid[])
    ORDER BY id LIMIT ${remaining}
  ` : [];
  const dueRotation = [];
  const requestedAppIds = new Set(priority.map(row => row.steam_app_id));
  let nextCursor = cursor;
  let deferred = 0;
  for (const row of [...rotating, ...wrapped]) {
    nextCursor = row.id;
    if (hourly && (!isSteamObservationDue(row, now) || requestedAppIds.has(row.steam_app_id))) {
      deferred++;
      continue;
    }
    dueRotation.push(row);
    requestedAppIds.add(row.steam_app_id);
    if (dueRotation.length === limit) break;
  }
  return {
    rows: [...priority, ...dueRotation],
    ...(hourly && { deferred }),
    cursor: nextCursor,
  };
}
