import assert from 'node:assert/strict';
import { migrationDigest } from './reconcile-current-data.mjs';
import { isLegacySharedSteamListing, legacySharedSteamKeys } from '../../../src/lib/utils/steam-identity.mjs';

// Replay retained receipts because v1 could checkpoint a PostgreSQL timestamp
// that SQLite could not compare. Preserve v1 receipts as evidence.
const prefix = 'postgres-player-v2:';
const throughPrefix = 'postgres-player-v2;';
const maxBatch = 96;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const generation = /^[a-f0-9]{64}$/;
const revision = /^\d{1,19}$/;
const slot = rev => prefix + rev.padStart(19, '0');

export function certifiedPlayerVisibilityFence(certificate, state) {
  assert.ok(certificate.generation && certificate.generation === certificate.manifestSha256 &&
    certificate.epoch === state.epoch && certificate.pending === 0 && state.pending === 0,
  'Catalogue visibility certificate did not verify');
  return { generation: certificate.generation, epoch: certificate.epoch, pending: state.pending, denied: state.denied };
}

export async function readCommittedObservations(sql, after) {
  return readSourceRows(sql, tx => tx`source.revision>${after}::bigint`, maxBatch);
}

async function readSourceRows(sql, where, limit) {
  return sql.begin('read only', async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    return tx`SELECT revision::text,game_id::text,slug,app_id,
      to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS observed_at,
      to_char(captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS captured_at,players,current_mapping
      FROM catalogue_player_mirror.committed_observations AS source
      WHERE ${where(tx)} ORDER BY source.revision LIMIT ${limit}`;
  });
}

const baseTimestamp = "g.detail->>'players_updated_at'";
const identified = `SELECT item.value->>0 AS game_id,item.value->>1 AS slug,item.value->>2 AS app_id,
      item.value->>3 AS observation_id,item.value->>4 AS recorded_at,item.value->>5 AS player_count,
      item.value->>6 AS revision,
      ${baseTimestamp} AS base_at,g.detail->>'current_players' AS base_count,
      julianday(CASE WHEN substr(${baseTimestamp},-3) GLOB '[+-][0-9][0-9]'
        THEN (${baseTimestamp})||':00' ELSE ${baseTimestamp} END) AS base_julian
    FROM json_each(?) item
    JOIN game g ON g.id=item.value->>0 AND g.slug=item.value->>1
      AND CAST(g.detail->>'steam_app_id' AS INTEGER)=item.value->>2`;
const newerThanBase = 'base_at IS NULL OR julianday(recorded_at)>base_julian';
const mapped = `SELECT * FROM (${identified}) WHERE ${newerThanBase}`;
const headSql = "SELECT slot FROM hosted_player_slot WHERE slot>=? AND slot<? ORDER BY slot DESC LIMIT 1";
const classified = `WITH exact AS MATERIALIZED (${identified}),
  classified AS (
    SELECT m.revision,m.game_id,CASE
      WHEN m.base_at IS NOT NULL AND NOT (julianday(m.recorded_at)>m.base_julian) THEN
        CASE WHEN typeof(m.base_count)='integer' AND m.base_count>=0 AND
          (m.base_julian>julianday(m.recorded_at) OR m.base_count=m.player_count)
          THEN 'baseCovered' ELSE 'baseUnresolved' END
      WHEN julianday(p.recorded_at)>julianday(m.recorded_at) THEN 'newerOverlay'
      WHEN julianday(p.recorded_at)=julianday(m.recorded_at) AND p.player_count=m.player_count THEN 'overlayMatch'
      ELSE 'unverified'
    END AS disposition
    FROM exact m LEFT JOIN hosted_player_latest p ON p.game_id=m.game_id AND p.provider_app_id=m.app_id
  )`;
const replayable = new Set(['baseCovered', 'newerOverlay', 'overlayMatch']);
const deferred = new Set(['baseUnresolved', 'missingD1Identity', 'sourceMappingChanged', 'visibilityDenied', 'wrongSteamListing']);

export function validatedReplayPayload(row, now) {
  const { revision: rev, game_id: id, slug, app_id: app, observed_at: observed, players, current_mapping: current } = row;
  const time = Date.parse(observed);
  const received = Date.parse(row.captured_at);
  assert.ok(revision.test(rev) && uuid.test(id) && /^[a-z0-9_-]{1,200}$/.test(slug) &&
    Number.isSafeInteger(app) && app > 0 && Number.isFinite(time) && time <= now &&
    new Date(time).toISOString() === observed && Number.isSafeInteger(players) && players >= 0 &&
    received >= time && received <= now && typeof current === 'boolean', 'Invalid committed player observation');
  const key = migrationDigest({ purpose: 'postgres-mirrored-player', rev, id, app });
  const observation = `${key.slice(0,8)}-${key.slice(8,12)}-8${key.slice(13,16)}-8${key.slice(17,20)}-${key.slice(20,32)}`;
  return [id, slug, app, observation, observed, players, rev, row.captured_at];
}

const overlay = `ON CONFLICT(game_id) DO UPDATE SET provider_app_id=excluded.provider_app_id,
  observation_id=excluded.observation_id,recorded_at=excluded.recorded_at,player_count=excluded.player_count
  WHERE excluded.provider_app_id<>hosted_player_latest.provider_app_id OR
    julianday(excluded.recorded_at)>julianday(hosted_player_latest.recorded_at)`;

/** Older deferred revisions keep their original delivery proof and exact source input. */
export async function recoverDeferredPlayerObservations({ catalogue, sql, readVisibility, hold, clock = Date.now }) {
  const now = clock();
  const { results: due } = await catalogue.prepare(`SELECT q.revision,q.next_attempt_ms,q.attempts,EXISTS (
    SELECT 1 FROM hosted_player_slot s JOIN hosted_player_mirror_disposition d
      ON d.slot=s.slot AND d.observation_sha256=s.observation_sha256, json_each(d.revisions) item
    WHERE s.slot=q.slot AND item.value->>0=q.revision AND item.value->>1=q.reason AND item.value->>2 IS NULL
  ) AS original FROM (SELECT revision,slot,reason,next_attempt_ms,attempts
    FROM hosted_player_mirror_retry WHERE resolved IS NULL AND next_attempt_ms<=?
    ORDER BY next_attempt_ms, revision LIMIT 4) q`).bind(now).all();
  if (!due.length) return null;
  assert.ok(due.every(row => row.original === 1 && revision.test(row.revision) &&
    Number.isSafeInteger(row.attempts) && row.attempts >= 0),
    'Invalid player recovery queue');
  const revisions = due.map(row => row.revision);
  const [rows, fence] = await Promise.all([
    readSourceRows(sql, tx => tx`source.revision=ANY(${revisions}::bigint[])`, revisions.length),
    readVisibility(),
  ]);
  assert.ok(generation.test(fence?.generation ?? '') && fence.pending === 0 && Array.isArray(fence.denied),
    'Player recovery requires a settled visibility certificate');
  const denied = new Set(fence.denied);
  const available = new Map();
  for (const row of rows) {
    const replay = validatedReplayPayload(row, now);
    assert.ok(revisions.includes(row.revision), 'Unexpected player recovery source revision');
    if (row.current_mapping && !denied.has(row.game_id) && !isLegacySharedSteamListing(row.slug, row.app_id)) {
      available.set(row.revision, replay);
    }
  }
  const batchSha256 = migrationDigest({ purpose: 'player-mirror-recovery', fence, due, rows });
  const writes = due.length + available.size;
  const permit = await hold({ batchSha256, writes });
  if (!permit) return { outcome: 'player-mirror-recovery-deferred', due: due.length };
  assert.ok(permit.batchSha256 === batchSha256 && permit.rows === writes && clock() < permit.deadline, 'Invalid player recovery hold');
  assert.equal(migrationDigest(await readVisibility()), migrationDigest(fence), 'Player recovery visibility changed');
  assert.ok(clock() < permit.deadline, 'Player recovery hold expired');

  const statements = [];
  const pending = 'revision=? AND attempts=? AND resolved IS NULL';
  for (const item of due) {
    const replay = available.get(item.revision);
    const data = JSON.stringify(replay ? [replay] : []);
    if (replay) {
      statements.push(catalogue.prepare(`INSERT INTO hosted_player_latest (game_id,provider_app_id,observation_id,recorded_at,player_count)
        SELECT game_id,app_id,observation_id,recorded_at,player_count FROM (${mapped})
        WHERE EXISTS (SELECT 1 FROM hosted_player_mirror_retry WHERE ${pending}) ${overlay}`)
        .bind(data, item.revision, item.attempts));
    }
    const deferUntil = now + Math.min(24, 4 * 2 ** Math.min(item.attempts, 3)) * 3_600_000;
    statements.push(catalogue.prepare(`${classified}, verdict AS (
      SELECT disposition FROM classified WHERE disposition IN ('baseCovered','newerOverlay','overlayMatch')
    ) UPDATE hosted_player_mirror_retry SET resolved=(SELECT disposition FROM verdict),
      replay=CASE WHEN EXISTS (SELECT 1 FROM verdict) THEN ? END,
      attempts=attempts+1,next_attempt_ms=? WHERE ${pending}`)
      .bind(data, replay ? JSON.stringify(replay) : null, deferUntil, item.revision, item.attempts));
  }
  let metered = null;
  try {
    const results = await catalogue.batch(statements);
    metered = results.reduce((total, response) => total + response.meta.rows_written, 0);
  } catch {
    // A lost response is resolved using the bounded exact attempt readback.
  }
  const { results: outcomes } = await catalogue.prepare(`SELECT revision,attempts,resolved,replay
    FROM hosted_player_mirror_retry WHERE revision IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(revisions)).all();
  assert.ok(outcomes.length === due.length && (metered === null || metered <= writes), 'Player recovery readback differs');
  const attempts = new Map(due.map(row => [row.revision, row.attempts]));
  for (const result of outcomes) {
    assert.equal(result.attempts, attempts.get(result.revision) + 1, 'The exact player recovery attempt did not persist');
    if (result.resolved) {
      assert.ok(replayable.has(result.resolved), 'Invalid player recovery disposition');
      assert.deepEqual(JSON.parse(result.replay), available.get(result.revision), 'Player recovery replay differs from the exact source receipt');
    }
  }
  assert.equal(migrationDigest(await readVisibility()), migrationDigest(fence), 'Player recovery visibility changed after write');
  return { outcome: 'player-mirror-recovery-reconciled', attempted: due.length,
    resolved: outcomes.filter(row => row.resolved).length, rowsWritten: metered };
}

const wrongIdentities = JSON.stringify(legacySharedSteamKeys.map(key => {
  const [slug, app] = key.split(':');
  return [slug, Number(app)];
}));

/** Remove only the latest derived value. Delivery receipts and source history remain intact. */
export async function retireMismatchedPlayerOverlays({ catalogue, readVisibility, hold, clock = Date.now }) {
  const { results } = await catalogue.prepare(`SELECT g.id,g.slug,p.provider_app_id,p.observation_id
    FROM json_each(?) bad JOIN game g ON g.slug=bad.value->>0
    JOIN hosted_player_latest p ON p.game_id=g.id AND p.provider_app_id=bad.value->>1
    ORDER BY g.id`).bind(wrongIdentities).all();
  if (!results.length) return null;
  assert.ok(results.length <= legacySharedSteamKeys.length && results.every(row =>
    uuid.test(row.id) && uuid.test(row.observation_id) &&
    isLegacySharedSteamListing(row.slug, row.provider_app_id)), 'Invalid mismatched player overlay evidence');
  const fence = await readVisibility();
  assert.ok(generation.test(fence?.generation ?? '') && fence.pending === 0, 'Overlay cleanup requires a settled certificate');
  const batchSha256 = migrationDigest({ purpose: 'retire-mismatched-player-overlays', fence, results });
  const permit = await hold({ batchSha256, writes: results.length });
  if (!permit) return { outcome: 'player-overlay-cleanup-deferred', candidates: results.length };
  assert.ok(permit.batchSha256 === batchSha256 && permit.rows === results.length &&
    clock() < permit.deadline, 'Invalid mismatched-overlay write hold');
  assert.equal(migrationDigest(await readVisibility()), migrationDigest(fence), 'Overlay cleanup visibility changed');
  assert.ok(clock() < permit.deadline, 'Overlay cleanup write hold expired');
  const targets = JSON.stringify(results.map(row => [row.id, row.slug, row.provider_app_id, row.observation_id]));
  const exact = `SELECT p.game_id,p.provider_app_id,p.observation_id
    FROM json_each(?) item JOIN game g ON g.id=item.value->>0 AND g.slug=item.value->>1
    JOIN hosted_player_latest p ON p.game_id=g.id AND p.provider_app_id=item.value->>2 AND p.observation_id=item.value->>3`;
  let written = null;
  let acknowledged = false;
  try {
    const deleted = await catalogue.prepare(`DELETE FROM hosted_player_latest
      WHERE (game_id,provider_app_id,observation_id) IN (${exact}) RETURNING game_id`).bind(targets).all();
    written = deleted.meta.rows_written;
    acknowledged = true;
  } catch {
    // A response can be lost after the exact removal commits. Read back the targeted rows.
  }
  assert.ok(!acknowledged || Number.isSafeInteger(written) && written >= 0 && written <= results.length,
    'Unexpected overlay cleanup write count');
  assert.equal((await catalogue.prepare(exact).bind(targets).all()).results.length, 0,
    'Mismatched overlay cleanup did not converge');
  assert.equal(migrationDigest(await readVisibility()), migrationDigest(fence), 'Overlay cleanup visibility changed after write');
  return { outcome: 'player-overlay-cleanup-verified', candidates: results.length, rowsWritten: written };
}

export async function mirrorPlayerObservations({ catalogue, readSource, readVisibility, hold, recordDispositions = false,
  recordRecovery = false, clock = Date.now }) {
  assert.ok(!recordRecovery || recordDispositions, 'Deferred player recovery requires durable dispositions');
  const [head, fence] = await Promise.all([
    catalogue.prepare(headSql).bind(prefix, throughPrefix).first(), readVisibility(),
  ]);
  assert.ok(generation.test(fence?.generation ?? '') && fence.pending === 0 && Array.isArray(fence.denied),
    'Player mirror requires an active visibility certificate');
  const after = head ? head.slot.slice(prefix.length) : '0';
  assert.match(after, revision, 'Invalid player mirror checkpoint');
  const rows = await readSource(after);
  assert.ok(Array.isArray(rows) && rows.length <= maxBatch, 'Player mirror exceeded its source read bound');
  if (!rows.length) return { outcome: 'player-mirror-current' };
  let last = BigInt(after);
  const payload = [];
  const counts = new Map();
  const captured = [];
  const exclusions = [];
  const denied = new Set(fence.denied);
  const withheld = { sourceMappingChanged: 0, visibilityDenied: 0, wrongSteamListing: 0 };
  for (const row of rows) {
    const { revision: rev, game_id: id, slug, app_id: app, observed_at: observed, players, current_mapping: current } = row;
    const replay = validatedReplayPayload(row, clock());
    assert.ok(BigInt(rev) > last, 'Invalid committed player observation');
    last = BigInt(rev);
    const exclusion = !current ? 'sourceMappingChanged' : denied.has(id) ? 'visibilityDenied'
      : isLegacySharedSteamListing(slug, app) ? 'wrongSteamListing' : null;
    if (exclusion) {
      withheld[exclusion]++;
      exclusions.push([rev, exclusion]);
      continue;
    }
    const identity = JSON.stringify([id, app, observed]);
    assert.ok(!counts.has(identity) || counts.get(identity) === players, 'Conflicting source counts for one observation');
    counts.set(identity, players);
    captured.push(Date.parse(row.captured_at));
    payload.push(replay);
  }
  const expected = slot(last.toString());
  const data = JSON.stringify(payload);
  const digest = migrationDigest({ lane: prefix, fence, rows, after,
    ...(recordDispositions && { dispositionFormat: 1 }), ...(recordRecovery && { recoveryFormat: 1 }) });
  const saves = () => catalogue.prepare('SELECT generation,observation_sha256,observations FROM hosted_player_slot WHERE slot=?')
    .bind(expected).first();
  const capacity = payload.length + 1 + Number(recordDispositions) + (recordRecovery ? payload.length : 0);
  const permit = await hold({ batchSha256: digest, writes: capacity });
  if (!permit) return { outcome: 'player-mirror-awaits-write-budget', checkpoint: after, inspected: rows.length };
  assert.ok(permit.rows === capacity && permit.batchSha256 === digest && clock() < permit.deadline,
    'Player mirror received an invalid write hold');
  assert.equal(migrationDigest(await readVisibility()), migrationDigest(fence), 'Player mirror visibility changed before write');
  assert.ok(clock() < permit.deadline, 'Player mirror write hold expired');
  const checkpoint = catalogue.prepare(`WITH identified AS MATERIALIZED (${identified}),
    eligible AS (SELECT * FROM identified WHERE ${newerThanBase})
    SELECT CASE WHEN
    (SELECT slot FROM hosted_player_slot WHERE slot>=? AND slot<? ORDER BY slot DESC LIMIT 1) IS ?
    AND NOT EXISTS (SELECT 1 FROM identified WHERE base_at IS NOT NULL AND base_julian IS NULL)
    AND NOT EXISTS (SELECT 1 FROM eligible m JOIN hosted_player_latest p ON p.game_id=m.game_id AND p.provider_app_id=m.app_id
      WHERE julianday(p.recorded_at) IS NULL OR
        (julianday(p.recorded_at)=julianday(m.recorded_at) AND p.player_count<>m.player_count))
    THEN 1 ELSE json('[') END AS ready`).bind(data, prefix, throughPrefix, head?.slot ?? null);
  const updates = catalogue.prepare(`INSERT INTO hosted_player_latest(game_id,provider_app_id,observation_id,recorded_at,player_count)
    SELECT game_id, app_id, observation_id, recorded_at, player_count FROM (${mapped}) WHERE true ORDER BY recorded_at
    ${overlay}`).bind(data);
  const record = catalogue.prepare('INSERT INTO hosted_player_slot(slot,cutoff_ms,generation,observation_sha256,observations) VALUES (?,?,?,?,?)')
    .bind(expected, clock(), fence.generation, digest, rows.length);
  const statements = [checkpoint, updates, record];
  if (recordDispositions) {
    statements.push(catalogue.prepare(`${classified}, decisions AS (
      SELECT item.value->>6 AS revision, COALESCE(c.disposition,'missingD1Identity') AS disposition,
        CASE WHEN c.disposition IN ('baseCovered','newerOverlay','overlayMatch') THEN item.value END AS replay
      FROM json_each(?) item LEFT JOIN classified c ON c.revision=item.value->>6
      UNION ALL SELECT value->>0, value->>1, NULL FROM json_each(?)
    ) INSERT INTO hosted_player_mirror_disposition(slot,observation_sha256,revisions)
      SELECT ?,?,CASE WHEN count(*)=? AND count(CASE WHEN disposition='unverified' THEN 1 END)=0
        THEN json_group_array(json_array(revision,disposition,json(replay)) ORDER BY CAST(revision AS INTEGER)) ELSE NULL END
      FROM decisions`).bind(data, data, JSON.stringify(exclusions), expected, digest, rows.length));
  }
  if (recordRecovery) {
    statements.push(catalogue.prepare(`INSERT INTO hosted_player_mirror_retry(revision,slot,reason)
      SELECT item.value->>0, receipt.slot, item.value->>1
      FROM hosted_player_mirror_disposition receipt, json_each(receipt.revisions) item
      WHERE receipt.slot=? AND receipt.observation_sha256=? AND item.value->>1 IN ('missingD1Identity','baseUnresolved')`)
      .bind(expected, digest));
  }
  let metered = null;
  try {
    const results = await catalogue.batch(statements);
    metered = results.reduce((total, value) => total + value.meta.rows_written, 0);
  } catch {
    // A lost acknowledgement is accepted only with the exact durable receipt.
  }
  const stored = await saves();
  assert.ok(stored?.generation === fence.generation && stored.observation_sha256 === digest &&
    stored.observations === rows.length && (metered === null || metered <= capacity), 'Player mirror batch did not persist exactly');
  if (recordDispositions) {
    const evidence = await catalogue.prepare(`SELECT observation_sha256,revisions FROM hosted_player_mirror_disposition WHERE slot=?`)
      .bind(expected).first();
    assert.equal(evidence?.observation_sha256, digest, 'Player mirror disposition receipt did not persist');
    const decisions = JSON.parse(evidence.revisions);
    assert.deepEqual(decisions.map(([rev]) => rev), rows.map(row => row.revision),
      'Player mirror disposition receipt does not match exact source revisions');
    const replayPayloads = new Map(payload.map(row => [row[6], row]));
    for (const [rev, disposition, replay] of decisions) {
      assert.ok(replayable.has(disposition) || deferred.has(disposition), 'Invalid durable player disposition');
      if (replayable.has(disposition)) assert.deepEqual(replay, replayPayloads.get(rev), 'Invalid durable player replay input');
      else assert.equal(replay, null, 'Excluded player receipt must not contain a replay input');
    }
    if (recordRecovery) {
      const requiresRetry = decisions.filter(([, decision]) => decision === 'missingD1Identity' || decision === 'baseUnresolved');
      const { results } = await catalogue.prepare(`SELECT revision,reason FROM hosted_player_mirror_retry
        WHERE revision IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(requiresRetry.map(([rev]) => rev))).all();
      const reasons = new Map(results.map(row => [row.revision, row.reason]));
      assert.ok(results.length === requiresRetry.length && requiresRetry.every(([rev, reason]) => reasons.get(rev) === reason),
        'The durable player retry queue did not match the exact deferred revisions');
    }
  }
  assert.equal(migrationDigest(await readVisibility()), migrationDigest(fence), 'Player mirror visibility changed after write');
  const publicRows = await catalogue.prepare(`${classified}
    SELECT count(*) AS identified,
      count(DISTINCT CASE WHEN disposition IN ('newerOverlay','overlayMatch') THEN game_id END) AS games,
      count(CASE WHEN disposition='overlayMatch' THEN 1 END) AS overlay_match,
      count(CASE WHEN disposition='newerOverlay' THEN 1 END) AS newer_overlay,
      count(CASE WHEN disposition='baseCovered' THEN 1 END) AS base_covered,
      count(CASE WHEN disposition='baseUnresolved' THEN 1 END) AS base_unresolved,
      count(CASE WHEN disposition='unverified' THEN 1 END) AS unverified
    FROM classified`).bind(data).first();
  assert.ok(publicRows && publicRows.unverified === 0 && publicRows.identified <= payload.length,
    'Player mirror public projection readback differs');
  const dispositions = { ...withheld, missingD1Identity: payload.length - publicRows.identified,
    baseCovered: publicRows.base_covered, baseUnresolved: publicRows.base_unresolved,
    newerOverlay: publicRows.newer_overlay, overlayMatch: publicRows.overlay_match };
  assert.equal(Object.values(dispositions).reduce((total, count) => total + count, 0), rows.length,
    'Player mirror receipt dispositions do not cover the batch');
  const publicMatches = dispositions.overlayMatch + dispositions.newerOverlay;
  return { outcome: 'player-mirror-reconciled', checkpoint: last.toString(), inspected: rows.length,
    mappingCandidates: payload.length, eligibleObservations: publicMatches, eligibleGames: publicRows.games,
    publicMatches, dispositions, receiptDigest: digest, rowsWritten: metered,
    ...(recordDispositions && { durableDispositions: true }),
    oldestCaptureLagMs: captured.length ? clock() - Math.min(...captured) : null };
}
