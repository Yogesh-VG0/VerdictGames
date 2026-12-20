import assert from 'node:assert/strict';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

// Roll back the table swap, never the visibility settlement. The old static
// files have expired. Bind both lanes to the exact same verified replacements.
export function refreshedBridgeRollback(previous,{active,successor,plan,denied}) {
  // Once the serving tables have been activated, both lanes use that
  // same immutable projection. Never reintroduce the retired tables.
  const repeat=previous.fullCatalogueStage!==undefined;
  const prior=repeat?previous:previous.bridgeDocuments;
  const next=plan.manifest;
  assert.ok(prior && (repeat ?
    !previous.incumbentWithdrawal && !previous.bridgeDocuments && !previous.servingRollbackOf &&
    [previous.fullCatalogueStage,previous.servingPlanSha256,previous.artifacts.d1].every(x=>/^[a-f0-9]{64}$/.test(x)) :
    previous.incumbentWithdrawal?.kind==='scoped-incumbent-withdrawal-v1' &&
    previous.artifacts.d1===digest(previous.incumbentWithdrawal)) &&
    digest(previous)===active.generation && previous.sourceDigest===active.projectionSha256 &&
    previous.expiresAt===active.expiresAt && previous.artifacts.static===active.assetSha256 &&
    previous.epoch===active.epoch && previous.epoch===successor.epoch &&
    previous.tombstonesSha256===digest([...denied].sort()) && denied.length===7 && new Set(denied).size===7 &&
    prior.tombstonesSha256===previous.tombstonesSha256 && prior.visibleIdentitySha256===previous.visibleIdentitySha256 &&
    prior.servingSourceWithdrawal.currentControlsSha256===active.sourceControlsSha256 &&
    active.sourceControlsSha256===successor.sourceControlsSha256 &&
    prior.artifacts.sitemap===active.sitemapSha256 && active.sitemapSha256===successor.sitemapSha256 &&
    next.artifacts.static===successor.assetSha256 && next.expiresAt===successor.expiresAt &&
    next.expiresAt>previous.expiresAt && next.sourceDigest===successor.projectionSha256 &&
    plan.expectedActive===active.generation && plan.generation===successor.generation &&
    plan.manifestSha256===plan.generation && digest(next)===plan.generation);
  assert.deepEqual(next,{...prior,expiresAt:next.expiresAt,
    servingStaticCheckpointSha256:next.servingStaticCheckpointSha256,
    frozenDocumentsSha256:next.frozenDocumentsSha256,artifacts:{...prior.artifacts,static:next.artifacts.static}});
  const manifest=repeat?{...next,servingRollbackOf:plan.generation}:{...previous,expiresAt:next.expiresAt,bridgeDocuments:next,
    artifacts:{...previous.artifacts,static:next.artifacts.static},servingRollbackOf:plan.generation};
  const release={generation:digest(manifest),epoch:active.epoch,expiresAt:next.expiresAt,
    assetSha256:next.artifacts.static,sitemapSha256:active.sitemapSha256,
    projectionSha256:active.projectionSha256,sourceControlsSha256:active.sourceControlsSha256,
    routingVersion:active.routingVersion};
  return {manifest,release};
}
