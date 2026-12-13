import assert from 'node:assert/strict';
import { matchesCertificate } from './hosted-publication.mjs';
import { publicationEventsAvailable, unrecoveredPublicationClaim } from './publication-transition-journal.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { readScopedSteamIndexProof } from './scoped-steam-indexes.mjs';

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export async function verifySteamPublicationIncumbent(cloud, control, active) {
  const [deployment, ledger, events] = await Promise.all([
    cloud.readDeployment(), cloud.readLedger(), publicationEventsAvailable(control),
  ]);
  const failure = 'The live Steam publication predecessor requires its acknowledged signed receipt';
  assert.ok(deployment === active.workerVersion && matchesCertificate(ledger, active), failure);
  const claim = await control.prepare(`SELECT 1 FROM hosted_publication_transition
    WHERE predecessor=? AND accepted_utc IS NULL
    AND EXISTS (${unrecoveredPublicationClaim(events)})`, 16)
    .bind(active.workerVersion, active.workerVersion).first();
  assert.ok(!claim, failure);

  // Older hosted journals only index the predecessor. Materialize each primary
  // key slice before applying the target/receipt predicates to bound scanned rows.
  let cursor = '';
  for (let page = 0; page < 32; page++) {
    const slice = await control.prepare(`WITH batch AS MATERIALIZED (
      SELECT predecessor,target,accepted_utc,receipt
      FROM hosted_publication_transition WHERE predecessor>? ORDER BY predecessor LIMIT 32
    )
    SELECT count(*) AS scanned,max(predecessor) AS cursor,max(CASE
      WHEN target=? AND accepted_utc IS NOT NULL AND receipt->>'$.workerVersion'=?
        AND receipt->>'$.generation'=? AND receipt->>'$.outcome' IN ('accepted','reconciled')
      THEN 1 ELSE 0 END) AS matched FROM batch`, 64)
      .bind(cursor, active.workerVersion, active.workerVersion, active.generation).first();
    if (slice?.matched === 1) return;
    if (slice?.scanned !== 32 || !(slice.cursor > cursor)) break;
    cursor = slice.cursor;
  }
  assert.fail(failure);
}

/** Recovery can replace the serving version while preserving the corrected projection and bytes. */
export function verifySteamRecoveryPair(successor, recovery) {
  const forward = successor.plan?.manifest;
  const fallback = recovery.plan?.manifest;
  const original = forward?.steamScoreCorrection;
  const replacement = fallback?.steamScoreCorrection;
  assert.ok(successor.kind === 'generation' && recovery.kind === 'generation' &&
    !successor.withdrawal && !recovery.withdrawal && original?.purpose === 'successor' &&
    replacement?.purpose === 'recovery' && sha.test(original.planSha256) && replacement.planSha256 === original.planSha256 &&
    uuid.test(original.actorId ?? '') && replacement.actorId === original.actorId &&
    Array.isArray(original.gameIds) && original.gameIds.length > 0 && original.gameIds.length <= 5 &&
    original.gameIds.every(id => uuid.test(id)) &&
    JSON.stringify(original.gameIds) === JSON.stringify([...new Set(original.gameIds)].sort()) &&
    JSON.stringify(replacement.gameIds) === JSON.stringify(original.gameIds) &&
    recovery.plan.expectedActive === successor.successor.generation &&
    recovery.successor.generation !== successor.successor.generation,
  'Steam recovery must be linked to the exact signed successor and reviewed Steam batch');
  assert.deepEqual(recovery.active, successor.successor, 'The Steam recovery predecessor changed');
  if (original.indexesSha256 !== undefined || replacement.indexesSha256 !== undefined) {
    const a = readScopedSteamIndexProof(successor);
    const b = readScopedSteamIndexProof(recovery);
    assert.ok(a && b && a.digest === b.digest && original.predecessorProjectionSha256 === replacement.predecessorProjectionSha256,
      'Steam recovery changed the exact reviewed serving indexes');
  }
  if (original.bundleSha256 !== undefined || replacement.bundleSha256 !== undefined) {
    assert.ok(sha.test(original.bundleSha256 ?? '') && replacement.bundleSha256 === original.bundleSha256,
      'Steam recovery changed the reviewed Worker bundle');
  }
  assert.deepEqual([...recovery.denied].sort(), [...successor.denied].sort(), 'Steam recovery changed the deny set');
  assert.equal(recovery.successor.epoch, successor.successor.epoch, 'Steam recovery changed the visibility epoch');
  for (const field of ['assetSha256', 'sitemapSha256', 'projectionSha256', 'sourceControlsSha256', 'routingVersion']) {
    assert.equal(recovery.successor[field], successor.successor[field], 'Steam recovery changed the corrected release');
  }
  assert.ok(sha.test(forward.visibleIdentitySha256 ?? '') && sha.test(forward.artifacts?.d1 ?? '') &&
    fallback.visibleIdentitySha256 === forward.visibleIdentitySha256 && fallback.artifacts?.d1 === forward.artifacts.d1,
  'Steam recovery changed the corrected D1 projection receipt');
}

export function expiredSteamUploadPredecessor(successor, recovery, active, now) {
  verifySteamRecoveryPair(successor, recovery);
  assert.ok(Number.isSafeInteger(now) && Number.isSafeInteger(successor.until) &&
    Number.isSafeInteger(recovery.until) && now >= Math.max(successor.until, recovery.until),
  'The Steam package still owns its approved upload window');
  // Routing is verified independently against the live aliases at the handoff.
  assert.deepEqual({ ...successor.active, routingVersion: active.routingVersion }, active,
    'The expired Steam package belongs to a different incumbent');
  return recovery.successor;
}

/** Derive the exact recovery plan from an authenticated staged successor. */
export function deriveSteamRecoveryInput(input, successor) {
  const stage = successor.plan?.manifest;
  const correction = stage?.steamScoreCorrection;
  assert.ok(successor.kind === 'generation' && !successor.withdrawal && !successor.replacement &&
    correction?.purpose === 'successor' && stage && migrationDigest(stage) === successor.successor.generation &&
    successor.plan.generation === successor.successor.generation &&
    successor.plan.manifestSha256 === successor.successor.generation,
  'Steam recovery requires an intact signed successor generation');
  assert.deepEqual(input.source, successor.source, 'The inspected source receipt differs from the signed successor');
  assert.deepEqual(input.state, { epoch: successor.successor.epoch, denied: successor.denied, pending: 0 },
    'The recovery visibility state differs from the signed successor');
  assert.ok(migrationDigest(input.hashes) === successor.successor.assetSha256 &&
    input.hashes['sitemap-catalogue.xml'] === successor.successor.sitemapSha256 &&
    migrationDigest(input.d1Receipt) === stage.artifacts.d1 && sha.test(correction.bundleSha256 ?? '') &&
    input.bundleSha256 === correction.bundleSha256,
  'The recovery package must reuse the exact inspected Worker, static and D1 bytes');

  const manifest = { ...stage, steamScoreCorrection: { ...correction, purpose: 'recovery' } };
  const generation = migrationDigest(manifest);
  return {
    directory: input.directory, bundle: input.bundle, bundleSha256: input.bundleSha256,
    source: input.source, routes: input.routes, state: input.state, hashes: input.hashes,
    settings: input.settings, d1Receipt: input.d1Receipt,
    distribution: successor.distribution,
    active: successor.successor, canaries: successor.canaries, window: { from: successor.from, until: successor.until },
    plan: { ...successor.plan, manifest, generation, manifestSha256: generation,
      expectedActive: successor.successor.generation },
  };
}

/** Reissue unchanged immutable packages for a new recovery and route window. */
export function rebindSteamPublicationPair(successor, recovery, { routingVersion, from, until }) {
  verifySteamRecoveryPair(successor, recovery);
  assert.ok(/^dpl_[A-Za-z0-9]{6,}$/.test(routingVersion ?? '') &&
    Number.isSafeInteger(from) && from > Math.max(successor.from, recovery.from) &&
    Number.isSafeInteger(until) && until > from && until - from <= 86_400_000 &&
    until < Math.min(successor.successor.expiresAt, recovery.successor.expiresAt),
  'The renewed Steam source and publication window is invalid');
  const bind = candidate => ({ ...candidate, from, until,
    active: { ...candidate.active, routingVersion },
    successor: { ...candidate.successor, routingVersion },
  });
  const result = [bind(successor), bind(recovery)];
  verifySteamRecoveryPair(...result);
  return result;
}
