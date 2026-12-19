import { migrationDigest } from './reconcile-current-data.mjs';
import assert from 'node:assert/strict';
import { matchesCertificate } from './hosted-publication.mjs';
import { verifyStagedWorker } from './hosted-publication-adapters.mjs';
import { recurringRenewalLeadMs } from './renew-scoped-publication.mjs';
import { requiresPairedRenewal } from './hosted-recurring-renewal.mjs';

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
  const rollback=candidate.servingRollback?.release;
  if(rollback){
    await verifyStagedWorker(cloud,rollback,config);
    if(release!==successor)await verifyStagedWorker(cloud,successor,config);
  }
  const after = await cloud.readLedger();
  const finalClaim = await readClaim();
  const slot = await control.prepare('SELECT candidate_sha256 FROM hosted_publication_candidate WHERE slot=?', 8).bind(1).first();
  assert.ok(slot?.candidate_sha256 === id && JSON.stringify(finalClaim) === JSON.stringify(claim) &&
    ['epoch', 'generation', 'manifestSha256', 'pending'].every(k => ledger[k] === after[k]) &&
    await cloud.readLatestVersion() === latest && await cloud.readDeployment() === deployed,
  'Publication changed during observation');
  const clock = now();
  const frozenFor = value => candidate.source?.kind==='frozen-projection' && candidate.source.complete===true &&
    [value.projectionSha256, value.sourceControlsSha256].every(d => /^[0-9a-f]{64}$/.test(d)) &&
    candidate.source.projectionSha256===value.projectionSha256 && candidate.source.controlsSha256===value.sourceControlsSha256;
  const exact = claim?.candidate_sha256 === id && claim.target === successor.workerVersion;
  return { outcome: 'renewal-state-observed', kind,
    ...(requiresPairedRenewal(candidate) ? {pairedRenewalRequired:true} : {}), queueExpired: clock >= until,
    journal: !claim ? 'unclaimed' : !exact ? 'conflict' : claim.accepted_utc ? 'accepted' : 'claimed',
    deployed: release === active ? 'predecessor' : 'successor', latestIsLive: latest === deployed,
    frozenLiveSource: frozenFor(release), pinnedBindingsVerified: pinned, certificateMatches: matchesCertificate(after, release),
    pendingVisibility: after.pending !== 0, expired: clock >= release.expiresAt,
    ...(rollback ? {rollbackBindingsVerified:true,rollbackExpiresAt:rollback.expiresAt,
      latestIsQueuedSuccessor:latest===successor.workerVersion,successorExpiresAt:successor.expiresAt,
      sameAssets:/^[0-9a-f]{64}$/.test(active.assetSha256)&&active.assetSha256===successor.assetSha256,
      frozenIncumbent:frozenFor(active)} : {}),
    expiresAt: release.expiresAt, leadStarts: release.expiresAt - recurringRenewalLeadMs,
    prepareBefore: release.expiresAt - 900_000 };
}

// A warning must never grant an alternative activation path or veto an
// already authorized handoff. A clean observation is not a renewal receipt.
export function renewalWarning(state,env,now=Date.now()){
  if(state.outcome!=='renewal-state-observed'||!state.pinnedBindingsVerified||
    !state.certificateMatches||state.pendingVisibility)return 'Reconcile the live bindings and visibility journal.';
  if(state.expired||now>=state.prepareBefore)return 'Renewal closed. Keep serving closed after expiry and require fresh issuance.';
  if(state.expiresAt-now>48*3600000)return null;
  if(state.journal==='conflict'||state.journal==='claimed')return 'Reconcile the open transition before any renewal.';
  if(state.deployed==='predecessor'&&state.queueExpired)
    return 'Expired queue still owns the slot. Require fresh source and routing qualification. Never replay.';
  if(state.pairedRenewalRequired)
    return 'The live and recovery releases need paired certificate renewal. The single-Worker renewal cannot replace this release.';
  if(env.CATALOGUE_SCOPED_PUBLICATION_HOLD!=='false'||env.CATALOGUE_PUBLISHER_ENABLED!=='true'||
     env.CATALOGUE_AUTO_RENEWAL!=='true')return 'Automatic renewal is gated. Preserve the hold and review the exact release.';
  if(state.deployed!=='successor'||state.journal!=='accepted'||!state.latestIsLive)
    return 'Check the queued release and latest upload before renewal.';
  if(state.frozenLiveSource!==true)
    return 'No matching frozen source for the deployed generation. Rebuild and sign from a fresh projection.';
  return now>=state.leadStarts?'Renewal window open. Verify the next signed expiry and production readback.':null;
}

// Report independent facts only. Passing these comparisons never grants
// signing authority or approval to publish the old projection.
export async function inspectFrozenStage(candidate, receipt, {controls,reconcile}){
  const {source,successor,plan:{manifest}}=candidate;
  const matched=!!receipt && migrationDigest(receipt)===manifest.artifacts.d1 &&
    receipt.projectionDigest===successor.projectionSha256 &&
    receipt.visibleIdentitySha256===manifest.visibleIdentitySha256;
  const live=await controls();
  const unchanged=live.restricted===true && live.sha256===source.controlsSha256 &&
    live.sha256===successor.sourceControlsSha256;
  return {
    frozenSuccessor:source.kind==='frozen-projection'&&source.complete===true&&
      source.projectionSha256===successor.projectionSha256,
    freezeRestricted:live.restricted===true,controlsMatch:unchanged,
    servingReceiptMatches:matched,
    sourcePrefixMatches:matched ? await reconcile(receipt.before) : null
  };
}
