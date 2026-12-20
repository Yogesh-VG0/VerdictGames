import {servingCutoverBinding} from './serving-catalogue-cutover.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {refreshedBridgeRollback} from './refreshed-bridge-rollback.mjs';

function fixture(){
  const denied=Array.from({length:7},(_,i)=>'11111111-1111-4111-8111-11111111111'+i);
  const base={epoch:4,expiresAt:1000,tombstonesSha256:digest(denied),visibleIdentitySha256:digest(1)};
  const incumbentWithdrawal={kind:'scoped-incumbent-withdrawal-v1'};
  const bridgeDocuments={...base,sourceDigest:digest(2),artifacts:{static:digest(3),sitemap:digest(4)},
    servingSourceWithdrawal:{currentControlsSha256:digest(5),sealedControlsSha256:digest(8),
      gameIds:denied,commandId:'22222222-2222-4222-8222-222222222222',before:'4',sourceXid:'5',
      intentSha256:digest(41),receiptSha256:digest(42)},servingPlanSha256:digest(10),fullCatalogueStage:digest(99)};
  const previous={...base,sourceDigest:digest(6),bridgeDocuments,incumbentWithdrawal,
    artifacts:{static:digest(3),d1:digest(incumbentWithdrawal)}};
  const active={epoch:4,expiresAt:1000,generation:digest(previous),sourceControlsSha256:digest(5),routingVersion:'example',
    assetSha256:digest(3),projectionSha256:digest(6),sitemapSha256:digest(4)};
  const manifest={...bridgeDocuments,expiresAt:2000,artifacts:{static:digest(7),sitemap:digest(4)},
    frozenDocumentsSha256:digest(8),servingStaticCheckpointSha256:digest(9)};
  const successor={...active,expiresAt:2000,generation:digest(manifest),assetSha256:digest(7),projectionSha256:digest(2)};
  const plan={expectedActive:active.generation,generation:successor.generation,manifestSha256:successor.generation,manifest};
  return {previous,candidate:{kind:"generation",from:1100,until:1800,canaries:{runtime:true},active,successor,denied,plan}};
}
test('rollback retains the predecessor table digest and all seven denials with the new static bundle',()=>{
  const {previous,candidate}=fixture();
  const {manifest,release}=refreshedBridgeRollback(previous,candidate);
  assert.equal(manifest.artifacts.d1,previous.artifacts.d1);
  assert.equal(release.assetSha256,candidate.successor.assetSha256);
  assert.equal(release.projectionSha256,candidate.active.projectionSha256);
  assert.equal(release.generation,digest(manifest));
  assert.notEqual(release.generation,candidate.successor.generation);
  assert.equal(release.expiresAt,candidate.successor.expiresAt);
});
test('rehashing a changed source, plan, settlement or identity inventory never qualifies a rollback',()=>{
  for(const edit of [c=>c.denied.pop(),c=>c.plan.manifest.servingPlanSha256=digest(22),
    c=>c.plan.manifest.visibleIdentitySha256=digest(23),c=>c.plan.manifest.tombstonesSha256=digest(24),
    c=>c.active.projectionSha256=digest(25),c=>c.successor.sourceControlsSha256=digest(26)]){
    const {previous,candidate:c}=fixture();
    edit(c);
    c.plan.generation=c.plan.manifestSha256=c.successor.generation=digest(c.plan.manifest);
    assert.throws(()=>refreshedBridgeRollback(previous,c));
  }
});
test('cutover rejects missing staging, changed predecessor and mismatched rollback files',()=>{
  const {previous,candidate}=fixture();
  candidate.servingRollback={previousBridge:previous,...refreshedBridgeRollback(previous,candidate)};
  const inspect=()=>servingCutoverBinding(candidate,{requireStagedRollback:false});
  assert.ok(inspect());
  assert.throws(()=>servingCutoverBinding(candidate));
  candidate.servingRollback.release.assetSha256=candidate.active.assetSha256;
  assert.throws(inspect);
  candidate.servingRollback.release.assetSha256=candidate.successor.assetSha256;
  candidate.servingRollback.previousBridge.artifacts.d1=digest(99);
  assert.throws(inspect);
});

test('repeat recovery owns the original active tables and rejects a different projection',()=>{
  const {candidate:c}=fixture();
  const previous={...c.plan.manifest,artifacts:{...c.plan.manifest.artifacts,d1:digest(11)}};
  c.active={...c.successor,generation:digest(previous)};
  c.from=2100;
  c.until=2500;
  c.recoveryPredecessor=digest(42);
  const manifest={...previous,expiresAt:3000};
  const generation=digest(manifest);
  c.plan={manifest,generation,manifestSha256:generation,expectedActive:c.active.generation};
  c.successor={...c.active,generation,expiresAt:3000};
  c.servingRollback={previousBridge:previous,tableGeneration:c.active.generation,...refreshedBridgeRollback(previous,c)};
  const read=()=>servingCutoverBinding(c,{requireStagedRollback:false});
  assert.deepEqual(read(),{generation:c.active.generation,stage:previous.fullCatalogueStage,plan:previous.servingPlanSha256});
  assert.throws(()=>servingCutoverBinding(c));
  delete c.servingRollback.tableGeneration;
  assert.throws(read);
  c.servingRollback.tableGeneration=c.active.generation;
  c.plan.manifest.artifacts={...previous.artifacts,d1:digest(12)};
  c.plan.generation=c.plan.manifestSha256=c.successor.generation=digest(c.plan.manifest);
  assert.throws(read);
});
