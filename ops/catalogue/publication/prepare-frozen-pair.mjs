import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {regeneratePackedPanels} from './game-api-projections.mjs';
import {bindCurrentPublicDocuments} from './build-current-public-documents.mjs';
import {refreshedBridgeRollback} from './refreshed-bridge-rollback.mjs';
import {servingCutoverBinding} from './serving-catalogue-cutover.mjs';
import {offlineRanking} from './offline-ranking.mjs';

// Private offline preparation only. The publisher must independently verify
// the signed queue, active tables, routes, live journal and visibility fence.
// No Worker identity or admission window is minted by this command.
export function requireFrozenInputs({prior,receipt,previous,hashes,now,expiresAt}) {
  const {successor,plan}=prior;
  const {release,frozenDocuments}=previous;
  const binding=servingCutoverBinding(prior);
  assert.ok(binding && prior.servingRollback.previousBridge && prior.source.kind==='frozen-projection' &&
    prior.source.complete===true && prior.source.projectionSha256===successor.projectionSha256 &&
    ['accepted','reconciled','already-accepted'].includes(receipt.outcome) &&
    receipt.staticCheckpoint==='static-provider-checkpoint-accepted' &&
    receipt.workerVersion===successor.workerVersion && receipt.generation===successor.generation &&
    receipt.acceptedGeneration===successor.generation && /^cf_[a-f0-9]{64}$/.test(receipt.routingVersion),
  'Missing matching accepted release');
  assert.ok(release.generation===successor.generation && release.expiresAt===successor.expiresAt &&
    digest(frozenDocuments)===plan.manifest.frozenDocumentsSha256 &&
    digest(hashes)===successor.assetSha256 && plan.manifest.artifacts.static===successor.assetSha256 &&
    Number.isSafeInteger(now) && Number.isSafeInteger(expiresAt) &&
    expiresAt>Math.max(now,successor.expiresAt)+3600000 && expiresAt<=now+86400000,
  'Inconsistent frozen baseline or insufficient preparation horizon');
  return binding;
}

export async function prepareFrozenPair(inputs) {
  const {prior,receipt,previous,hashes,source,directory,rank,now,expiresAt}=inputs;
  requireFrozenInputs(inputs);
  const active={...prior.successor,routingVersion:receipt.routingVersion};
  const panel=regeneratePackedPanels({projection:source.projection,receipt:previous.frozenDocuments.seal,
    rank,previous:previous.release,hashes,now,expiresAt});
  const frozenDocuments={...previous.frozenDocuments,gameApiAssets:panel.receipt};
  const previousBridge=prior.plan.manifest;
  const manifest={...previousBridge,expiresAt,frozenDocumentsSha256:digest(frozenDocuments)};
  const generation=digest(manifest);
  const plan={manifest,generation,manifestSha256:generation,expectedActive:active.generation};
  const release=await bindCurrentPublicDocuments(plan,directory,{...source,frozenDocuments},
    {epoch:active.epoch,pending:0,denied:prior.denied},hashes,now);
  assert.equal(digest(release.gameApi),digest(panel.gameApi));
  return assembleFrozenPair({prior,receipt,previous,hashes,now,expiresAt,predecessorPages:inputs.predecessorPages},
    {plan,release,frozenDocuments});
}

export function assembleFrozenPair(inputs,{plan,release,frozenDocuments}){
  const {prior,receipt,now,expiresAt}=inputs;
  const binding=requireFrozenInputs(inputs);
  const active={...prior.successor,routingVersion:receipt.routingVersion};
  const previousBridge=prior.plan.manifest;
  const {generation}=plan;
  assert.ok(digest(frozenDocuments)===plan.manifest.frozenDocumentsSha256&&
    release.generation===generation&&release.expiresAt===expiresAt);
  const {workerVersion,workerContentEtag,...pins}=active;
  const candidate={kind:'generation',active,successor:{...pins,generation,expiresAt},plan,
    denied:prior.denied,canaries:prior.canaries,source:prior.source,recoveryPredecessor:digest(prior)};
  candidate.servingRollback={previousBridge,tableGeneration:binding.generation,...refreshedBridgeRollback(previousBridge,candidate)};
  if (inputs.predecessorPages!==undefined) candidate.predecessorPages=inputs.predecessorPages;
  if(inputs.closedPages===true)candidate.closedPages=true;
  const from=inputs.predecessorPages===undefined ? Math.max(now,active.expiresAt) : now;
  assert.deepEqual(servingCutoverBinding({...candidate,from,until:from+3600000},{requireStagedRollback:false}),binding);
  return {candidate,release,frozenDocuments};
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [intake,ack,projection,sourceFile,assembly,esbuild,until,output]=process.argv.slice(2);
  assert.ok(output,'Supply prior intake, publication receipt, prior projection, source, asset assembly, esbuild, UTC expiry and new private output');
  const read=file=>JSON.parse(readFileSync(file,'utf8'));
  const rank=(await offlineRanking(process.cwd(),esbuild,true)).precomputeRelatedRankings;
  const draft=await prepareFrozenPair({prior:JSON.parse(read(intake).body),receipt:read(ack),previous:read(projection),
    hashes:read(join(assembly,'hashes.json')),directory:join(assembly,'assets'),source:read(sourceFile),
    rank,now:Date.now(),expiresAt:Date.parse(until)});
  assert.ok(Date.now()+3600000<draft.release.expiresAt);
  writeFileSync(output,JSON.stringify(draft),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({outcome:'prepared-only',generation:draft.release.generation,
    recovery:draft.candidate.servingRollback.release.generation,panels:draft.release.gameApi.length,expiresAt:draft.release.expiresAt}));
}
