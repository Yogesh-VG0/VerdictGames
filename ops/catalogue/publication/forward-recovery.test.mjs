import assert from "node:assert/strict";
import { test } from "node:test";
import { migrationDigest as hash } from "./reconcile-current-data.mjs";
import { inspectForwardFence, prepareForwardRecovery } from './forward-recovery.mjs';
import { buildCloudflareTransition } from './cloudflare-transition.mjs';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { publicationSignature } from './hosted-publication.mjs';


const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
function config(generation, n) {
  const workers = Object.fromEntries(["GATEWAY","ORIGIN","SHELL","OWNER","SEARCH","EXPLORE"].map((role,i) =>
    [role,{name:"verdictgames-"+role.toLowerCase()+(role==="GATEWAY"?"":"-"+n),version:uuid(n+i),etag:hash(n+i)}]));
  return {accountId:"a".repeat(32),cloudflareRouting:{zoneId:"b".repeat(32),workers,
    signedOrigin:generation,runtimePin:hash(n),pin:hash(n+1)}};
}
function fixture() {
  const denied = Array.from({length:7},(_,i) => uuid(i+1));
  const active = { generation: hash("old"), projectionSha256: hash("incumbent"), epoch: 2 };
  const targets = [{ id: denied[6], slug: "software" }];
  const withdrawal = { commandId: uuid(8), targets, receiptSha256: hash("receipt") };
  const proof = { ...withdrawal, gameIds: denied, intentSha256: hash("intent"),
    currentControlsSha256: hash("frozen"), priorSettlement: { gameIds: denied.slice(0,6) } };
  const shared = { epoch: 4, expiresAt: 300, tombstonesSha256: hash(denied), visibleIdentitySha256: hash("visible") };
  const receipt = { kind: "scoped-incumbent-withdrawal-v1", baseGeneration: active.generation,
    projectionDigest: active.projectionSha256, visibleIdentitySha256: shared.visibleIdentitySha256,
    targetsSha256: hash(targets), deniedSha256: shared.tombstonesSha256 };
  const bridgeDocuments = { ...shared, sourceDigest: hash("new"), servingPlanSha256: hash("serving"),
    fullCatalogueStage: hash("stage"), frozenDocumentsSha256: hash("docs"), servingStaticCheckpointSha256: hash("checkpoint"),
    servingSourceWithdrawal: proof, artifacts: { static: hash("assets"), sitemap: hash("xml") } };
  const manifest = { ...shared, incumbentWithdrawal: receipt, bridgeDocuments, sourceDigest: active.projectionSha256,
    artifacts: { d1: hash(receipt), static: hash("assets") } };
  const successor = { ...active, epoch: 4, generation: hash(manifest), assetSha256: hash("assets"),
    sitemapSha256: hash("xml"), expiresAt: 300, sourceControlsSha256: proof.currentControlsSha256 };
  const held=config(active.generation,10);
  held.applicationBuild=hash(100);
  Object.assign(active,{workerVersion:uuid(40),assetSha256:hash(200),sitemapSha256:hash(201),
    sourceControlsSha256:hash(202),expiresAt:250,routingVersion:cloudflareRouteIdentity(held)});
  manifest.withdrawalRoutingHandoff={from:'dpl_original',to:active.routingVersion};
  Object.assign(successor,{workerVersion:uuid(41),workerContentEtag:hash(43),
    generation:hash(manifest),routingVersion:active.routingVersion});
  const recovery={...successor,workerVersion:uuid(42),workerContentEtag:hash(44),
    generation:hash({...manifest,withdrawalRecoveryOf:successor.generation})};
  const sourceProjectRef='p'.repeat(20);
  const candidate={kind:'generation',active,successor,withdrawal,denied,scopedWithdrawalRecovery:recovery,
    from:100,until:200,retireExpiredServing:hash(130),canaries:{denied:['/game/software']},
    source:{kind:'frozen-projection',projectRef:sourceProjectRef,complete:true,sealedAt:80,
      projectionSha256:active.projectionSha256,controlsSha256:proof.currentControlsSha256},
    plan:{manifest,manifestSha256:successor.generation,generation:successor.generation,expectedActive:active.generation}};
  const id=hash(candidate), body=JSON.stringify(candidate), key=Buffer.alloc(32,2);
  const configs={active:held,successor:config(successor.generation,20),recovery:config(recovery.generation,30)};
  const routePin=hash(buildCloudflareTransition({candidate,id},configs));
  const row={body,signature:publicationSignature(body,key),candidate_sha256:id};
  const claim={claim_utc:new Date(101).toISOString(),accepted_utc:new Date(115).toISOString(),
    receipt:JSON.stringify({outcome:'accepted',generation:successor.generation,workerVersion:successor.workerVersion,
      routingVersion:cloudflareRouteIdentity(configs.successor)})};
  const settlement={outcome:'committed',receipt_sha256:withdrawal.receiptSha256,
    hidden_games_json:JSON.stringify([denied[6]]),durable_ids:JSON.stringify([denied[6]])};
  const ledger={epoch:4,generation:successor.generation,manifestSha256:successor.generation,pending:0};
  const control={prepare(query){
    assert.match(query,/^SELECT/);
    return {bind:()=>({first:()=>query.includes('hosted_publication_candidate')?row:
      query.includes('hosted_publication_transition')?claim:settlement})};
  },batch:()=>[{results:[{epoch:4,pending:0}]},{results:denied.map(game_id=>({game_id}))}]};
  const inputs={control,key,clock:()=>150,candidateId:id,routePin,
    config:{...held,sourceProjectRef,workerName:'verdictgames-offline-scoped-preview',
      cloudflareWithdrawal:{applicationBuild:held.applicationBuild,successor:configs.successor.cloudflareRouting,
        recovery:configs.recovery.cloudflareRouting}},
    cloud:{readLedger:()=>ledger,readDeployment:()=>successor.workerVersion,readLatestVersion:()=>recovery.workerVersion}};
  return {inputs,row,claim,ledger,settlement,denied,recovery};
}

test('requires accepted queue and current certificate before any recovery preparation',async()=>{
  const {inputs,recovery}=fixture();
  const result=await inspectForwardFence(inputs);
  assert.equal(result.staged.generation,recovery.generation);
  assert.notEqual(result.current.generation,result.staged.generation);
  let checked=false;
  const sql={begin:async options=>{
    checked=true;
    assert.equal(options,'isolation level repeatable read read only');
    return {restricted:false,sha256:hash('drift')};
  }};
  await assert.rejects(prepareForwardRecovery({...inputs,sql}),/Source controls drifted/);
  assert.equal(checked,true);
});

test('reject tampered queue, wrong epoch, pending claim, missing exclusions and stale routes',async()=>{
  for(const drift of [
    f=>f.row.signature=hash(1),f=>f.inputs.routePin=hash(2),f=>f.inputs.clock=()=>200,
    f=>f.claim.accepted_utc=null,f=>f.claim.receipt='{}',f=>f.settlement.outcome='aborted',
    f=>f.settlement.durable_ids='[]',f=>f.denied.pop(),f=>f.ledger.pending=1,
    f=>f.ledger.epoch++,f=>f.ledger.manifestSha256=null,f=>f.inputs.cloud.readLatestVersion=()=>uuid(95),
    f=>f.inputs.cloud.readDeployment=()=>uuid(96),
  ]){
    const f=fixture();
    drift(f);
    await assert.rejects(inspectForwardFence(f.inputs));
  }
});
