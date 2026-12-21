import test from "node:test";
import assert from "node:assert/strict";
import { shellRenewalPin, withdrawalRoute, buildCloudflareTransition, verifyCloudflareTransition } from "./cloudflare-transition.mjs";
import { cloudflareRouteIdentity } from "./cloudflare-routing.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
const hash = n => migrationDigest(String(n));
function config(generation, n) {
  const workers = Object.fromEntries(["GATEWAY","ORIGIN","SHELL","OWNER","SEARCH","EXPLORE"].map((role,i) =>
    [role,{name:"verdictgames-"+role.toLowerCase()+(role==="GATEWAY"?"":"-"+n),version:uuid(n+i),etag:hash(n+i)}]));
  return {accountId:"a".repeat(32),cloudflareRouting:{zoneId:"b".repeat(32),workers,
    signedOrigin:generation,runtimePin:hash(n),pin:hash(n+1)}};
}
function fixture() {
  const first = config(hash(0),10);
  first.applicationBuild=hash(111);
  const active = {generation:hash(0),workerVersion:uuid(1),epoch:1,expiresAt:5000,
    routingVersion:cloudflareRouteIdentity(first)};
  const manifest = {incumbentWithdrawal:{baseGeneration:active.generation},artifacts:{static:hash(3)},
    withdrawalRoutingHandoff:{from:"dpl_fixture",to:active.routingVersion}};
  const generation = migrationDigest(manifest);
  const successor = {...active, generation, workerVersion:uuid(2),epoch:3,assetSha256:hash(3),sitemapSha256:hash(4),
    projectionSha256:hash(5),sourceControlsSha256:hash(6)};
  const scopedWithdrawalRecovery = {...successor,generation:hash(7),workerVersion:uuid(3)};
  const candidate = {kind:"generation",active,successor,scopedWithdrawalRecovery,from:1000,until:2000,
    retireExpiredServing:hash(8),withdrawal:{targets:[{id:uuid(9)}]},
    plan:{manifest,expectedActive:active.generation,generation,manifestSha256:generation}};
  const opened = {candidate,id:migrationDigest(candidate)};
  const configs = {active:first,successor:config(generation,20),recovery:config(hash(7),30)};
  const pin = migrationDigest(buildCloudflareTransition(opened,configs));
  return {opened,configs,pin};
}

test("page gap carries only the pinned predecessor deadline through route verification",()=>{
  const {opened,configs} = fixture();
  opened.candidate.closedPages=true;
  opened.id=migrationDigest(opened.candidate);
  const pin=migrationDigest(buildCloudflareTransition(opened,configs));
  const route=phase=>verifyCloudflareTransition(opened,configs,pin,phase,1000);
  assert.equal(route('active').expiresAt,5000);
  for(const phase of ['successor','recovery'])assert.equal(route(phase).expiresAt,undefined);
  opened.candidate.active.expiresAt++;
  opened.id=migrationDigest(opened.candidate);
  assert.throws(()=>route('active'));
});

test("detached routing pins bind all releases without modifying signed manifest or predecessor",()=>{
  const {opened,configs,pin} = fixture();
  const before = structuredClone(opened);
  for(const phase of Object.keys(configs)){
    const route = verifyCloudflareTransition(opened,configs,pin,phase,1000);
    assert.deepEqual(route,{generation:configs[phase].cloudflareRouting.signedOrigin,
      routingVersion:cloudflareRouteIdentity(configs[phase])});
  }
  assert.deepEqual(opened,before);
  for(const [phase,now] of [["successor",999],["active",2000],["recovery",2001],["other",1001],["active",NaN]])
    assert.throws(()=>verifyCloudflareTransition(opened,configs,pin,phase,now));
  assert.throws(()=>verifyCloudflareTransition(opened,configs,hash(88),"active",1000));
});

test("a drifted config or candidate invalidates even an unchanged phase",()=>{
  for(const phase of ["active","successor","recovery"]){
    const {opened,configs,pin} = fixture();
    configs[phase].cloudflareRouting.workers.SEARCH.version = uuid(88);
    assert.throws(()=>verifyCloudflareTransition(opened,configs,pin,"active",1000));
    const f = fixture();
    f.opened.candidate[phase==="recovery"?"scopedWithdrawalRecovery":phase].workerVersion = uuid(88);
    f.opened.id = migrationDigest(f.opened.candidate);
    assert.throws(()=>verifyCloudflareTransition(f.opened,f.configs,pin,"active",1000));
  }
});

test("reject invalid transitions even at proof construction",()=>{
  for(const change of [
    (c,r)=>r.recovery.accountId="c".repeat(32),
    (c,r)=>r.successor.cloudflareRouting.workers.GATEWAY.name="verdictgames-other",
    (c,r)=>r.recovery.cloudflareRouting.workers.GATEWAY.version=r.active.cloudflareRouting.workers.GATEWAY.version,
    (c,r)=>r.successor.cloudflareRouting.workers.SHELL.name=r.recovery.cloudflareRouting.workers.ORIGIN.name,
    (c,r)=>r.successor.cloudflareRouting.zoneId="d".repeat(32),
    (c,r)=>delete r.successor.cloudflareRouting.runtimePin,
    (c,r)=>r.recovery.cloudflareRouting.signedOrigin=c.successor.generation,
    c=>c.plan.manifest.artifacts.static=hash(9),
    c=>c.scopedWithdrawalRecovery.workerVersion=c.active.workerVersion,
    c=>c.scopedWithdrawalRecovery.projectionSha256=hash(9),
    c=>c.successor.routingVersion="dpl_unknown",
    c=>delete c.withdrawal
  ]){
    const {opened,configs}=fixture();
    change(opened.candidate,configs);
    opened.id=migrationDigest(opened.candidate);
    assert.throws(()=>buildCloudflareTransition(opened,configs));
  }
});

test('resolve only exact signed releases through independent owner pin, without config injection',()=>{
  const {opened,configs,pin}=fixture();
  const config={...configs.active,workerOrigin:'https://trusted.workers.dev',
    cloudflareWithdrawal:{applicationBuild:configs.active.applicationBuild,
      successor:configs.successor.cloudflareRouting,recovery:configs.recovery.cloudflareRouting,
      workerOrigin:'https://untrusted.invalid'}};
  for(const [phase,release] of Object.entries({active:opened.candidate.active,successor:opened.candidate.successor,
      recovery:opened.candidate.scopedWithdrawalRecovery})){
    const resolved=withdrawalRoute(config,opened,pin,release,1400);
    assert.equal(resolved.phase,phase);
    assert.equal(resolved.config.workerOrigin,config.workerOrigin);
    assert.equal(resolved.pins.routingVersion,cloudflareRouteIdentity(configs[phase]));
    assert.throws(()=>withdrawalRoute(config,opened,pin,{...release,epoch:20},1400));
    assert.throws(()=>withdrawalRoute(config,opened,undefined,release,1400));
    assert.throws(()=>withdrawalRoute(config,opened,pin,release,2000));
  }
  config.cloudflareWithdrawal.applicationBuild=hash(462);
  assert.throws(()=>withdrawalRoute(config,opened,pin,opened.candidate.active,1400));
  assert.equal(withdrawalRoute({}, {candidate:{}},undefined,undefined,0), null);
});

test('protected handoff accepts only the matching private route and isolated staged versions',async()=>{
  const {attachHeldRoutes}=await import('./cloudflare-transition.mjs');
  const {opened,configs,pin}=fixture();
  const held={...configs.active,sourceProjectRef:'x'.repeat(20)};
  const base={accountId:held.accountId,sourceProjectRef:held.sourceProjectRef,
    workerName:'verdictgames-offline-scoped-preview',catalogueDatabaseId:'original',vercelProjectId:'legacy'};
  const stages={successor:configs.successor.cloudflareRouting,recovery:configs.recovery.cloudflareRouting};
  const config=attachHeldRoutes(base,held,stages);
  for(const key of Object.keys(base)) assert.equal(config[key],base[key]);
  assert.equal(withdrawalRoute(config,opened,pin,opened.candidate.successor,1000).phase,'successor');
  assert.ok(!Object.hasOwn(base,'cloudflareRouting'));
  assert.throws(()=>attachHeldRoutes(config,held,stages));
  assert.throws(()=>attachHeldRoutes(base,{...held,sourceProjectRef:'z'.repeat(20)},stages));
  assert.throws(()=>attachHeldRoutes(base,held,{...stages,accountId:base.accountId}));
  assert.throws(()=>attachHeldRoutes(base,held,{...stages,recovery:stages.successor}));
  const split=structuredClone(stages);
  const service=n=>({name:'verdictgames-private-'+n,version:uuid(n),etag:hash(n)});
  split.successor.workers.PRIVATE_APPLICATION=service(200);
  assert.throws(()=>attachHeldRoutes(base,held,split));
  split.recovery.workers.PRIVATE_APPLICATION=service(201);
  const paired=attachHeldRoutes(base,held,split);
  assert.throws(()=>withdrawalRoute(paired,opened,pin,opened.candidate.successor,1000));
  split.recovery.workers.PRIVATE_APPLICATION.secret='forbidden';
  assert.throws(()=>attachHeldRoutes(base,held,split));
  const changed=structuredClone(stages);
  changed.recovery.workers.OWNER.version=uuid(2026);
  assert.throws(()=>withdrawalRoute(attachHeldRoutes(base,held,changed),opened,pin,opened.candidate.active,1000));
  changed.recovery.workers.OWNER.secret='forbidden';
  assert.throws(()=>attachHeldRoutes(base,held,changed));
});
test('read-only bridge requires both controls, a complete signed frozen source and an independent route approval',()=>{
  const {opened,configs,pin}=fixture();
  const c=opened.candidate;
  c.source={kind:'frozen-projection',complete:true,controlsSha256:hash(6),projectionSha256:hash(5)};
  c.plan.manifest.sourceDigest=hash(5);
  c.plan.manifest.bridgeDocuments={};
  const gen=migrationDigest(c.plan.manifest);
  c.plan.generation=c.plan.manifestSha256=c.successor.generation=configs.successor.cloudflareRouting.signedOrigin=gen;
  opened.id=migrationDigest(c);
  for(const [i,phase] of ['successor','recovery'].entries()){
    const route=configs[phase].cloudflareRouting;
    route.workers.PRIVATE_APPLICATION={name:'verdictgames-account-'+i,version:uuid(90+i),etag:hash(90+i)};
    route.freezeControls=hash(6);
  }
  const proof=migrationDigest(buildCloudflareTransition(opened,configs));
  assert.throws(()=>verifyCloudflareTransition(opened,configs,pin,'successor',1001));
  verifyCloudflareTransition(opened,configs,proof,'successor',1001);
  const renewed=structuredClone(configs),acceptedShells={};
  for(const [i,lane] of ['successor','recovery'].entries()){
    const shell=renewed[lane].cloudflareRouting.workers.SHELL;
    acceptedShells[lane]={version:shell.version,etag:shell.etag};
    Object.assign(shell,{version:uuid(201+i),etag:hash(201+i)});
  }
  const after=buildCloudflareTransition(opened,renewed);
  const both=shellRenewalPin(buildCloudflareTransition(opened,configs),after);
  const detached={...configs.active,cloudflareWithdrawal:{applicationBuild:configs.active.applicationBuild,
    successor:renewed.successor.cloudflareRouting,recovery:renewed.recovery.cloudflareRouting,acceptedShells}};
  const resolve=pin=>withdrawalRoute(detached,opened,pin,c.successor,1001);
  assert.equal(resolve(both).acceptedRoutingVersion,cloudflareRouteIdentity(configs.successor));
  assert.equal(resolve(both).pins.routingVersion,cloudflareRouteIdentity(renewed.successor));
  for(const pin of [proof,migrationDigest(after)]) assert.throws(()=>resolve(pin));
  for(const edit of [()=>acceptedShells.recovery.etag=hash(800),()=>acceptedShells.successor.name='other',
    ()=>renewed.successor.cloudflareRouting.workers.OWNER.version=uuid(501)]){
    const saved=structuredClone(detached.cloudflareWithdrawal);
    edit();
    assert.throws(()=>resolve(both));
    Object.assign(acceptedShells,saved.acceptedShells);
  }
  delete configs.recovery.cloudflareRouting.freezeControls;
  assert.throws(()=>buildCloudflareTransition(opened,configs));
  configs.recovery.cloudflareRouting.freezeControls=hash(6);
  for(const changes of [{kind:'dirty-projection'},{controlsSha256:hash(33)},{complete:false}]){
    const altered={...c,source:{...c.source,...changes}};
    assert.throws(()=>buildCloudflareTransition({candidate:altered,id:migrationDigest(altered)},configs));
  }
});
test('accepted route reconstruction is read-only and requires a live certificate and journal proof',async()=>{
  const {acceptedBridgeRoutes}=await import('./verified-bridge-predecessor.mjs');
  const {opened,configs,pin}=fixture();
  const held={...configs.active,sourceProjectRef:'x'.repeat(20)};
  const base={accountId:held.accountId,sourceProjectRef:held.sourceProjectRef,workerName:'verdictgames-offline-scoped-preview'};
  const staged={successor:configs.successor.cloudflareRouting,recovery:configs.recovery.cloudflareRouting};
  const bridge={kind:'acknowledged-withdrawal-v1',candidateSha256:opened.id,incumbent:held.cloudflareRouting,
    recovery:staged.recovery,applicationBuild:held.applicationBuild,routePin:pin};
  const {workerVersion,generation}=opened.candidate.successor;
  const claim={candidate_sha256:opened.id,claim_utc:new Date(1200).toISOString(),accepted_utc:new Date(1500).toISOString(),
    receipt:JSON.stringify({outcome:'reconciled',workerVersion,generation,routingVersion:cloudflareRouteIdentity(configs.successor)})};
  const input={mode:'verify-pin',base,held,staged,bridge,routePin:pin,opened,claim,clock:()=>3000};
  const routes=acceptedBridgeRoutes(input);
  assert.deepEqual(routes.live.cloudflareRouting,staged.successor);
  assert.deepEqual(routes.recovery.cloudflareRouting,staged.recovery);
  assert.equal(routes.live.cloudflareWithdrawal,undefined);
  for(const changes of [{mode:'sign-and-queue'},{routePin:hash(432)},{clock:()=>5000},{clock:()=>1300},
    {claim:{...claim,accepted_utc:null}},{claim:{...claim,receipt:'{}'}},{claim:{...claim,claim_utc:new Date(2010).toISOString()}},
    {bridge:{...bridge,applicationBuild:hash(1)}},{bridge:{...bridge,forward:{}}}])
    assert.throws(()=>acceptedBridgeRoutes({...input,...changes}));
});
