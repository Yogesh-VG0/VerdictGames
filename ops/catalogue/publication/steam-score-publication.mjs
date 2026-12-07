import assert from 'node:assert/strict';
import { matchesCertificate } from './hosted-publication.mjs';
import { publicationEventsAvailable, unrecoveredPublicationClaim } from './publication-transition-journal.mjs';

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export async function verifySteamPublicationIncumbent(cloud, control, active) {
  const [deployment, ledger, events] = await Promise.all([
    cloud.readDeployment(), cloud.readLedger(), publicationEventsAvailable(control),
  ]);
  const receipt = await control.prepare(`SELECT 1 AS accepted FROM hosted_publication_transition
    WHERE target=? AND accepted_utc IS NOT NULL AND receipt->>'$.workerVersion'=? AND receipt->>'$.generation'=?
    AND receipt->>'$.outcome' IN ('accepted','reconciled')
    AND NOT EXISTS (SELECT 1 FROM hosted_publication_transition WHERE predecessor=? AND accepted_utc IS NULL
      AND EXISTS (${unrecoveredPublicationClaim(events)})) LIMIT 1`)
    .bind(active.workerVersion, active.workerVersion, active.generation, active.workerVersion, active.workerVersion).first();
  assert.ok(deployment === active.workerVersion && matchesCertificate(ledger, active) && receipt?.accepted === 1,
    'The live Steam publication predecessor requires its acknowledged signed receipt');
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
    Array.isArray(original.gameIds) && original.gameIds.length > 0 && original.gameIds.length <= 5 &&
    original.gameIds.every(id => uuid.test(id)) &&
    JSON.stringify(original.gameIds) === JSON.stringify([...new Set(original.gameIds)].sort()) &&
    JSON.stringify(replacement.gameIds) === JSON.stringify(original.gameIds) &&
    recovery.plan.expectedActive === successor.successor.generation &&
    recovery.successor.generation !== successor.successor.generation,
  'Steam recovery must be linked to the exact signed successor and reviewed Steam batch');
  assert.deepEqual(recovery.active, successor.successor, 'The Steam recovery predecessor changed');
  assert.deepEqual([...recovery.denied].sort(), [...successor.denied].sort(), 'Steam recovery changed the deny set');
  assert.equal(recovery.successor.epoch, successor.successor.epoch, 'Steam recovery changed the visibility epoch');
  for (const field of ['assetSha256', 'sitemapSha256', 'projectionSha256', 'sourceControlsSha256', 'routingVersion']) {
    assert.equal(recovery.successor[field], successor.successor[field], 'Steam recovery changed the corrected release');
  }
  assert.ok(sha.test(forward.visibleIdentitySha256 ?? '') && sha.test(forward.artifacts?.d1 ?? '') &&
    fallback.visibleIdentitySha256 === forward.visibleIdentitySha256 && fallback.artifacts?.d1 === forward.artifacts.d1,
  'Steam recovery changed the corrected D1 projection receipt');
}
