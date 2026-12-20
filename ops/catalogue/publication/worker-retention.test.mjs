import test from 'node:test';
import assert from 'node:assert/strict';
import {workerInventory,workerCapacity,planWorkerReuse,reviewWorkerRetirement,isolatedWorkerGroups} from './worker-retention.mjs';

function fixture(count=87){
  const slots=['a','b','c','d'].map(ch=>ch.repeat(12));
  const gateway='verdictgames-held-test-gateway';
  const ids=[gateway,...slots.flatMap(slot=>['account','origin','shell','owner','search','explore']
    .map(role=>'verdictgames-r'+slot+'-'+role))];
  while(ids.length<count)ids.push('other-'+ids.length);
  const versions=slots.map((slot,i)=>({id:'00000000-0000-4000-8000-00000000000'+i,
    services:ids.filter(x=>x.includes(slot)&&!x.endsWith('-account'))}));
  const staged={};
  for(const [i,lane] of ['successor','recovery'].entries()){
    const workers={GATEWAY:{name:gateway,version:versions[i].id}};
    for(const name of ids.filter(x=>x.includes(slots[i]))){
      const role=name.split('-').at(-1);
      workers[role==='account'?'PRIVATE_APPLICATION':role.toUpperCase()]={name};
    }
    staged[lane]={workers};
  }
  return {inventory:{ids,versions,retained:versions.map(x=>x.id),gateway,live:versions[0].id,accountId:'1'.repeat(32)},
    staged,pins:{successor:'e'.repeat(64),recovery:'f'.repeat(64)}};
}

test('account capacity counts unrelated scripts and retains indirect account dependencies',()=>{
  const f=fixture();
  const report=workerCapacity(f.inventory,f.staged);
  assert.equal(report.freshPairs,1);
  assert.deepEqual(report.unreferenced,[]);
  const plan=planWorkerReuse(f);
  assert.equal(plan.remaining,1);
  assert.equal(plan.jobs.length,12);
  assert.ok(plan.jobs.every(job=>!job.reuse));
  assert.throws(()=>planWorkerReuse(fixture(89)));
  f.pins.successor='c'.repeat(64);
  assert.throws(()=>planWorkerReuse(f));
});

test('recycling complete isolated groups requires matching inventory and no retained gateway references',()=>{
  const f=fixture(100);
  f.inventory.versions.length=f.inventory.retained.length=2;
  const {inventoryPin,unreferenced}=workerCapacity(f.inventory,f.staged);
  f.isolated=unreferenced.map(slot=>({slot,inventoryPin,privateOnly:true,externalReferences:0,pending:false}));
  assert.equal(planWorkerReuse(f).additional,0);
  for(const patch of [{privateOnly:false},{externalReferences:1},{pending:true},{inventoryPin:'other'}]){
    const edited=structuredClone(f);
    Object.assign(edited.isolated[0],patch);
    assert.throws(()=>planWorkerReuse(edited));
  }
  f.inventory.ids.push('new-script');
  assert.throws(()=>planWorkerReuse(f));
});

test('inventory refuses partial gateway history and changes during inspection',async()=>{
  const {inventory:v}=fixture();
  let scans=0;
  const read=async(path,opts)=>{
    assert.equal(opts.method,'GET');
    if(path.endsWith('/scripts'))return {success:true,result:v.ids.map(id=>({id}))};
    if(path.endsWith('/deployments'))return {success:true,result:{deployments:[{versions:[{percentage:100,version_id:v.live}]}]}};
    if(path.endsWith('per_page=100'))return {success:true,result:{items:v.versions},result_info:{total_count:v.versions.length+(++scans>2?1:0)}};
    const version=v.versions.find(x=>path.endsWith(x.id));
    return {success:true,result:{id:version.id,resources:{bindings:version.services.map(service=>({type:'service',service}))}}};
  };
  const first=await workerInventory({...v,read});
  assert.equal(first.ids.length,87);
  scans=1;
  await assert.rejects(workerInventory({...v,read}));
  await assert.rejects(workerInventory({...v,read}));
});

test('a retirement review covers every obsolete gateway reference and cannot select the current pair',()=>{
  const f=fixture(100);
  const slots=['c','d'].map(c=>c.repeat(12));
  const review=reviewWorkerRetirement({...f,slots});
  f.retirement={slots,reviewPin:review.reviewPin};
  assert.throws(()=>planWorkerReuse(f));
  f.isolated=slots.map(slot=>({slot,inventoryPin:review.inventoryPin,privateOnly:true,externalReferences:0,pending:false}));
  const plan=planWorkerReuse(f);
  assert.deepEqual(plan.retiredVersions,f.inventory.retained.slice(2));
  assert.equal(plan.additional,0);
  for(const protectedSlot of ['a','b']){
    assert.throws(()=>reviewWorkerRetirement({...f,slots:[protectedSlot.repeat(12),slots[0]]}));
  }
  f.inventory.versions[2].services.push(f.inventory.versions[3].services[0]);
  assert.throws(()=>planWorkerReuse(f));
});

import {planStagingBindings,approvedStagingConfigs} from './stage-private-bindings.mjs';
function stageFixture(){
  const f=fixture(100);
  const slots=['c','d'].map(x=>x.repeat(12));
  const review=reviewWorkerRetirement({...f,slots});
  f.retirement={slots,reviewPin:review.reviewPin};
  f.staged.successor.signedOrigin='a'.repeat(64);
  f.staged.recovery.signedOrigin='b'.repeat(64);
  f.incoming={at:100,domainTargets:[],services:f.inventory.ids.slice(1).map(name=>({
    name,refs:[],version:f.inventory.live,enabled:false,previews:false
  }))};
  f.zones={at:100,zones:1,routed:[]};
  f.queue={at:100,accepted:true,pending:false,live:f.inventory.live,generation:f.staged.successor.signedOrigin,standby:f.staged.recovery.signedOrigin};
  f.isolated=isolatedWorkerGroups({...f,retirement:review,now:120});
  f.pair={};
  for(const [lane,pin] of Object.entries(f.pins)){
    const name=r=>'verdictgames-r'+pin.slice(0,12)+'-'+r;
    const stage={generation:pin,applicationBuild:'7'.repeat(64),pin};
    const configs={};
    for(const role of ['account','origin','owner','shell','explore','search','gateway']){
      const services=role==='account'?[]:role==='gateway'?['shell','owner','search','explore','origin'].map(r=>[r.toUpperCase(),name(r)]):
        role==='origin'?[['SIGNED_CATALOGUE','verdictgames-offline-scoped-preview'],['PRIVATE_APPLICATION',name('account')]]:
          [['APP',name('origin')],...(role==='shell'?[['OWNER',name('owner')]]:[])];
      configs[role]={name:role==='gateway'?f.inventory.gateway:name(role),workers_dev:false,preview_urls:false,
        vars:{RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:pin},observability:{enabled:false},
        services:services.map(([binding,service])=>({binding,service}))};
    }
    f.pair[lane]={stage,configs};
  }
  return f;
}

test('protected binding replacement updates both complete private graphs without changing originals',()=>{
  const f=stageFixture();
  const original=structuredClone(f.pair);
  const plan=planStagingBindings(f);
  const approval={pin:plan.planPin,inventoryPin:plan.allocation.inventoryPin,from:100,until:200};
  const jobs=approvedStagingConfigs(f,approval,120);
  assert.equal(jobs.length,14);
  assert.equal(jobs.filter(j=>j.action==='upload-version-only').length,2);
  for(const lane of ['recovery','successor']){
    const group=jobs.filter(j=>j.lane===lane);
    const names=new Set(group.map(j=>j.config.name));
    for(const {config} of group)for(const {service} of config.services){
      assert.ok(names.has(service)||service==='verdictgames-offline-scoped-preview');
    }
  }
  assert.deepEqual(f.pair,original);
  assert.throws(()=>approvedStagingConfigs({...f,queue:undefined},approval,120));
  assert.throws(()=>approvedStagingConfigs({...f,zones:{...f.zones,routed:[jobs[0].config.name]}},approval,120));
  assert.throws(()=>approvedStagingConfigs(f,approval,200));
  assert.throws(()=>approvedStagingConfigs(f,{...approval,pin:'bad'},120));
  f.pair.successor.configs.origin.services[1].service=f.pair.recovery.configs.account.name;
  assert.throws(()=>planStagingBindings(f));
});

test('retired slots require every live dependency, all zone routes and the accepted queue', async()=>{
  const {isolatedWorkerGroups}=await import('./worker-retention.mjs');
  const {inventory,staged}=fixture(99);
  staged.successor.signedOrigin='a'.repeat(64);
  staged.recovery.signedOrigin='b'.repeat(64);
  const retirement=reviewWorkerRetirement({inventory,staged,slots:['c'.repeat(12),'d'.repeat(12)]});
  const now=500000;
  const incoming={at:now,domainTargets:[],services:inventory.ids.slice(1).map(name=>({
    name,refs:[],version:inventory.live,enabled:false,previews:false
  }))};
  const zones={at:now,zones:1,routed:[]};
  const queue={at:now,accepted:true,pending:false,live:inventory.live,generation:staged.successor.signedOrigin,standby:staged.recovery.signedOrigin};
  const input={inventory,staged,retirement,incoming,zones,queue,now};
  const target=retirement.groups[0].services[0];
  const targetWorker=x=>x.incoming.services.find(s=>s.name===target);
  assert.equal(isolatedWorkerGroups(input).length,2);
  for(const change of [x=>x.incoming.services.pop(),x=>x.incoming.services[0].refs.push(target),
    x=>x.zones.routed.push(target),x=>x.incoming.domainTargets.push(target),
    x=>targetWorker(x).previews=true,x=>targetWorker(x).enabled=true,x=>x.now+=300000,
    x=>x.queue.accepted=false,x=>x.queue.pending=true,x=>x.queue.live=inventory.retained[1],
    x=>x.retirement.groups[0].retireGatewayVersions.pop()]){
    const x=structuredClone(input);change(x);
    assert.throws(()=>isolatedWorkerGroups(x));
  }
});

test('account isolation suppresses private settings and refuses partial evidence or a concurrent claim',async()=>{
  const {inspectWorkerIsolation}=await import('./worker-retention.mjs');
  const {inventory:v,staged}=fixture(25);
  v.ids.sort();
  for(const item of v.versions)item.services.sort();
  staged.successor.signedOrigin='a'.repeat(64);
  staged.recovery.signedOrigin='b'.repeat(64);
  const slots=['c','d'].map(x=>x.repeat(12));
  let mode,reads;
  const read=async(path,opts)=>{
    assert.equal(opts.method,'GET');
    assert.equal(opts.redirect,'error');
    const ok=result=>({success:true,result});
    if(path.endsWith('/scripts'))return ok(v.ids.map(id=>({id})));
    if(path.endsWith('/settings'))return ok({bindings:[{name:'private',type:'plain_text',text:'NEVER_SERIALIZE'}]});
    if(path.endsWith('/subdomain'))return ok({enabled:false,previews_enabled:mode==='preview'});
    if(path.endsWith('/domains'))return ok([]);
    if(path.startsWith('/zones?'))return {...ok([{id:'e'.repeat(32),account:{id:v.accountId}}]),result_info:{total_count:mode==='partial'?2:1}};
    if(path.endsWith('/routes'))return ok(mode==='route'?[{script:'verdictgames-r'+slots[0]+'-account'}]:[]);
    if(path.endsWith('/deployments'))return ok({deployments:[{versions:[{percentage:100,version_id:v.live}]}]});
    if(path.endsWith('per_page=100'))return {...ok({items:v.versions}),result_info:{total_count:v.versions.length}};
    const version=v.versions.find(x=>path.endsWith(x.id));
    return ok({id:version.id,resources:{bindings:version.services.map(service=>({type:'service',service}))}});
  };
  const readQueue=async()=>({at:10,accepted:true,pending:mode==='claim'&&++reads>1,live:v.live,
    generation:staged.successor.signedOrigin,standby:staged.recovery.signedOrigin});
  const run=()=>inspectWorkerIsolation({read,readQueue,inventory:v,staged,slots,clock:()=>20});
  const result=await run();
  assert.equal(result.isolated.length,2);
  assert.ok(!JSON.stringify(result).includes('NEVER_SERIALIZE'));
  for(mode of ['partial','preview','route','claim']){reads=0;await assert.rejects(run());}
});

test('sealed pair supplies plain bindings only and preserves the private admission graph', async()=>{
  const {releasePairConfigs}=await import('./stage-private-bindings.mjs');
  const f=stageFixture();
  const runtime=[],lanes=[];
  for(const {stage,configs} of Object.values(f.pair)){
    runtime.push({manifest:{generation:stage.generation},receipt:{build:stage.applicationBuild},
      runtimePin:'1'.repeat(64),pin:stage.pin});
    lanes.push(Object.fromEntries(Object.entries(configs).map(([role,c])=>
      [role,{bindings:c.vars,name:'other',workers_dev:true,routes:['*'],build:{command:'unexpected'}}])));
  }
  const make=()=>releasePairConfigs({result:{runtime},lanes});
  const pair=make();
  f.inventory.gateway='verdictgames-held-9a158de8-gateway';
  f.inventory.ids[0]=f.inventory.gateway;
  for(const lane of Object.values(f.staged))lane.workers.GATEWAY.name=f.inventory.gateway;
  const review=reviewWorkerRetirement({...f,slots:f.retirement.slots});
  f.retirement.reviewPin=review.reviewPin;
  f.isolated=isolatedWorkerGroups({...f,retirement:review,now:120});
  const plan=planStagingBindings({...f,pair});
  assert.equal(plan.allocation.additional,0);
  for(const {configs} of Object.values(pair)){
    for(const cfg of Object.values(configs)){
      assert.equal(cfg.workers_dev,false);
      assert.equal(cfg.preview_urls,false);
      assert.ok(!cfg.routes&&!cfg.build&&cfg.name!=='other');
    }
    assert.equal(configs.shell.assets.binding,'SHELL_BYTES');
    assert.equal(configs.gateway.assets.binding,'APP_RUNTIME_BYTES');
    assert.equal(configs.owner.durable_objects.bindings[0].script_name,'verdictgames-shared-catalogue-admission');
  }
  lanes[1].origin.bindings.RELEASE_PIN='9'.repeat(64);
  assert.throws(make);
});

test('isolation refresh accepts only this operation’s verified version changes',async()=>{
  const {renewIsolation,stagePrivatePair}=await import('./stage-private-pair.mjs');
  const f=stageFixture();
  const evidence=structuredClone(f);
  const service=evidence.incoming.services.find(s=>s.name.includes(f.retirement.slots[0]));
  service.version='11111111-1111-4111-8111-111111111111';
  const receipt={name:service.name,version:service.version};
  assert.throws(()=>renewIsolation(f,evidence,[],121));
  assert.equal(renewIsolation(f,evidence,[receipt],121),300100);
  assert.throws(()=>renewIsolation(f,evidence,[receipt,receipt],121));
  assert.throws(()=>renewIsolation(f,evidence,[receipt],300100));
  evidence.queue.pending=true;
  assert.throws(()=>renewIsolation(f,evidence,[receipt],121));
  let wrote=false;
  await assert.rejects(stagePrivatePair({archive:{sample:true},deploy:()=>{wrote=true;}}),/Unverified private/);
  assert.equal(wrote,false);
});

test('private deployment readback rejects changed script, extra credentials and preview links',async()=>{
  const {verifyPrivateBindings}=await import('./stage-private-pair.mjs');
  const id='11111111-1111-4111-8111-111111111111';
  const input={config:{name:'verdictgames-r111111111111-search',vars:{PIN:'a'}},role:'search',after:true,
    subdomain:{enabled:false,previews_enabled:false},settings:{observability:{enabled:false}},
    deployment:{versions:[{percentage:100,version_id:id}]},expected:id,
    version:{id,resources:{script:{etag:'1'.repeat(64)},bindings:[{type:'plain_text',name:'PIN',text:'a'}]}}};
  assert.equal(verifyPrivateBindings(input).version,id);
  for(const patch of [{expected:'2'.repeat(36)},{subdomain:{enabled:false,previews_enabled:true}},
      {settings:{logpush:true}},{role:'gateway'}])assert.throws(()=>verifyPrivateBindings({...input,...patch}));
  input.version.resources.bindings.push({type:'secret_text',name:'EXTRA'});
  assert.throws(()=>verifyPrivateBindings(input));
});

test('one-use private dispatch binds the exact owner, lifetime, build head and full archive',async()=>{
  const {privateRequest}=await import('./restage-hosted-pair.mjs');
  const {createHash}=await import('node:crypto');
  const pin='3'.repeat(64);
  const base={from:100,until:10000,run:999,head:'a'.repeat(40),plan:pin,
    receipt:{artifactSha256:pin,rendered:{full:true,expires:10000000},pages:5000000},
    review:{slots:['b'.repeat(12),'c'.repeat(12)],reviewPin:pin,versionsPin:pin}};
  const env=request=>{
    const raw=JSON.stringify(request);
    return {GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR_ID:'175027490',GITHUB_TRIGGERING_ACTOR:'owner',
      GITHUB_ACTOR:'owner',GITHUB_RUN_ATTEMPT:'1',GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',
      GITHUB_REF:'refs/heads/main',GITHUB_SHA:base.head,CATALOGUE_PUBLISHER_ENABLED:'false',
      CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',PRIVATE_PAIR_REQUEST:raw,
      CATALOGUE_PAIR_PRIVATE_ONCE:createHash('sha256').update(raw).digest('hex')};
  };
  assert.deepEqual(privateRequest(env(base),120),base);
  for(const patch of [{GITHUB_ACTOR_ID:'363931734'},{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_EVENT_NAME:'schedule'},
    {CATALOGUE_PAIR_PRIVATE_ONCE:''},{GITHUB_SHA:'b'.repeat(40)},{PAIR_FEED_SLOT:'unexpected'},
    {CATALOGUE_SCOPED_PUBLICATION_HOLD:'false'}])assert.throws(()=>privateRequest({...env(base),...patch},120));
  for(const patch of [{from:121},{until:120},{until:3600101},{run:'--help'},
    {receipt:{...base.receipt,rendered:{full:false}}}])assert.throws(()=>privateRequest(env({...base,...patch}),120));
  const {privateVersionDeploy}=await import('./private-version-upload.mjs');
  const transport=privateVersionDeploy({});
  await assert.rejects(()=>transport({name:'verdictgames-held-9a158de8-gateway'}),/Invalid private/);
});

test('inventory follows retained gateway history past 100 versions and rejects truncation',async()=>{
  const {inventory:v}=fixture(25);
  const versions=Array.from({length:101},(_,i)=>({...v.versions[i%4],id:'00000000-0000-4000-8000-'+String(i).padStart(12,'0')}));
  let changed=false;
  const read=async path=>{
    const ok=result=>({success:true,result});
    if(path.endsWith('/scripts'))return ok(v.ids.map(id=>({id})));
    if(path.endsWith('/deployments'))return ok({deployments:[{versions:[{percentage:100,version_id:v.live}]}]});
    if(path.endsWith('per_page=100')){
      const page=path.includes('page=2&')?2:1;
      return {...ok({items:versions.slice((page-1)*100,page*100)}),result_info:{total_count:101+(changed&&page===2?1:0),page}};
    }
    const v1=versions.find(x=>path.endsWith(x.id));
    return ok({id:v1.id,resources:{bindings:v1.services.map(service=>({type:'service',service}))}});
  };
  assert.equal((await workerInventory({...v,read})).versions.length,101);
  changed=true;
  await assert.rejects(workerInventory({...v,read}));
});

test('rotation pins the account and refuses active or unexpired resources',async()=>{
  const {nextRetirement}=await import('./paired-renewal-policy.mjs');
  const {migrationDigest}=await import('./reconcile-current-data.mjs');
  const {inventory,staged}=stageFixture();
  const policy={names:migrationDigest(inventory.ids),ring:[['a','b'],['c','d'],['e','f']].map(pair=>pair.map(s=>s.repeat(12)))};
  let expiry=1700000000000;
  const read=async path=>{
    assert.match(path,/verdictgames-r(?:c{12}|d{12})-/);
    if(path.endsWith('/deployments'))return {success:true,result:{deployments:[{versions:[{version_id:inventory.live,percentage:100}]}]}};
    return {success:true,result:{id:inventory.live,resources:{bindings:[
      {name:'SHELL_LAST_EXPIRES',type:'plain_text',text:String(expiry)},
      {name:'PUBLIC_CATALOGUE_GENERATION',type:'plain_text',text:'e'.repeat(64)}]}}};
  };
  const run=()=>nextRetirement({inventory,staged,policy,read,now:1700000000001});
  assert.deepEqual((await run()).slots,policy.ring[1]);
  expiry++;
  await assert.rejects(run());
  expiry--;
  inventory.ids.push('unexpected');
  await assert.rejects(run());
});

test('unattended rotation requires owner policy, independent enable digest and pinned code',async()=>{
  const {renewalPolicy}=await import('./paired-renewal-policy.mjs');
  const {createHash}=await import('node:crypto');
  const pin='7'.repeat(64);
  const policy={kind:'frozen-pair-rotation-v1',head:'a'.repeat(40),application:pin,static:pin,source:pin,controls:pin,
    table:pin,denied:pin,names:pin,epoch:4,ring:[['a','b'],['c','d'],['e','f']].map(pair=>pair.map(s=>s.repeat(12)))};
  const raw=JSON.stringify(policy);
  const env={GITHUB_ACTIONS:'true',GITHUB_ACTOR:'runner',GITHUB_TRIGGERING_ACTOR:'runner',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',GITHUB_SHA:policy.head,
    CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',CATALOGUE_PUBLISHER_ENABLED:'false',
    GITHUB_WORKFLOW:'Prepare protected paired renewal',GITHUB_EVENT_NAME:'schedule',
    CATALOGUE_PAIR_POLICY:raw,CATALOGUE_PAIR_POLICY_ENABLED:createHash('sha256').update(raw).digest('hex')};
  const mode={full:true,leadHours:6};
  assert.deepEqual(renewalPolicy(env,mode),policy);
  for(const change of [{CATALOGUE_PAIR_POLICY_ENABLED:''},{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_SHA:'f'.repeat(40)},
    {CATALOGUE_PAIR_PRIVATE_ONCE:pin},{CATALOGUE_PAIR_PUBLIC_ONCE:pin},{PAIR_PUBLIC_REQUEST:'busy'},
    {RECOVER_CLOSED_PAGES:'true'},{CATALOGUE_GATEWAY_ONCE:'busy'},{GITHUB_EVENT_NAME:'workflow_dispatch'}])
    assert.throws(()=>renewalPolicy({...env,...change},mode));
  assert.throws(()=>renewalPolicy(env,{...mode,full:false}));
});
