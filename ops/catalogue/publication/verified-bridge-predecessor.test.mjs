import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {migrationDigest as hash} from './reconcile-current-data.mjs';
import {hostedPublicationSchema,publicationSignature} from './hosted-publication.mjs';
import {cloudflareRouteIdentity} from './cloudflare-routing.mjs';
import {buildCloudflareTransition} from './cloudflare-transition.mjs';
import {verifyBridgePredecessor,verifyServingBridgePin} from './verified-bridge-predecessor.mjs';

import {forwardActivationPlan} from './forward-approval.mjs';
import {verifyForwardGateway, verifyForwardActivation} from './forward-activation.mjs';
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

function recoveredFixture(t){
  const {pin,db}=fixture(t);
  const {control,cloud,bridge,config,queue}=pin;
  const c=JSON.parse(queue.body);
  const {successor,scopedWithdrawalRecovery:recovery}=c;
  const claim=db.prepare('SELECT claim_utc,accepted_utc,receipt FROM hosted_publication_transition').get();
  const next={...config,cloudflareRouting:bridge.recovery};
  const active={...recovery,routingVersion:cloudflareRouteIdentity(next)};
  const review={kind:'withdrawal-forward-recovery-review-v1',candidateId:bridge.candidateSha256,
    routePin:bridge.routePin,checkedAt:1520,until:c.until,claim:hash(claim),
    documentGeneration:hash(c.plan.manifest.bridgeDocuments),denials:c.plan.manifest.tombstonesSha256,
    current:{workerVersion:successor.workerVersion,generation:successor.generation,routingVersion:cloudflareRouteIdentity(config)},
    recovery:{workerVersion:active.workerVersion,generation:active.generation,routingVersion:active.routingVersion}};
  const approval=forwardActivationPlan(review,{from:1550,until:1900,catalogueDeployment:uuid(55),gatewayDeployment:uuid(57)});
  const approvalPin=hash(approval);
  bridge.forward={review,approval,approvalPin,successor:config.cloudflareRouting};
  bridge.deploymentId=uuid(56);
  db.prepare('INSERT INTO hosted_publication_transition VALUES(?,?,?,?,?,?)').run(uuid(2),uuid(3),bridge.candidateSha256,
    iso(1600),iso(1800),JSON.stringify({outcome:'accepted',generation:active.generation,workerVersion:uuid(3),
      routingVersion:active.routingVersion,forwardApproval:approvalPin}));
  for(const event of ['claimed','promotion-intent','activation-intent'])
    db.prepare('INSERT INTO hosted_publication_transition_event VALUES(?,?,?,?,?,?,?)').run(uuid(2),iso(1600),uuid(3),
      bridge.candidateSha256,event,iso(1601),event==='promotion-intent'?JSON.stringify({forwardApproval:approvalPin}):null);
  const history=[{id:uuid(56),version:uuid(3),createdAt:1700,operation:'Promote the certified catalogue generation'},
    ...cloud.readDeploymentHistory()];
  const ledger={...cloud.readLedger(),generation:active.generation,manifestSha256:active.generation};
  const live={...cloud,readLedger:()=>ledger,readDeployment:()=>uuid(3),readDeploymentHistory:()=>history};
  const serving={...pin.serving,active,successor:{...pin.serving.successor,routingVersion:active.routingVersion},
    plan:{...pin.serving.plan,expectedActive:active.generation}};
  return {input:{...pin,control,config:next,cloud:live,serving},history,db,ledger,
    probe:{opened:{candidate:c,id:bridge.candidateSha256},config:pin.bridgeConfig,routePin:bridge.routePin,approval,
      readToken:'r'.repeat(32),clock:()=>1600}};
}

test('forward predecessor requires both independently pinned acknowledged transitions',async t=>{
  const {input,db}=recoveredFixture(t);
  db.exec('PRAGMA query_only=ON');
  const result=await verifyServingBridgePin(input);
  assert.equal(result.generation,input.serving.active.generation);
  for(const alter of [
    f=>delete f.input.bridge.forward,
    f=>f.input.mode='sign-and-queue',
    f=>f.input.bridge.forward.review.claim=hash(19),
    f=>f.input.bridge.forward.approvalPin=hash(20),
    f=>f.input.bridge.forward.approval.from=1800,
    f=>f.history.pop(),
    f=>f.history[1].id=uuid(99),
    f=>f.history[0].version=uuid(2),
    f=>f.history[0].createdAt=1901,
    f=>f.ledger.pending=1,
    f=>f.db.exec("DELETE FROM hosted_publication_transition_event WHERE claim_utc='"+iso(1600)+"' AND event='claimed'"),
    f=>f.db.exec("UPDATE hosted_publication_transition_event SET proof=NULL"),
    f=>f.db.exec("UPDATE hosted_publication_transition SET receipt=json_set(receipt,'$.forwardApproval','x') WHERE predecessor='"+uuid(2)+"'"),
    f=>f.db.exec("UPDATE hosted_publication_transition SET receipt=NULL,accepted_utc=NULL WHERE predecessor='"+uuid(1)+"'"),
    f=>f.db.exec("UPDATE hosted_publication_transition SET receipt=NULL,accepted_utc=NULL WHERE predecessor='"+uuid(2)+"'"),
  ]){
    const f=recoveredFixture(t);
    alter(f);
    await assert.rejects(verifyServingBridgePin(f.input));
  }
});

test('forward approval binds the gateway history and cannot reuse the initial promotion',async t=>{
  const {probe,input}=recoveredFixture(t);
  const entries=[{id:uuid(57),annotations:{'workers/message':'Verdict Games gateway '+hash('first')},created_on:iso(1400),versions:[{version_id:uuid(20),percentage:100}]},
    {id:uuid(58),created_on:iso(700),versions:[{version_id:uuid(10),percentage:100}]}];
  const send=async(url,opts)=>{
    assert.equal(opts.method,'GET');
    assert.equal(opts.redirect,'error');
    assert.ok(url.endsWith('/workers/scripts/verdictgames-gateway/deployments?per_page=2'));
    return Response.json({success:true,result:{deployments:entries}});
  };
  assert.equal(await verifyForwardGateway({...probe,send}),hash(entries));
  entries[0].versions[0].percentage=90;
  await assert.rejects(verifyForwardGateway({...probe,send}));
  const {review,approval}=input.bridge.forward;
  assert.throws(()=>forwardActivationPlan(review,{...approval,until:2100}));
  await assert.rejects(verifyForwardActivation({...probe,review,approvalPin:hash('old')}),/activation pin/);
});
test('expired receipt is evidence only, restricted to a new static projection of the same seal',async t=>{
  function renewed(){
    const {pin,db}=fixture(t);
    db.exec('PRAGMA query_only=ON');
    pin.clock=()=>82000;
    pin.expiredPair={admission:80000};
    const {plan,successor}=pin.serving;
    plan.manifest.expiresAt=successor.expiresAt=110000;
    plan.manifest.artifacts.static=successor.assetSha256=hash(99999);
    plan.manifest.frozenDocumentsSha256=hash(222);
    plan.manifest.servingStaticCheckpointSha256=hash(333);
    plan.generation=plan.manifestSha256=successor.generation=hash(plan.manifest);
    return pin;
  }
  await verifyServingBridgePin(renewed());
  for(const change of [p=>delete p.expiredPair,p=>p.mode='sign-and-queue',p=>p.clock=()=>79999,
    p=>p.clock=()=>110000,p=>p.serving.denied.pop(),p=>p.serving.servingRollback={},
    p=>p.serving.plan.manifest.sourceDigest=hash(33),p=>p.serving.plan.manifest.artifacts.sitemap=hash(31),
    p=>p.serving.plan.manifest.servingPlanSha256=hash(19)]){
    const p=renewed();
    change(p);
    p.serving.plan.generation=p.serving.plan.manifestSha256=p.serving.successor.generation=hash(p.serving.plan.manifest);
    await assert.rejects(verifyServingBridgePin(p));
  }
});

import {refreshedBridgeRollback} from './refreshed-bridge-rollback.mjs';
const fixtureHashes=id=>({'sitemap.xml':hash(id)});
const fixtureDocuments=id=>({kind:'frozen-documents-v1',projectionDigest:hash(id+100)});
function repeatFixture(t,early=false){
  const {pin,db}=fixture(t);
  const {key,cloud,bridge}=pin;
  const releases=JSON.parse(pin.queue.body);
  const {denied,source}=releases;
  const prior=releases.plan.manifest;
  const documents=prior.bridgeDocuments;
  delete documents.servingSourceWithdrawal.priorSettlement;
  Object.assign(documents.servingSourceWithdrawal,{before:'4',sourceXid:'5',sealedControlsSha256:hash(45)});
  documents.artifacts.d1=hash(55);
  prior.expiresAt=documents.expiresAt=900;
  const frozen=(n,generation)=>{
    const config=route(n,generation);
    config.cloudflareRouting.freezeControls=source.controlsSha256;
    config.cloudflareRouting.workers.PRIVATE_APPLICATION={name:'verdictgames-app-'+n,version:uuid(n+7),etag:hash(n+7)};
    return config;
  };
  const old=frozen(10,hash(prior));
  const active={...releases.successor,workerVersion:uuid(1),expiresAt:900,generation:hash(prior),routingVersion:cloudflareRouteIdentity(old)};
  source.projectionSha256=documents.sourceDigest;
  const issue=(active,prev,expiresAt,from,id,predecessor)=>{
    const manifest={...prev,expiresAt,artifacts:{...prev.artifacts,static:hash(fixtureHashes(early?2:id))},
      frozenDocumentsSha256:hash(fixtureDocuments(id)),servingStaticCheckpointSha256:hash(id+200)};
    const generation=hash(manifest);
    const successor={...active,assetSha256:manifest.artifacts.static,generation,expiresAt,
      projectionSha256:manifest.sourceDigest,workerVersion:uuid(id),workerContentEtag:hash(id+20)};
    const candidate={kind:'generation',from,until:from+1000,source,denied,active,successor,canaries:{runtime:true},
      recoveryPredecessor:predecessor,plan:{manifest,generation,manifestSha256:generation,expectedActive:active.generation}};
    const previousBridge=prev===documents?prior:prev;
    candidate.servingRollback={previousBridge,...refreshedBridgeRollback(previousBridge,candidate),
      ...(prev===documents?{}:{tableGeneration:active.generation})};
    Object.assign(candidate.servingRollback.release,{workerVersion:uuid(id+1),workerContentEtag:hash(id+21)});
    return candidate;
  };
  const candidate=issue(active,documents,early?800000:80000,1000,2,hash(571));
  const {successor,servingRollback:{release}}=candidate;
  const config=frozen(20,successor.generation),recovery=frozen(30,release.generation);
  const routingVersion=cloudflareRouteIdentity(config);
  const id=hash(candidate),body=JSON.stringify(candidate),signature=publicationSignature(body,key);
  Object.assign(bridge,{incumbent:old.cloudflareRouting,recovery:recovery.cloudflareRouting,candidateSha256:id,
    routePin:hash(buildCloudflareTransition({candidate,id},{active:old,successor:config,recovery}))});
  db.prepare('UPDATE hosted_publication_candidate SET candidate_sha256=?,body=?,signature=?').run(id,body,signature);
  db.prepare('UPDATE hosted_publication_transition_event SET candidate_sha256=?').run(id);
  db.prepare('UPDATE hosted_publication_transition SET candidate_sha256=?,receipt=?').run(id,
    JSON.stringify({outcome:'reconciled',generation:successor.generation,workerVersion:uuid(2),routingVersion}));
  cloud.readLedger=()=>({epoch:4,generation:successor.generation,manifestSha256:successor.generation,pending:0});
  const read=cloud.readVersion;
  cloud.readVersion=worker=>{
    const lane=worker===uuid(2)?successor:release;
    const result=read(worker);
    result.resources.script.etag=lane.workerContentEtag;
    for(const binding of result.resources.bindings){
      if(binding.name==='PUBLICATION_EXPIRES_AT')binding.text=String(lane.expiresAt);
      if(binding.name==='PUBLIC_CATALOGUE_GENERATION')binding.text=lane.generation;
      if(binding.name==='PUBLICATION_ASSET_SHA256')binding.text=lane.assetSha256;
    }
    return result;
  };
  cloud.readLatestVersion=()=>uuid(4);
  return {...pin,config,mode:'sign-and-queue',clock:()=>early?81501:82000,expiredPair:early?{admission:800000,pages:750000,live:true}:{admission:80000},
    queue:{...pin.queue,body,signature,candidate_sha256:id},
    serving:{...issue({...successor,routingVersion},candidate.plan.manifest,early?1000000:100000,81500,4,id),...(early?{predecessorPages:750000}:{})}};
}

test('repeat restore requires an acknowledged frozen pair, live marker identity and unchanged source',async t=>{
  const pin=repeatFixture(t);
  assert.equal((await verifyServingBridgePin(pin)).candidateSha256,pin.bridge.candidateSha256);
  for(const edit of [p=>p.serving.servingRollback.tableGeneration=hash(6),p=>p.serving.recoveryPredecessor=hash(77),
    p=>p.serving.plan.manifest.artifacts.d1=hash(8),p=>p.bridge.routePin=hash(11),p=>p.cloud.readLatestVersion=()=>uuid(3),
    p=>p.cloud.readVersion=()=>null,p=>p.serving.active.routingVersion='cf_'+hash(49),p=>p.bridge.deploymentId=uuid(9)]){
    const changed=repeatFixture(t);
    edit(changed);
    await assert.rejects(verifyServingBridgePin(changed));
  }
});

test('offline regeneration refuses missing acknowledgement, mismatched inputs and invalid time horizons',async t=>{
  const {requireFrozenInputs}=await import('./prepare-frozen-pair.mjs');
  const pin=repeatFixture(t);
  const prior=JSON.parse(pin.queue.body);
  const {generation,expiresAt,workerVersion}=prior.successor;
  const receipt={outcome:'reconciled',generation,workerVersion,acceptedGeneration:generation,
    routingVersion:pin.serving.active.routingVersion,staticCheckpoint:'static-provider-checkpoint-accepted'};
  const previous={release:{generation,expiresAt},frozenDocuments:fixtureDocuments(2)};
  const args={receipt,prior,previous,hashes:fixtureHashes(2),now:60000,expiresAt:86400000};
  assert.equal(requireFrozenInputs(args).generation,generation);
  for(const change of [a=>a.receipt.outcome='staged',a=>a.receipt.workerVersion=uuid(10),
    a=>a.receipt.acceptedGeneration=hash(2),a=>delete a.receipt.staticCheckpoint,
    a=>a.previous.release.generation=hash(10),a=>a.previous.frozenDocuments.kind='other',
    a=>a.hashes={},a=>a.expiresAt=a.now+86400001,a=>a.expiresAt=expiresAt+3600000]){
    const modified=structuredClone(args);
    change(modified);
    assert.throws(()=>requireFrozenInputs(modified));
  }
});

test('live signing needs a separate unexpired lease, exact table, source and signed window',async t=>{
  const pin=repeatFixture(t,true);
  assert.equal((await verifyServingBridgePin(pin)).candidateSha256,pin.bridge.candidateSha256);
  for(const change of [p=>p.clock=()=>82500,p=>p.clock=()=>81499,p=>p.expiredPair.live=false,
    p=>p.expiredPair.pages--,p=>p.serving.servingRollback.tableGeneration=hash(7),
    p=>p.serving.source.complete=false,p=>p.serving.successor.epoch++,
    p=>p.serving.until=450000,p=>p.cloud.readLatestVersion=()=>uuid(3)]){
    const input=repeatFixture(t,true);
    change(input);
    await assert.rejects(verifyServingBridgePin(input));
  }
});

test('live read-only qualification precedes both uploads and demands the incumbent latest',async t=>{
  const pin=repeatFixture(t,true);
  pin.mode='verify-pin';
  delete pin.serving.successor.workerVersion;
  delete pin.serving.servingRollback.release.workerVersion;
  await assert.rejects(verifyServingBridgePin(pin));
  pin.cloud.readLatestVersion=()=>uuid(2);
  assert.equal((await verifyServingBridgePin(pin)).candidateSha256,pin.bridge.candidateSha256);
});

test('encrypted route continuation is bound to one accepted live pair and cannot authorize another',async t=>{
  const {sealAcceptedRoutes,readAcceptedRoutes}=await import('./accepted-pair-routes.mjs');
  const {serving:candidate}=repeatFixture(t,true);
  const {active,successor,servingRollback,source}=candidate;
  const frozen=(n,generation)=>{
    const config=route(n,generation);
    config.cloudflareRouting.freezeControls=source.controlsSha256;
    config.cloudflareRouting.workers.PRIVATE_APPLICATION={name:'verdictgames-app-'+n,version:uuid(n+7),etag:hash(n+7)};
    return config;
  };
  const held=frozen(20,active.generation);
  const next=frozen(40,successor.generation),fallback=frozen(50,servingRollback.release.generation);
  const staged={successor:next.cloudflareRouting,recovery:fallback.cloudflareRouting};
  const opened={candidate,id:hash(candidate)};
  const routePin=hash(buildCloudflareTransition(opened,{active:held,successor:next,recovery:fallback}));
  const receipt={outcome:'accepted',workerVersion:successor.workerVersion,generation:successor.generation,
    routingVersion:cloudflareRouteIdentity(next)};
  const key=Buffer.alloc(32,8).toString('base64');
  const pairedRoutes=sealAcceptedRoutes({opened,held,staged,routePin,receipt,key});
  const claim={candidate_sha256:opened.id,claim_utc:new Date(81500).toISOString(),accepted_utc:new Date(81700).toISOString(),
    receipt:JSON.stringify({...receipt,pairedRoutes})};
  const args={opened,claim,key,base:held};
  assert.deepEqual(readAcceptedRoutes(args),{held,staged,routePin});
  assert.throws(()=>readAcceptedRoutes({...args,key:Buffer.alloc(32,9).toString('base64')}));
  assert.throws(()=>readAcceptedRoutes({...args,claim:{...claim,candidate_sha256:hash(8)}}));
  assert.throws(()=>readAcceptedRoutes({...args,base:{...held,accountId:'other'}}));
  claim.receipt=JSON.stringify({...receipt,pairedRoutes,routingVersion:active.routingVersion});
  assert.throws(()=>readAcceptedRoutes(args));
});

test('a closed page lease needs a fresh matching signed intent under the still-active certificate',async t=>{
  const recovered=()=>{
    const pin=repeatFixture(t,true);
    Object.assign(pin.serving,{closedPages:true,predecessorPages:81000});
    Object.assign(pin.expiredPair,{closedPages:true,pages:81000});
    return pin;
  };
  const pin=recovered();
  assert.equal((await verifyServingBridgePin(pin)).candidateSha256,pin.bridge.candidateSha256);
  for(const change of [p=>delete p.serving.closedPages,p=>delete p.expiredPair.closedPages,
    p=>p.expiredPair.pages--,p=>p.serving.predecessorPages++,p=>p.serving.successor.epoch++,
    p=>p.serving.until=p.serving.active.expiresAt,p=>p.clock=()=>p.serving.active.expiresAt]){
    const changed=recovered();
    change(changed);
    await assert.rejects(verifyServingBridgePin(changed));
  }
});
