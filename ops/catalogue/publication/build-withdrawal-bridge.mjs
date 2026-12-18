import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migrationDigest as digest } from './reconcile-current-data.mjs';
import { bindFullCatalogueStage } from './stage-full-catalogue.mjs';
import { packStaticCheckpoint } from './hosted-static-provider.mjs';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { buildCloudflareTransition } from './cloudflare-transition.mjs';
import { verifyExpiredServingHandoff } from './scoped-withdrawal-publication.mjs';
import { compileWithdrawalDocuments, withdrawalDocumentPlan } from './withdrawal-documents.mjs';
import { matchesPublicationPredecessor } from './hosted-publication.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{64}$/;
const xid = /^[1-9][0-9]{0,19}$/;
const check = ok => assert.ok(ok, 'Withdrawal bridge evidence missing, expired or inconsistent');
const target = {id:'c3517735-1a66-4cd6-82bd-5ab6a375a5a4',slug:'wallpaper-engine'};

// Pure offline assembly. No signing key, credentials, upload or grants. The
// protected intake independently opens the prior signature and re-reads
// the source, fence, journal, inventory, assets, deployment and routing.
function assemble(input, now) {
  const { previous, held, controls, fields, checkpoint, incumbent, state,
    receipt, barrier, commandId, actorId, from, until, expiresAt, sealedAt } = input;
  const prior = previous.candidate;
  const first = prior.plan.manifest.servingSourceWithdrawal;
  const { stage, seal } = fields;
  const { hashes } = checkpoint;
  check(previous.id === digest(prior) && prior.until < from && now < until &&
    [now,from,until,sealedAt,expiresAt].every(Number.isSafeInteger) && sealedAt <= now &&
    sealedAt <= from && from < until && until - from <= 86_400_000 &&
    until < prior.active.expiresAt && expiresAt > until &&
    controls.restricted === true && sha.test(controls.sha256) &&
    held.sourceProjectRef === prior.source.projectRef && /^[a-z]{20}$/.test(held.sourceProjectRef) &&
    held.cloudflareRouting.signedOrigin === prior.active.generation);
  const active = {...prior.active,routingVersion:cloudflareRouteIdentity(held)};
  const denied = [...prior.denied,target.id].sort();
  assert.deepEqual(state.denied.slice().sort(),denied);
  check(first.before === stage.before && first.sealedControlsSha256 === stage.sourceControlsSha256 &&
    first.currentControlsSha256 === prior.source.controlsSha256 && !Object.hasOwn(first,'priorSettlement') &&
    digest(first.gameIds) === digest(prior.denied.slice().sort()) &&
    uuid.test(first.commandId) && first.commandId !== commandId &&
    [first.intentSha256,first.receiptSha256,first.currentControlsSha256].every(v=>sha.test(v)) &&
    [stage.before,first.sourceXid,receipt.sourceXid].every(v=>typeof v==='string' && xid.test(v)) &&
    BigInt(stage.before) <= BigInt(first.sourceXid) && BigInt(first.sourceXid) < BigInt(receipt.sourceXid));
  check(uuid.test(commandId) && uuid.test(actorId) && receipt.id === commandId &&
    receipt.actorId === actorId && receipt.automated === false && receipt.outcome === 'committed' &&
    receipt.result.length === 1 && receipt.result[0].id === target.id && receipt.result[0].catalogueHidden === true &&
    barrier.command_id === commandId && barrier.outcome === 'committed' &&
    barrier.receipt_sha256 === digest(receipt) && barrier.source_xid === receipt.sourceXid &&
    barrier.intent_sha256 === receipt.digest && sha.test(receipt.digest) &&
    barrier.automation_intent === null && input.hiddenCount === 1);
  assert.deepEqual(receipt.targets,{games:[target.id]});
  assert.deepEqual(receipt.deletedGames,[]);
  assert.deepEqual(JSON.parse(barrier.hidden_games_json),[target.id]);
  assert.deepEqual(JSON.parse(barrier.deleted_games_json),[]);
  const identity = input.inventory.games.map(({id,slug})=>[id,slug]).sort();
  check(identity.length === stage.games + denied.length &&
    identity.some(([id,slug])=>id===target.id && slug===target.slug) &&
    digest(identity) === incumbent.incumbentIdentitySha256 &&
    digest(identity.filter(([id])=>!denied.includes(id))) === incumbent.visibleIdentitySha256);
  const proof = {commandId,receiptSha256:digest(receipt),intentSha256:receipt.digest,
    sourceXid:receipt.sourceXid,before:stage.before,gameIds:denied,priorSettlement:first,
    intermediateControlsSha256:first.currentControlsSha256,sealedControlsSha256:stage.sourceControlsSha256,
    currentControlsSha256:controls.sha256};
  const source = {kind:'frozen-projection',complete:true,projectRef:held.sourceProjectRef,
    sealedAt,controlsSha256:controls.sha256,projectionSha256:active.projectionSha256};
  const documentSource = {...source,projectionSha256:stage.projectionSha256};
  check(stage.projectionSha256 === fields.projectionDigest && sha.test(incumbent.incumbentIdentitySha256) &&
    sha.test(hashes['sitemap.xml']) && hashes['sitemap.xml'] === hashes['sitemap-catalogue.xml']);
  assert.deepEqual(seal,{before:stage.before,projectionDigest:stage.projectionSha256,
    visibleIdentitySha256:stage.visibleIdentitySha256,servingPlanSha256:seal.servingPlanSha256});
  const frozenDocuments = {...fields,kind:'frozen-documents-v1',source:documentSource};
  const assetSha256 = digest(hashes);
  const parts = packStaticCheckpoint({hashes,manifest:checkpoint.manifest},assetSha256);
  const shared = {epoch:active.epoch+2,expiresAt,visibleIdentitySha256:stage.visibleIdentitySha256,
    tombstonesSha256:digest(denied)};
  const bridgeDocuments = {...shared,sourceDigest:stage.projectionSha256,fullCatalogueStage:stage.stage,
    servingPlanSha256:seal.servingPlanSha256,servingStaticCheckpointSha256:parts[0][3],
    servingSourceWithdrawal:proof,frozenDocumentsSha256:digest(frozenDocuments),
    artifacts:{static:assetSha256,d1:digest(seal),sitemap:hashes['sitemap.xml']}};
  bindFullCatalogueStage(bridgeDocuments,documentSource,stage);
  const manifest = {...shared,sourceDigest:active.projectionSha256,incumbentWithdrawal:incumbent,bridgeDocuments,
    withdrawalRoutingHandoff:{from:prior.active.routingVersion,to:active.routingVersion},
    artifacts:{d1:digest(incumbent),static:assetSha256}};
  const generation = digest(manifest);
  const successor = {generation,epoch:shared.epoch,expiresAt,assetSha256,sitemapSha256:hashes['sitemap.xml'],
    sourceControlsSha256:controls.sha256,projectionSha256:active.projectionSha256,routingVersion:active.routingVersion};
  const recovery = {...successor,generation:digest({...manifest,withdrawalRecoveryOf:generation})};
  const visible = prior.canaries.visible;
  const blocked = [...new Set([...prior.canaries.denied,'/game/'+target.slug])];
  const scoped = /^\/(?:game\/[a-z0-9-]{1,100}|developers\/[a-z0-9_-]{1,150})$/;
  check(visible.length>=2 && visible.length<=6 && blocked.length<=25 &&
    visible.some(p=>p.startsWith('/game/')) && visible.some(p=>p.startsWith('/developers/')) &&
    visible.every(p=>scoped.test(p) && sha.test(hashes[p.slice(1)+'.html'])) &&
    blocked.every(p=>scoped.test(p) && !Object.hasOwn(hashes,p.slice(1)+'.html')) &&
    assetSha256!==active.assetSha256 && successor.sitemapSha256!==active.sitemapSha256);
  const candidate = {kind:'generation',from,until,active,successor,scopedWithdrawalRecovery:recovery,
    retireExpiredServing:previous.id,denied,source,withdrawal:{targets:[target],commandId,receiptSha256:digest(receipt)},
    canaries:{visible,denied:blocked,runtime:true,changedDocuments:Object.fromEntries(
      visible.slice(0,3).map(p=>[p,hashes[p.slice(1)+'.html']]))},
    plan:{manifest,manifestSha256:generation,generation,expectedActive:active.generation}};
  check(matchesPublicationPredecessor(state,candidate));
  withdrawalDocumentPlan(candidate);
  return {candidate,parts,frozenDocuments};
}

export async function prepareWithdrawalBridge(input,now=Date.now()) {
  const {candidate,parts,frozenDocuments}=assemble(input,now);
  const releases=await compileWithdrawalDocuments(candidate,input.directory,
    {...input.inventory,frozenDocuments},input.state,input.checkpoint.hashes,now);
  return {candidate,parts,releases};
}

// Recompile from the same evidence rather than trusting a mutable draft.
// Upload pins come from independent readback, successor first, recovery last.
export async function finishWithdrawalBridge(input,{configs,successor,recovery},now=Date.now()) {
  const {candidate}=await prepareWithdrawalBridge(input,now);
  check(now>=candidate.from);
  for(const [release,pin] of [[candidate.successor,successor],[candidate.scopedWithdrawalRecovery,recovery]]){
    check(pin.generation===release.generation && uuid.test(pin.workerVersion) && sha.test(pin.workerContentEtag) &&
      pin.workerVersion!==candidate.active.workerVersion);
    release.workerVersion=pin.workerVersion;
    release.workerContentEtag=pin.workerContentEtag;
  }
  check(successor.workerVersion!==recovery.workerVersion && configs.active.accountId===input.held.accountId &&
    configs.active.applicationBuild===input.held.applicationBuild &&
    cloudflareRouteIdentity(configs.active)===candidate.active.routingVersion);
  verifyExpiredServingHandoff(input.previous,candidate,now,input.held);
  const body=JSON.stringify(candidate);
  check(Buffer.byteLength(body)<=36000);
  const id=digest(candidate);
  const routing=buildCloudflareTransition({candidate,id},configs);
  return {body,id,stagedRelease:createHash('sha256').update(body).digest('hex'),routePin:digest(routing)};
}
