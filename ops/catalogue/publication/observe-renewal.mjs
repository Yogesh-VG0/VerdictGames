import assert from 'node:assert/strict';
import { matchesCertificate } from './hosted-publication.mjs';
import { verifyStagedWorker } from './hosted-publication-adapters.mjs';
import { recurringRenewalLeadMs } from './renew-scoped-publication.mjs';

// Diagnostics only. Never return a promotion plan, controls or an authorization.
export async function observeRenewal({ candidate, id }, cloud, control, config, now = Date.now) {
  const { active, successor, kind, until } = candidate;
  const deployed = await cloud.readDeployment();
  const readClaim = () => control.prepare(`SELECT target,candidate_sha256,accepted_utc
    FROM hosted_publication_transition WHERE predecessor=?`, 8).bind(active.workerVersion).first();
  const claim = await readClaim();
  const release = [active, successor].find(r => r.workerVersion === deployed);
  assert.ok(release, 'Deployment outside signed pair');
  const latest = await cloud.readLatestVersion();
  const ledger = await cloud.readLedger();
  // Legacy predecessors can lack a content pin. Never invent one.
  const pinned = Boolean(release.workerContentEtag);
  if (pinned) await verifyStagedWorker(cloud, release, config);
  const after = await cloud.readLedger();
  const finalClaim = await readClaim();
  const slot = await control.prepare('SELECT candidate_sha256 FROM hosted_publication_candidate WHERE slot=?', 8).bind(1).first();
  assert.ok(slot?.candidate_sha256 === id && JSON.stringify(finalClaim) === JSON.stringify(claim) &&
    ['epoch', 'generation', 'manifestSha256', 'pending'].every(k => ledger[k] === after[k]) &&
    await cloud.readLatestVersion() === latest && await cloud.readDeployment() === deployed,
  'Publication changed during observation');
  const clock = now();
  const exact = claim?.candidate_sha256 === id && claim.target === successor.workerVersion;
  return { outcome: 'renewal-state-observed', kind, queueExpired: clock >= until,
    journal: !claim ? 'unclaimed' : !exact ? 'conflict' : claim.accepted_utc ? 'accepted' : 'claimed',
    deployed: release === active ? 'predecessor' : 'successor', latestIsLive: latest === deployed,
    pinnedBindingsVerified: pinned, certificateMatches: matchesCertificate(after, release),
    pendingVisibility: after.pending !== 0, expired: clock >= release.expiresAt,
    expiresAt: release.expiresAt, leadStarts: release.expiresAt - recurringRenewalLeadMs,
    prepareBefore: release.expiresAt - 900_000 };
}
