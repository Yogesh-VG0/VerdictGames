import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {migrationDigest as hash} from './reconcile-current-data.mjs';
import {hostedPublicationSchema,publicationSignature} from './hosted-publication.mjs';
import {cloudflareRouteIdentity} from './cloudflare-routing.mjs';
import {buildCloudflareTransition} from './cloudflare-transition.mjs';
import {verifyBridgePredecessor,verifyServingBridgePin} from './verified-bridge-predecessor.mjs';

const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const iso=n=>new Date(n).toISOString();
function route(n,signedOrigin){
  const workers=Object.fromEntries(['GATEWAY','ORIGIN','SHELL','OWNER','SEARCH','EXPLORE'].map((role,i)=>
    [role,{name:'verdictgames-'+role.toLowerCase()+(i?'-'+n:''),version:uuid(n+i),etag:hash(n+i)}]));
  return {accountId:'a'.repeat(32),visibilityDatabaseId:uuid(300),catalogueDatabaseId:uuid(301),sourceProjectRef:'example',
    workerName:'verdictgames-offline-scoped-preview',applicationBuild:hash(42),
    cloudflareRouting:{zoneId:'b'.repeat(32),pin:hash(n),runtimePin:hash(n+1),workers,signedOrigin}};
}
function fixture(t){
  const old=route(10,hash(1));
  const active={generation:hash(1),workerVersion:uuid(1),epoch:2,expiresAt:80000,assetSha256:hash(2),
    sitemapSha256:hash(3),projectionSha256:hash(4),sourceControlsSha256:hash(5),routingVersion:cloudflareRouteIdentity(old)};
  const denied=Array.from({length:7},(_,i)=>uuid(40+i)), targets=[{id:denied[6],slug:'hidden'}];
  const incumbentWithdrawal={kind:'scoped-incumbent-withdrawal-v1',baseGeneration:active.generation,deniedSha256:hash(denied),targetsSha256:hash(targets),
    projectionDigest:active.projectionSha256,visibleIdentitySha256:hash(9)};
  const bridgeDocuments={epoch:4,expiresAt:80000,tombstonesSha256:hash(denied),visibleIdentitySha256:hash(9),
    sourceDigest:hash(999),servingPlanSha256:hash(112),fullCatalogueStage:hash(114),
    frozenDocumentsSha256:hash(123),servingStaticCheckpointSha256:hash(117),
    servingSourceWithdrawal:{commandId:uuid(77),intentSha256:hash(901),receiptSha256:hash(78),
      gameIds:denied,priorSettlement:{gameIds:denied.slice(0,6)},currentControlsSha256:active.sourceControlsSha256},
    artifacts:{static:hash(6),sitemap:hash(7)}};
  const manifest={incumbentWithdrawal,bridgeDocuments,withdrawalRoutingHandoff:{from:'dpl_example',to:active.routingVersion},
    sourceDigest:active.projectionSha256,epoch:4,expiresAt:80000,tombstonesSha256:hash(denied),
    visibleIdentitySha256:hash(9),artifacts:{static:hash(6),d1:hash(incumbentWithdrawal)}};
  const generation=hash(manifest);
  const successor={...active,generation,workerVersion:uuid(2),workerContentEtag:hash(8),
    epoch:4,assetSha256:hash(6),sitemapSha256:hash(7)};
  const recovery={...successor,generation:hash({...manifest,withdrawalRecoveryOf:generation}),
    workerVersion:uuid(3),workerContentEtag:hash(10)};
  const candidate={kind:'generation',from:1000,until:2000,active,successor,scopedWithdrawalRecovery:recovery,
    retireExpiredServing:hash(77),denied,canaries:{denied:['/game/hidden']},
    source:{kind:'frozen-projection',complete:true,controlsSha256:active.sourceControlsSha256,
      projectionSha256:active.projectionSha256,projectRef:'example'},
    plan:{manifest,manifestSha256:generation,generation,expectedActive:active.generation},
    withdrawal:{targets,commandId:uuid(77),receiptSha256:hash(78)}};
  const config=route(20,generation),fallback=route(30,recovery.generation);
  const bridgeConfig={...old,cloudflareWithdrawal:{applicationBuild:old.applicationBuild,
    successor:config.cloudflareRouting,recovery:fallback.cloudflareRouting}};
  const candidateSha256=hash(candidate),key=Buffer.alloc(32,9),body=JSON.stringify(candidate);
  const routePin=hash(buildCloudflareTransition({candidate,id:candidateSha256},{active:old,successor:config,recovery:fallback}));
  const routingVersion=cloudflareRouteIdentity(config);
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const sql of hostedPublicationSchema)db.exec(sql);
  db.exec('CREATE TABLE visibility_denied_games(game_id); CREATE TABLE source_hidden_game(command_id,game_id);'+
    'CREATE TABLE source_mutation_barrier(command_id,outcome,receipt_sha256,hidden_games_json)');
  for(const id of denied)db.prepare('INSERT INTO visibility_denied_games VALUES(?)').run(id);
  db.prepare('INSERT INTO source_hidden_game VALUES(?,?)').run(uuid(77),denied[6]);
  db.prepare('INSERT INTO source_mutation_barrier VALUES(?,?,?,?)').run(uuid(77),'committed',hash(78),JSON.stringify([denied[6]]));
  db.prepare('INSERT INTO hosted_publication_candidate VALUES(1,?,?,?)').run(candidateSha256,body,publicationSignature(body,key));
  db.prepare('INSERT INTO hosted_publication_transition VALUES(?,?,?,?,?,?)').run(uuid(1),uuid(2),candidateSha256,
    iso(1100),iso(1500),JSON.stringify({outcome:'accepted',workerVersion:uuid(2),generation,routingVersion}));
  for(const event of ['claimed','promotion-intent','activation-intent'])
    db.prepare('INSERT INTO hosted_publication_transition_event VALUES(?,?,?,?,?,?,NULL)').run(uuid(1),iso(1100),uuid(2),candidateSha256,event,iso(1200));
  const control={prepare:sql=>({bind:(...args)=>({first:()=>db.prepare(sql).get(...args)??null})})};
  const cloud={readDeployment:()=>uuid(2),readLatestVersion:()=>uuid(3),
    readDeploymentHistory:()=>[{id:uuid(55),version:uuid(2),createdAt:1250,operation:'Promote the certified catalogue generation'},
      {id:uuid(54),version:uuid(1),createdAt:700}],
    readLedger:()=>({epoch:4,generation,manifestSha256:generation,pending:0}),
    readVersion:id=>{
      const release=id===uuid(2)?successor:recovery;
      const bindings=Object.entries({PUBLIC_CATALOGUE_GENERATION:release.generation,PUBLICATION_ASSET_SHA256:release.assetSha256,
        PUBLICATION_SITEMAP_SHA256:release.sitemapSha256,PUBLICATION_EXPIRES_AT:'80000',PUBLICATION_WORKER_FIRST:'1'})
        .map(([name,text])=>({type:'plain_text',name,text}));
      bindings.push({type:'assets',name:'ASSETS'},{type:'d1',name:'VISIBILITY',id:uuid(300)});
      return {resources:{bindings,script:{handlers:['fetch'],etag:release.workerContentEtag},
        script_runtime:{assets:{raw_run_worker_first:true,serve_directly:false}}}};
    }};
  const input={control,cloud,key,config,bridgeConfig,routePin,candidateSha256,deploymentId:uuid(55),
    active:{...successor,routingVersion},clock:()=>3000};
  const serving={active:input.active,successor:{...input.active,generation:hash(bridgeDocuments),
    projectionSha256:bridgeDocuments.sourceDigest},denied,
    plan:{manifest:bridgeDocuments,manifestSha256:hash(bridgeDocuments),generation:hash(bridgeDocuments),
      expectedActive:input.active.generation}};
  const bridge={kind:'acknowledged-withdrawal-v1',candidateSha256,deploymentId:uuid(55),routePin,
    incumbent:old.cloudflareRouting,recovery:fallback.cloudflareRouting,applicationBuild:old.applicationBuild};
  const queue={...db.prepare('SELECT * FROM hosted_publication_candidate').get(),accepted:iso(1500)};
  return {input,db,pin:{...input,mode:'verify-pin',serving,bridge,queue}};
}

test('the accepted bridge proves only its exact nested serving plan and never signs',async t=>{
  const {pin,db}=fixture(t);
  db.exec('PRAGMA query_only=ON');
  assert.equal((await verifyServingBridgePin(pin)).candidateSha256,pin.bridge.candidateSha256);
  for(const change of [
    a=>a.mode='sign-and-queue',a=>a.queue.accepted=null,a=>a.queue.signature=hash(8),
    a=>a.serving.plan.manifest.servingPlanSha256=hash(8),a=>a.serving.denied.pop(),
    a=>a.serving.successor.sitemapSha256=hash(8),a=>a.serving.successor.projectionSha256=a.serving.active.projectionSha256,
    a=>a.bridge.recovery.pin=hash(8),a=>a.bridge.candidateSha256=hash(8),a=>a.bridge.routePin=hash(8)
  ]){
    const f=fixture(t);
    change(f.pin);
    await assert.rejects(verifyServingBridgePin(f.pin));
  }
});

test('only an acknowledged bridge proves a serving upload predecessor',async t=>{
  const {input}=fixture(t);
  const receipt=await verifyBridgePredecessor(input);
  assert.equal(receipt.latestUpload,uuid(3));
  assert.equal(receipt.generation,input.active.generation);
});
test('reject signed queue tampering, unresolved or partial journal and different denial evidence',async t=>{
  for(const sql of [
    "UPDATE hosted_publication_candidate SET body=body||' '",
    "UPDATE hosted_publication_transition SET accepted_utc=NULL,receipt=NULL",
    "UPDATE hosted_publication_transition SET receipt=json_set(receipt,'$.outcome','private-rehearsal')",
    "UPDATE hosted_publication_transition SET receipt=json_set(receipt,'$.routingVersion','wrong')",
    "DELETE FROM hosted_publication_transition_event WHERE event='promotion-intent'",
    'DELETE FROM source_hidden_game','DELETE FROM visibility_denied_games',
    "UPDATE source_mutation_barrier SET outcome='unknown'"
  ]){
    const {input,db}=fixture(t);
    db.exec(sql);
    await assert.rejects(verifyBridgePredecessor(input));
  }
});
test('fail closed on upload, deployment, routing, ledger and expiry drift',async t=>{
  for(const change of [
    a=>a.active.assetSha256=hash(71),a=>a.deploymentId=uuid(53),a=>a.routePin=hash(53),
    a=>a.cloud.readDeployment=()=>uuid(1),a=>a.cloud.readLedger=()=>({pending:1}),
    a=>a.clock=()=>80000,a=>a.cloud.readLatestVersion=()=>uuid(50),a=>a.config.catalogueDatabaseId=uuid(302),
    a=>{const read=a.cloud.readLedger;let reads=0;a.cloud.readLedger=()=>++reads===1?read():{pending:1}},
    a=>{let reads=0;a.cloud.readLatestVersion=()=>++reads===1?uuid(3):uuid(4)}
  ]){
    const {input}=fixture(t);
    change(input);
    await assert.rejects(verifyBridgePredecessor(input));
  }
});
