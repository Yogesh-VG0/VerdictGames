import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { publicationSignature } from './hosted-publication.mjs';
import { validatedReplayPayload } from './mirror-player-observations.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';

const lane = 'postgres-player-v2:';
const checkpoint = /^postgres-player-v2:\d{19}$/;
const hash = /^[a-f0-9]{64}$/;
const week = 7 * 86_400_000;
const replayable = new Set(['baseCovered', 'newerOverlay', 'overlayMatch']);
const deferred = new Set(['baseUnresolved', 'missingD1Identity', 'sourceMappingChanged', 'visibilityDenied', 'wrongSteamListing']);

export function verifyPlayerArchiveProof(envelope, key, config, now = Date.now()) {
  assert.ok(typeof envelope?.body === 'string' && Buffer.byteLength(envelope.body) <= 4096 && hash.test(envelope.signature ?? '') &&
    timingSafeEqual(Buffer.from(envelope.signature, 'hex'), Buffer.from(publicationSignature(envelope.body, key), 'hex')),
  'The independently verified player recovery checkpoint is required');
  const proof = JSON.parse(envelope.body);
  const receipt = proof.recovery;
  const point = Date.parse(receipt?.recoveryPoint);
  const restored = Date.parse(receipt?.restoredAt);
  const downloaded = Date.parse(receipt?.downloadedAt);
  assert.ok(proof.kind === 'verdictgames-player-mirror-archive-v1' && proof.databaseId === config.catalogueDatabaseId &&
    receipt?.kind === 'verdict-recovery-verified-v1' && receipt.project === config.sourceProjectRef &&
    hash.test(receipt.archiveSha256 ?? '') && receipt.downloadedSha256 === receipt.archiveSha256 &&
    hash.test(receipt.restoreSha256 ?? '') && /^[A-Za-z0-9_-]{10,}$/.test(receipt.driveFileId ?? '') &&
    point <= restored && point <= downloaded && Math.max(restored, downloaded) <= now &&
    checkpoint.test(proof.slot ?? '') && hash.test(proof.receiptSha256 ?? '') &&
    /^[1-9]\d{0,18}$/.test(proof.archivedThroughRevision ?? '') &&
    BigInt(proof.slot.slice(lane.length)) <= BigInt(proof.archivedThroughRevision),
  'The archive must bind the exact restored source and D1 checkpoint');
  return proof;
}

export async function verifyArchivedMirrorCheckpoint(catalogue, proof) {
  const archived = await catalogue.prepare(`SELECT s.cutoff_ms,d.observation_sha256
    FROM hosted_player_slot s JOIN hosted_player_mirror_disposition d
      ON d.slot=s.slot AND d.observation_sha256=s.observation_sha256 WHERE s.slot=?`).bind(proof.slot).first();
  assert.ok(archived?.observation_sha256 === proof.receiptSha256 &&
    archived.cutoff_ms <= Date.parse(proof.recovery.recoveryPoint), 'The archived checkpoint changed or lies after the recovery point');
}

export async function pruneAcknowledgedPlayerReceipts({ catalogue, proof, hold, prune, clock = Date.now }) {
  const now = clock();
  await verifyArchivedMirrorCheckpoint(catalogue, proof);
  const cursor = await catalogue.prepare('SELECT last_slot FROM hosted_player_mirror_retention WHERE id=1').bind().first();
  const after = cursor?.last_slot ?? lane;
  const due = await catalogue.prepare(`SELECT s.slot,s.cutoff_ms,s.observations,d.observation_sha256,d.revisions
    FROM hosted_player_slot s JOIN hosted_player_mirror_disposition d
      ON d.slot=s.slot AND d.observation_sha256=s.observation_sha256
    WHERE s.slot>? AND s.slot<=? ORDER BY s.slot LIMIT 1`).bind(after, proof.slot).first();
  if (!due || due.cutoff_ms > now - week) return null;
  assert.ok(checkpoint.test(due.slot) && hash.test(due.observation_sha256) && Number.isSafeInteger(due.cutoff_ms) &&
    Number.isSafeInteger(due.observations) && due.observations >= 1 && due.observations <= 96,
  'Invalid durable player receipt');
  const decisions = JSON.parse(due.revisions);
  assert.equal(decisions.length, due.observations, 'Player receipt coverage changed');
  const replays = [];
  let last = BigInt(after.slice(lane.length) || '0');
  for (const [rev, disposition, replay] of decisions) {
    assert.ok(/^[1-9]\d{0,18}$/.test(rev) && BigInt(rev) > last &&
      (replayable.has(disposition) || deferred.has(disposition)), 'Invalid player receipt disposition');
    last = BigInt(rev);
    if (!replayable.has(disposition)) {
      assert.equal(replay, null, 'A deferred player receipt cannot authorize pruning');
      continue;
    }
    assert.ok(Array.isArray(replay) && replay.length === 8 && replay[6] === rev, 'Player receipt replay is incomplete');
    const [game_id, slug, app_id, , observed_at, players, revision, captured_at] = replay;
    assert.deepEqual(replay, validatedReplayPayload({ game_id, slug, app_id, observed_at, players, revision, captured_at,
      current_mapping: true }, now), 'Player receipt replay differs from its original observation identity');
    replays.push(replay);
  }
  assert.equal(last, BigInt(due.slot.slice(lane.length)), 'Player receipt does not end at its exact checkpoint');

  const batchSha256 = migrationDigest({ purpose: 'player-mirror-retention', due: due.slot, after,
    disposition: due.observation_sha256, archive: proof.recovery.archiveSha256 });
  const permit = await hold({ batchSha256, writes: 1 });
  if (!permit) return { outcome: 'player-mirror-retention-deferred' };
  assert.ok(permit.batchSha256 === batchSha256 && permit.rows === 1 && clock() < permit.deadline, 'Invalid player retention hold');
  const deleted = replays.length ? await prune(replays, proof.archivedThroughRevision, proof.recovery.recoveryPoint) : 0;
  assert.ok(Number.isSafeInteger(deleted) && deleted >= 0 && deleted <= replays.length, 'Player retention source acknowledgement differs');
  assert.ok(clock() < permit.deadline, 'Player retention hold expired before acknowledgement');
  const archive = proof.recovery.archiveSha256;
  const record = () => catalogue.prepare('SELECT last_slot,disposition_sha256,archive_sha256 FROM hosted_player_mirror_retention WHERE id=1')
    .bind().first();
  try {
    await catalogue.prepare(`INSERT INTO hosted_player_mirror_retention(id,last_slot,disposition_sha256,archive_sha256)
      SELECT 1,?,?,? WHERE ? IS NULL OR EXISTS(SELECT 1 FROM hosted_player_mirror_retention WHERE id=1 AND last_slot=?)
      ON CONFLICT(id) DO UPDATE SET last_slot=excluded.last_slot,disposition_sha256=excluded.disposition_sha256,
      archive_sha256=excluded.archive_sha256 WHERE last_slot=?`)
      .bind(due.slot, due.observation_sha256, archive, cursor?.last_slot ?? null, cursor?.last_slot ?? null,
        cursor?.last_slot ?? null).all();
  } catch {
    // The exact durable acknowledgement resolves a lost D1 response.
  }
  const acknowledged = await record();
  assert.ok(acknowledged?.last_slot === due.slot && acknowledged.disposition_sha256 === due.observation_sha256 &&
    acknowledged.archive_sha256 === archive, 'The player retention acknowledgement did not persist exactly');
  return { outcome: 'player-mirror-retention-acknowledged', checkpoint: due.slot, eligible: replays.length, deleted };
}
