import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { hostedPublicationSchema } from './hosted-publication.mjs';
import { migrationDigest as hash } from './reconcile-current-data.mjs';
import { cloudflareRouteIdentity } from './cloudflare-routing.mjs';
import { buildCloudflareTransition } from './cloudflare-transition.mjs';
import { buildGatewayApproval, switchWithdrawalGateway } from './cloudflare-gateway-switch.mjs';

const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const roles=['GATEWAY','ORIGIN','SHELL','OWNER','SEARCH','EXPLORE'];
function fixture(t) {
  const zoneId='b'.repeat(32),accountId='a'.repeat(32),applicationBuild=hash(0);
  function route(signedOrigin,n){
    const workers=Object.fromEntries(roles.map((role,i)=>[role,{name:'verdictgames-'+role.toLowerCase()+(i?'-'+n:''),
      version:uuid(n+i),etag:hash(n+i)}]));
    return {accountId,applicationBuild,cloudflareRouting:{zoneId,workers,pin:hash(n),runtimePin:hash(n+1),signedOrigin}};
  }
  const old=route(hash(1),10);
  const active={generation:hash(1),workerVersion:uuid(1),routingVersion:cloudflareRouteIdentity(old),expiresAt:80000,epoch:4};
  const manifest={incumbentWithdrawal:{baseGeneration:active.generation},withdrawalRoutingHandoff:{to:active.routingVersion},
    artifacts:{static:hash(7)}};
  const generation=hash(manifest);
  const successor={...active,generation,epoch:6,workerVersion:uuid(2),assetSha256:hash(7)};
  const recovery={...successor,generation:hash(3),workerVersion:uuid(3)};
  const candidate={active,successor,scopedWithdrawalRecovery:recovery,withdrawal:{targets:[{}]},
    retireExpiredServing:hash(6),kind:'generation',from:1000,until:70000,
    plan:{manifest,generation,manifestSha256:generation,expectedActive:active.generation}};
  const opened={candidate,id:hash(candidate)};
  const next=route(generation,20),back=route(hash(3),30);
  const routePin=hash(buildCloudflareTransition(opened,{active:old,successor:next,recovery:back}));
  const config={...old,visibilityDatabaseId:uuid(99),cloudflareWithdrawal:{applicationBuild,successor:next.cloudflareRouting,recovery:back.cloudflareRouting}};
  const approval=buildGatewayApproval(opened,config,routePin,uuid(90),2000,60000);
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const sql of hostedPublicationSchema)db.exec(sql);
  db.prepare('INSERT INTO hosted_publication_candidate VALUES(1,?,?,?)').run(opened.id,JSON.stringify(candidate),'fixture');
  const claim=new Date(1500).toISOString();
  db.prepare('INSERT INTO hosted_publication_transition VALUES(?,?,?,?,NULL,NULL)').run(uuid(1),uuid(2),opened.id,claim);
  for(const event of ['claimed','promotion-intent','activation-intent'])
    db.prepare('INSERT INTO hosted_publication_transition_event VALUES(?,?,?,?,?,?,NULL)').run(uuid(1),claim,uuid(2),opened.id,event,claim);
  const control={prepare:sql=>({bind:(...args)=>({first:()=>db.prepare(sql).get(...args)})})};
  const readToken='read'.repeat(8),writeToken='test'.repeat(8);
  const versions=id=>[{version_id:id,percentage:100}];
  const deployments=[{id:uuid(90),versions:versions(uuid(10))}];
  const state={posts:0,deployments,db,now:3500};
  const send=async(input,init)=>{
    assert.equal(init.redirect,'manual');
    const url=new URL(input),path=url.pathname;
    const live=deployments.length===2;
    if(url.hostname!=='api.cloudflare.com'){
      assert.equal(init.headers?.Authorization,undefined);
      assert.equal(init.method,'HEAD');
      const headers={'cache-control':'private, no-store','content-type':'text/html','x-verdict-build':applicationBuild};
      if(url.hostname==='verdict.games')return new Response(null,{status:308,headers:{...headers,location:'https://www.verdict.games/'}});
      return new Response(null,{status:path==='/about'||live?200:503,headers});
    }
    const reply=(result,result_info)=>Response.json({result,result_info,success:true});
    if(init.method==='POST'){
      state.posts++;
      assert.equal(init.headers.Authorization,'Bearer '+writeToken);
      assert.equal(path,'/client/v4/accounts/'+accountId+'/workers/scripts/verdictgames-gateway/deployments');
      const body=JSON.parse(init.body);
      assert.equal(body.strategy,'percentage');
      assert.deepEqual(body.versions,versions(uuid(20)));
      if(!state.drop)deployments.unshift({...body,id:uuid(91),created_on:new Date(state.now).toISOString()});
      if(state.lost)throw Error('interrupted');
      return reply({id:uuid(91)});
    }
    assert.equal(init.headers.Authorization,'Bearer '+readToken);
    if(path.endsWith('/domains'))return reply(['verdict.games','www.verdict.games'].map(hostname=>({
      hostname,service:approval.gateway,zone_id:zoneId,environment:'production'})),{page:1,total_count:2});
    if(path.endsWith('/routes'))return reply([]);
    if(path.endsWith(zoneId))return reply({id:zoneId,account:{id:accountId},status:'active',paused:false,name:'verdict.games'});
    if(path.endsWith('/subdomain'))return reply({enabled:false,previews_enabled:false});
    const name=path.split('/scripts/')[1].split('/')[0];
    if(name==='verdictgames-shared-catalogue-admission'){
      if(path.endsWith('/deployments'))return reply({deployments:[{versions:versions(uuid(95))}]});
      assert.ok(path.endsWith('/versions/'+uuid(95)));
      const fields={PUBLIC_CATALOGUE_GENERATION:generation,READ_ADMISSION_GENERATION:generation,
        ADMISSION_RECOVERY_GENERATION:recovery.generation,ADMISSION_PAIR_EXPIRES:String(Date.now()+900000),
        SHELL_GROUP_VISIBILITY:'1',SHELL_METERED_PROBES:'1'};
      return reply({id:uuid(95),resources:{bindings:[
        ...Object.entries(fields).map(([name,text])=>({name,text,type:'plain_text'})),
        {name:'LOCAL',type:'durable_object_namespace',class_name:'CatalogueReadAdmission',namespace_id:'d'.repeat(32)},
        {name:'VISIBILITY',type:'d1',id:uuid(99)}]}});
    }
    if(name===approval.gateway&&path.endsWith('/deployments'))return reply({deployments});
    const route=(name.endsWith('-20')||path.endsWith(uuid(20))?next:old).cloudflareRouting;
    const role=roles.find(r=>route.workers[r].name===name);
    const w=route.workers[role];
    if(path.endsWith('/deployments'))return reply({deployments:[{versions:versions(w.version)}]});
    assert.ok(path.endsWith('/versions/'+w.version));
    const bindings=Object.entries({RELEASE_PIN:route.pin,PUBLIC_CATALOGUE_GENERATION:route.signedOrigin,
      READ_ADMISSION_GENERATION:route.signedOrigin}).map(([name,text])=>({name,text,type:'plain_text'}));
    if(['SEARCH','EXPLORE','OWNER','SHELL'].includes(role))bindings.push(
        ...(role==='SHELL'?[{name:'SHELL_BYTES',type:'assets'},
          {name:'APP_SHELL_MANIFEST',type:'plain_text',text:'a'.repeat(64)},
          {name:'PUBLIC_SHELL_MANIFEST',type:'plain_text',text:'b'.repeat(64)},
          {name:'SHELL_FIRST_ISSUED',type:'plain_text',text:String(Math.floor(Date.now()/60000)*60000-60000)},
          {name:'SHELL_LAST_EXPIRES',type:'plain_text',text:String(Math.floor(Date.now()/60000)*60000+420000)},
          {name:'FROZEN_LEASE_PIN',type:'plain_text',text:'c'.repeat(64)}]
          :[{name:'FROZEN_LEASE_PIN',type:'plain_text',text:'c'.repeat(64)}]),
      {type:'plain_text',name:'SHELL_GROUP_VISIBILITY',text:'1'},
      {type:'durable_object_namespace',name:'READ_ADMISSION',class_name:'CatalogueReadAdmission',namespace_id:'d'.repeat(32)});
    if(role==='GATEWAY')bindings.push({type:'assets',name:'APP_RUNTIME_BYTES'},
      {type:'plain_text',name:'APP_RUNTIME_PIN',text:route.runtimePin});
    for(const svc of role==='GATEWAY'?roles.slice(1):role==='ORIGIN'?['SIGNED_CATALOGUE']:role==='SHELL'?['APP','OWNER']:['APP'])
      bindings.push({type:'service',name:svc,environment:'production',service:svc==='SIGNED_CATALOGUE'
        ?'verdictgames-offline-scoped-preview':route.workers[svc==='APP'?'ORIGIN':svc].name});
    return reply({id:w.version,resources:{script:{etag:w.etag},bindings,script_runtime:{
      assets:{raw_run_worker_first:true,serve_directly:false}}}});
  };
  const args={config,opened,approval,approvalPin:hash(approval),routePin,control,send,readToken,writeToken,clock:()=>state.now,wait:async()=>{},
    hold:({batchSha256})=>({batchSha256,rows:1,deadline:60000}),cloud:{readDeployment:()=>uuid(2),
      readLedger:()=>({generation,manifestSha256:generation,epoch:6,pending:0})}};
  return {state,args,run:()=>switchWithdrawalGateway(args)};
}

test('pending certificate proof cannot send a gateway write or use an ordinary withdrawal',async t=>{
  const {args,state,run}=fixture(t);
  args.resumeCertificate=true;
  await assert.rejects(run());
  args.reconcileDeployment=uuid(91);
  delete args.writeToken;
  await assert.rejects(run());
  assert.equal(state.posts,0);
});
test('single gateway deployment requires exact predecessor and independent readback',async t=>{
  const {run,state}=fixture(t);
  assert.equal((await run()).reconciled,false);
  assert.equal((await run()).reconciled,true);
  assert.equal(state.posts,1);
});
test('readback-only gateway reconciliation forbids missing proof or changed deployment',async t=>{
  const {args,state,run}=fixture(t);
  args.reconcileDeployment=uuid(91);
  await assert.rejects(run());
  assert.equal(state.posts,0);
  delete args.reconcileDeployment;
  await run();
  args.reconcileDeployment=uuid(93);
  await assert.rejects(run());
  args.reconcileDeployment=state.deployments[0].id;
  delete args.writeToken;
  args.hold=()=>assert.fail('unexpected write');
  assert.equal((await run()).reconciled,true);
  assert.equal(state.posts,1);
});
test('lost response permits read-only reconciliation and never a second POST',async t=>{
  for(const drop of [true,false]){
    const {run,state}=fixture(t);
    Object.assign(state,{lost:true,drop});
    await assert.rejects(run(),/interrupted/);
    if(drop)await assert.rejects(run());
    else assert.equal((await run()).reconciled,true);
    assert.equal(state.posts,1);
  }
});
test('reject changed permit, journal, predecessor, source fence or window without dispatch',async t=>{
  for(const change of [
    a=>a.approvalPin=hash(77),a=>a.routePin=hash(88),a=>a.hold=()=>null,
    a=>a.cloud.readDeployment=()=>uuid(1),a=>a.cloud.readLedger=()=>({pending:1}),
    (_,s)=>s.db.exec("DELETE FROM hosted_publication_transition_event WHERE event='activation-intent'"),
    (_,s)=>s.deployments[0].id=uuid(93),(_,s)=>s.now=60000,
    (_,s)=>s.db.exec("UPDATE hosted_publication_transition SET accepted_utc='already',receipt='{}'"),
    (_,s)=>s.db.exec('DELETE FROM hosted_publication_candidate')
  ]){
    const {args,state,run}=fixture(t);
    change(args,state);
    await assert.rejects(run());
    assert.equal(state.posts,0);
  }
});
test('concurrent dispatchers cannot both consume the same promotion proof',async t=>{
  const {state,run}=fixture(t);
  const results=await Promise.allSettled([run(),run()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(state.posts,1);
});

test('allow propagation once and recheck the approval and deployment before public probes',async t=>{
  for(const fault of ['deadline','changed deployment','pending withdrawal','none']){
    const {args,state,run}=fixture(t);
    let waits=0;
    args.wait=async ms=>{
      assert.equal(state.posts,1);
      assert.equal(ms,10000);
      waits++;
      state.now+=ms;
      if(fault==='deadline')state.now=args.approval.until;
      if(fault==='changed deployment')state.deployments[0].id=uuid(92);
      if(fault==='pending withdrawal'){
        const ledger=args.cloud.readLedger();
        args.cloud.readLedger=()=>({...ledger,pending:1});
      }
    };
    if(fault==='none'){
      await run();
      delete args.writeToken;
      assert.equal((await run()).reconciled,true);
    }else await assert.rejects(run);
    assert.equal(waits,1);
    assert.equal(state.posts,1);
  }
});
