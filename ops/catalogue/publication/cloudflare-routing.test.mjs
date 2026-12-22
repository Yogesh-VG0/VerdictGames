import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyPairIngress,verifyHeldWithdrawalIngress,verifyPrivateBindings,verifyPrivateStagedBindings,cloudflareRouteIdentity,validRoutingVersion} from './cloudflare-routing.mjs';
import {publicationCanaries,verifyPublicationRouting,readRoutingCredential} from './hosted-publication-adapters.mjs';

const token='test_'.repeat(8);
function fixture(){
  const accountId='a'.repeat(32),zoneId='b'.repeat(32),pin='c'.repeat(64);
  const roles=['GATEWAY','ORIGIN','SEARCH','EXPLORE','OWNER','SHELL'];
  const workers=Object.fromEntries(roles.map((role,i)=>[role,{name:'verdictgames-'+role.toLowerCase(),
    version:'00000000-0000-4000-8000-00000000000'+i,etag:String(i).repeat(64)}]));
  const config={accountId,visibilityDatabaseId:'11111111-1111-4111-8111-111111111111',cloudflareRouting:{zoneId,pin,workers},workerOrigin:'https://edge.workers.dev'};
  const domains=['verdict.games','www.verdict.games'].map(hostname=>({hostname,service:workers.GATEWAY.name,zone_id:zoneId,environment:'production'}));
  const state={routes:[],domains,info:{page:1,total_count:2},disabled:false,requests:0};
  const send=async(input,init)=>{
    const url=new URL(input);
    assert.equal(init.redirect,'manual');
    if(url.host==='www.verdict.games'){
      assert.deepEqual(init.headers,{Accept:'text/html'});
      return new Response(null,{status:state.down?503:200,headers:{'content-type':'text/html; charset=utf-8'}});
    }
    if(url.host==='verdict.games'){
      assert.equal(init.headers,undefined);
      return new Response(null,{status:308,headers:{location:'https://www.verdict.games/','cache-control':'no-store'}});
    }
    assert.equal(url.origin,'https://api.cloudflare.com');
    assert.equal(init.headers.Authorization,'Bearer '+token);
    assert.equal(init.method,'GET');
    const p=url.pathname;
    const reply=result=>Response.json({success:true,result});
    if(p.endsWith('/domains'))return Response.json({success:true,result:state.domains,result_info:state.info});
    if(p.endsWith('/routes'))return reply(state.routes);
    if(p.endsWith(zoneId))return reply({id:zoneId,account:{id:accountId},name:'verdict.games',status:'active',paused:false});
    if(p.includes('/verdictgames-shared-catalogue-admission/')){
      const id='11111111-1111-4111-8111-111111111111';
      if(p.endsWith('/deployments'))return reply({deployments:[{versions:[{version_id:id,percentage:100}]}]});
      if(p.endsWith('/subdomain'))return reply({enabled:false,previews_enabled:false});
      const fields={PUBLIC_CATALOGUE_GENERATION:'d'.repeat(64),READ_ADMISSION_GENERATION:'d'.repeat(64),
        ADMISSION_RECOVERY_GENERATION:'b'.repeat(64),ADMISSION_PAIR_EXPIRES:String(Date.now()+900000),
        SHELL_METERED_PROBES:'1',SHELL_GROUP_VISIBILITY:'1',...state.authority};
      return reply({id,resources:{bindings:[
        ...Object.entries(fields).map(([name,text])=>({name,text,type:'plain_text'})),
        {name:'LOCAL',type:'durable_object_namespace',namespace_id:'9'.repeat(32),class_name:'CatalogueReadAdmission'},
        {name:'VISIBILITY',type:'d1',id}]}});
    }
    const role=Object.keys(workers).find(r=>p.includes('/'+workers[r].name+'/'));
    const w=workers[role];
    if(p.endsWith('/subdomain'))return reply({enabled:state.disabled,previews_enabled:false});
    if(p.endsWith('/deployments')){
      const drift=++state.requests>6&&state.drift;
      const deployed=role==='GATEWAY'&&state.incumbent?state.incumbent:w.version;
      return reply({deployments:[{versions:[{percentage:state.split?90:100,version_id:drift?'other':deployed}]}]});
    }
    assert.ok(p.endsWith('/versions/'+w.version));
    if(role==='GATEWAY')state.readGateway=w.version;
    const bindings=[{name:'RELEASE_PIN',type:'plain_text',text:state.pin??pin}];
    for(const name of role==='GATEWAY'?roles.slice(1):['ORIGIN','PRIVATE_APPLICATION'].includes(role)?[]:role==='SHELL'?['APP','OWNER']:['APP']){
      bindings.push({name,type:'service',service:state.service??workers[name==='APP'?'ORIGIN':name].name,environment:'production'});
    }
    if(role==='ORIGIN'&&state.signed){
      bindings.push({type:'plain_text',name:'PUBLIC_CATALOGUE_GENERATION',text:state.signed});
      bindings.push({type:'service',name:'SIGNED_CATALOGUE',service:state.destination??'verdictgames-offline-scoped-preview',environment:'production'});
    }
    if(state.runtime){
      if(role!=='ORIGIN')bindings.push({type:'plain_text',name:'PUBLIC_CATALOGUE_GENERATION',text:state.signed});
      if(['SEARCH','EXPLORE','SHELL'].includes(role))
        bindings.push({type:'plain_text',name:'READ_ADMISSION_GENERATION',text:state.signed});
      if(role==='GATEWAY')bindings.push({type:'plain_text',name:'APP_RUNTIME_PIN',text:state.runtime},
        {type:'assets',name:'APP_RUNTIME_BYTES'});
      if(state.incumbent&&['SEARCH','EXPLORE','OWNER','SHELL'].includes(role))bindings.push(
        ...(role==='SHELL'?[{name:'SHELL_BYTES',type:'assets'},
          {name:'APP_SHELL_MANIFEST',type:'plain_text',text:'a'.repeat(64)},
          {name:'PUBLIC_SHELL_MANIFEST',type:'plain_text',text:'b'.repeat(64)},
          {name:'SHELL_FIRST_ISSUED',type:'plain_text',text:String(Math.floor(Date.now()/60000)*60000-60000)},
          {name:'SHELL_LAST_EXPIRES',type:'plain_text',text:String(Math.floor(Date.now()/60000)*60000+420000)},
          {name:'FROZEN_LEASE_PIN',type:'plain_text',text:'c'.repeat(64)}]
          :[{name:'FROZEN_LEASE_PIN',type:'plain_text',text:'c'.repeat(64)}]),
        {name:'SHELL_GROUP_VISIBILITY',type:'plain_text',text:'1'},
        {name:'READ_ADMISSION',type:'durable_object_namespace',namespace_id:'9'.repeat(32),class_name:'CatalogueReadAdmission'});
      state.change?.(role,bindings);
    }
    return reply({id:w.version,resources:{script:{etag:state.etag??w.etag},bindings,
      script_runtime:{assets:{raw_run_worker_first:true,serve_directly:false}}}});
  };
  return {config,state,send};
}

test('private preflight reads the undeployed gateway while the incumbent remains at 100%',async()=>{
  async function check(patch={}){
    const first=fixture(), next=fixture();
    for(const [i,{config,state}] of [first,next].entries()){
      state.domains=[];
      state.info.total_count=0;
      config.cloudflareRouting.signedOrigin=state.signed=(i?'d':'a').repeat(64);
      config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
    }
    const {workers}=next.config.cloudflareRouting;
    for(const [role,w] of Object.entries(workers)){
      w.version=w.version.replace(/^0/,'1');
      if(role!=='GATEWAY')w.name+='-next';
    }
    next.state.incumbent=first.config.cloudflareRouting.workers.GATEWAY.version;
    Object.assign(next.state,patch);
    let sweeps=0;
    const send=async(input,init)=>{
      const current=sweeps<2?first:next;
      if(new URL(input).pathname.endsWith('/domains'))sweeps++;
      return current.send(input,init);
    };
    const result=await verifyPrivateStagedBindings(next.config,first.config,token,send);
    assert.equal(first.state.readGateway,next.state.incumbent);
    assert.equal(next.state.readGateway,workers.GATEWAY.version);
    assert.equal(next.state.requests,12);
    return result;
  }
  assert.deepEqual(await check(),{privateOnly:true,stagedGateway:true,services:6});
  await assert.rejects(check({authority:{ADMISSION_PAIR_EXPIRES:'1700000000000'}}),/drift/);
  for(const [field,value] of [['SHELL_LAST_EXPIRES','1700000000000'],['SHELL_FIRST_ISSUED','9999999999999'],
    ['SHELL_LAST_EXPIRES','9999999999999'],['SHELL_FIRST_ISSUED','']]){
    await assert.rejects(check({change(role,b){if(role==='SHELL')b.find(v=>v.name===field).text=value}}),/drift/);
  }
  await assert.rejects(check({change(role,b){if(role==='SEARCH')b.pop()}}),/drift/);
  await assert.rejects(check({change(role,b){if(role==='EXPLORE')b.at(-1).namespace_id='f'.repeat(32)}}),/drift/);
  await assert.rejects(check({change(role,b){if(role==='OWNER')b.find(v=>v.name==='FROZEN_LEASE_PIN').text='f'.repeat(64)}}),/drift/);
  await assert.rejects(check({change(role,b){if(role==='SHELL')b.find(v=>v.name==='SHELL_BYTES').name='PUBLIC'}}),/drift/);
  for(const problem of [{drift:true},{split:true},{disabled:true},{incumbent:null},{etag:'wrong'},
    {routes:[{}]},{service:'other'},{runtime:'b'.repeat(64)},{signed:'f'.repeat(64)}]){
    await assert.rejects(check(problem),/drift/);
  }
});

test('checks private services, both custom domains and deployment stability',async()=>{
  const {config,send,state}=fixture();
  const version=cloudflareRouteIdentity(config);
  assert.ok(validRoutingVersion(version));
  assert.equal(await readRoutingCredential(config,{CATALOGUE_PUBLISHER_CF_READ_TOKEN:token}),token);
  const route=await verifyPublicationRouting(config,token,{routingVersion:version},send);
  assert.deepEqual(route,{routingVersion:version,origin:'https://verdict.games'});
  assert.equal(state.requests,12);
  await assert.rejects(verifyPublicationRouting(config,token,{routingVersion:'dpl_abcdef'},send));
  await assert.rejects(readRoutingCredential({cloudflareRouting:null},{}));
  for(const bad of ['cf_','cf_'+'a'.repeat(63),[version],null])assert.equal(validRoutingVersion(bad),false);
});
test('refuses unverified aliases, pagination, preview exposure, split deployments, wrong content and mid-read drift',async()=>{
  for(const problem of [{down:true},{domains:[]},{routes:[{}]},{info:{page:1,total_count:3}},{disabled:true},{split:true},
    {service:'untrusted'},{pin:'wrong'},{etag:'wrong'},{drift:true}]){
    const {config,send,state}=fixture();
    Object.assign(state,problem);
    await assert.rejects(verifyPublicationRouting(config,token,undefined,send),/drift/);
  }
});
test('apex redirects cannot substitute for denial on the edge or canonical route',async()=>{
  const {config,send}=fixture();
  const routing=await verifyPublicationRouting(config,token,undefined,send);
  for(const fail of ['','verdict.games','www.verdict.games','edge.workers.dev']){
    const probes=publicationCanaries(config,routing,{visible:['/game/example','/developers/example'],denied:['/game/hidden']},
      async raw=>{
        const u=new URL(raw);
        return new Response(null,{status:u.host===fail?200:u.host==='verdict.games'?308:404,
          headers:{'cache-control':'no-store',location:'https://www.verdict.games'+u.pathname}});
      },{reportDenialFailure(){}});
    assert.equal(await probes.checkDenials(),!fail);
  }
});

test('private preflight requires zero routes and cannot produce a signed public routing identity',async()=>{
  const {config,send,state}=fixture();
  await assert.rejects(verifyPrivateBindings(config,token,send));
  state.domains=[];
  state.info.total_count=0;
  assert.deepEqual(await verifyPrivateBindings(config,token,send),{privateOnly:true,services:6});
  assert.equal(state.requests,12);
  await assert.rejects(verifyPublicationRouting(config,token,{routingVersion:cloudflareRouteIdentity(config)},send));
  state.routes=[{pattern:'www.verdict.games/*'}];
  await assert.rejects(verifyPrivateBindings(config,token,send));
  state.routes=[];
  state.split=true;
  await assert.rejects(verifyPrivateBindings(config,token,send));
});

test('pins the generation and exact protected destination for a signed service hop',async()=>{
  const {config,send,state}=fixture();
  const previous=cloudflareRouteIdentity(config);
  config.cloudflareRouting.signedOrigin='d'.repeat(64);
  const routingVersion=cloudflareRouteIdentity(config);
  assert.notEqual(previous,routingVersion);
  await assert.rejects(verifyPublicationRouting(config,token,{routingVersion},send));
  state.signed=config.cloudflareRouting.signedOrigin;
  await assert.rejects(verifyPublicationRouting(config,token,{routingVersion,generation:'b'.repeat(64)},send));
  await verifyPublicationRouting(config,token,{routingVersion,generation:state.signed},send);
  state.destination='other';
  await assert.rejects(verifyPublicationRouting(config,token,{routingVersion},send));
  delete state.destination;
  config.cloudflareRouting.runtimePin='c'.repeat(64);
  await assert.rejects(verifyPublicationRouting(config,token,{routingVersion:cloudflareRouteIdentity(config)},send));
});

test('a private runtime rehearsal rejects mixed catalogue and admission generations before cutover',async()=>{
  const {config,send,state}=fixture();
  state.domains=[];
  state.info.total_count=0;
  config.cloudflareRouting.signedOrigin=state.signed='d'.repeat(64);
  config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
  assert.deepEqual(await verifyPrivateBindings(config,token,send),{privateOnly:true,services:6});
  for(const target of Object.keys(config.cloudflareRouting.workers)){
    state.change=(role,bindings)=>{
      if(role===target)bindings.find(b=>b.name==='PUBLIC_CATALOGUE_GENERATION').text='a'.repeat(64);
    };
    await assert.rejects(verifyPrivateBindings(config,token,send),/drift/);
    state.change=(role,bindings)=>{
      if(role===target)bindings.push({type:'plain_text',name:'READ_ADMISSION_GENERATION',text:'f'.repeat(64)});
    };
    await assert.rejects(verifyPrivateBindings(config,token,send),/drift/);
  }
  state.change=(role,bindings)=>{
    if(role==='EXPLORE')bindings.splice(bindings.findIndex(b=>b.name==='READ_ADMISSION_GENERATION'),1);
  };
  await assert.rejects(verifyPrivateBindings(config,token,send),/drift/);
});

test('public acceptance also rejects a stale admission pack behind a matching release pin',async()=>{
  const {config,send,state}=fixture();
  config.cloudflareRouting.signedOrigin=state.signed='d'.repeat(64);
  config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
  const release={generation:state.signed,routingVersion:cloudflareRouteIdentity(config)};
  await verifyPublicationRouting(config,token,release,send);
  for(const target of ['SHELL','SEARCH','EXPLORE']){
    state.change=(role,bindings)=>{
      if(role===target)bindings.find(b=>b.name==='READ_ADMISSION_GENERATION').text='a'.repeat(64);
    };
    await assert.rejects(verifyPublicationRouting(config,token,release,send),/drift/);
  }
});

test('held withdrawal ingress requires an independent build, never counts as public acceptance',async()=>{
  const {config,send,state}=fixture();
  config.cloudflareRouting.signedOrigin=state.signed='d'.repeat(64);
  config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
  const release={generation:state.signed,routingVersion:cloudflareRouteIdentity(config)};
  const build='b'.repeat(64);
  const serve=(status=503,matched=build,cache='private, no-store')=>async(url,init)=>{
    if(!url.startsWith('https://www.verdict.games/'))return send(url,init);
    assert.equal(init.method,'HEAD');
    assert.equal(init.headers.Accept,'text/html');
    if(url.endsWith('/about'))return new Response(null,{headers:{'x-verdict-build':matched,'content-type':'text/html','cache-control':'no-store'}});
    return new Response(null,{status,headers:{'cache-control':cache}});
  };
  assert.equal((await verifyHeldWithdrawalIngress(config,token,release,build,serve())).withdrawalHeld,true);
  await assert.rejects(verifyPublicationRouting(config,token,release,serve()));
  for(const fetcher of [serve(200),serve(404),serve(503,'other'),serve(503,build,'public')])
    await assert.rejects(verifyHeldWithdrawalIngress(config,token,release,build,fetcher));
});

test('held topology check is bound to the exact main dispatch and redacts provider failures',async()=>{
  const {createHash}=await import('node:crypto');
  const {inspectHeldRoute}=await import('./inspect-held-route.mjs');
  const {config,send,state}=fixture();
  state.domains=[];
  state.info.total_count=0;
  config.sourceProjectRef='a'.repeat(20);
  config.cloudflareRouting.signedOrigin=state.signed='d'.repeat(64);
  config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
  const raw=JSON.stringify(config);
  const sha='1'.repeat(40);
  const env={GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',GITHUB_ACTOR_ID:'175027490',
    GITHUB_ACTOR:'owner',GITHUB_TRIGGERING_ACTOR:'owner',GITHUB_EVENT_NAME:'workflow_dispatch',
    GITHUB_RUN_ATTEMPT:'1',GITHUB_WORKFLOW:'Catalogue publication',GITHUB_SHA:sha,HOLD:'true',PUBLISHER:'false',
    HELD_ROUTE:raw,READ_TOKEN:token,PIN:sha+':'+createHash('sha256').update(raw).digest('hex'),
    BASE:JSON.stringify({...config,workerName:'verdictgames-offline-scoped-preview'})};
  assert.deepEqual(await inspectHeldRoute(env,send),{privateOnly:true,services:6});
  for(const key of Object.keys(env))await assert.rejects(inspectHeldRoute({...env,[key]:'x'},send));
  await assert.rejects(inspectHeldRoute(env,async()=>new Response(token,{status:403})),/^Error: Private routing check failed during [a-z]+ HTTP 403$/);
});

test('private application bindings are pin-bound and never attached directly to the gateway',async()=>{
  const {config,state,send}=fixture();
  state.domains=[];
  state.info.total_count=0;
  const route=config.cloudflareRouting;
  route.signedOrigin=state.signed='a'.repeat(64);
  route.runtimePin=state.runtime='b'.repeat(64);
  const legacy=cloudflareRouteIdentity(config);
  const service='verdictgames-private-application';
  route.workers.PRIVATE_APPLICATION={name:service,etag:'f'.repeat(64),version:'11111111-1111-4111-8111-111111111111'};
  assert.notEqual(cloudflareRouteIdentity(config),legacy);
  let drift;
  state.change=(role,bindings)=>{
    const secret=name=>bindings.push({type:'secret_text',name});
    if(role==='ORIGIN'){
      bindings.push({type:'service',name:'PRIVATE_APPLICATION',service,environment:'production'});
      if(drift==='leak')secret('SUPABASE_SERVICE_ROLE_KEY');
    }
    if(role==='OWNER'){
      secret('NEXT_PUBLIC_SUPABASE_URL');
      secret('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
    }
    if(['ORIGIN','PRIVATE_APPLICATION'].includes(role)){
      secret('NEXT_PUBLIC_SUPABASE_URL');
      secret('NEXT_PUBLIC_SUPABASE_ANON_KEY');
      if(drift!=='steam')secret('STEAM_API_KEY');
    }
    if(role==='PRIVATE_APPLICATION'){
      bindings.push({type:'plain_text',name:'NEXT_PUBLIC_SITE_URL',text:'https://www.verdict.games'},
        {type:'plain_text',name:'CATALOGUE_SOURCE_MUTATION_GUARD',text:drift==='guard'?'0':'1'});
      ['SUPABASE_SERVICE_ROLE_KEY','RAWG_API_KEY','TWITCH_CLIENT_ID','TWITCH_CLIENT_SECRET',
       'CLOUDINARY_CLOUD_NAME','CLOUDINARY_API_KEY','CLOUDINARY_API_SECRET','CRON_SECRET',
       ...(drift==='frozen'?[]:['CATALOGUE_SOURCE_MUTATION_ORIGIN','CATALOGUE_SOURCE_MUTATION_PROOF'])].forEach(secret);
    }
    if(role==='GATEWAY'&&drift==='direct')bindings.push({type:'service',name:'PRIVATE_APPLICATION',service,environment:'production'});
  };
  assert.equal((await verifyPrivateBindings(config,token,send)).services,7);
  for(drift of ['leak','steam','guard','direct','frozen'])await assert.rejects(verifyPrivateBindings(config,token,send));
  const {verifiedFrozenControls}=await import('./cloudflare-routing.mjs');
  const writable=cloudflareRouteIdentity(config);
  route.freezeControls='7'.repeat(64);
  assert.notEqual(cloudflareRouteIdentity(config),writable);
  await assert.rejects(verifyPrivateBindings(config,token,send));
  config[verifiedFrozenControls]=route.freezeControls;
  assert.equal((await verifyPrivateBindings(config,token,send)).services,7);
  drift=undefined;
  await assert.rejects(verifyPrivateBindings(config,token,send));
});
test('only verified maintenance accepts the private terminal apex denial before promotion',async()=>{
  const {config,send}=fixture();
  const routing=await verifyPublicationRouting(config,token,undefined,send);
  const paths={visible:['/game/example','/developers/example'],denied:['/game/hidden']};
  const check=(held,status,extra={},leak='')=>publicationCanaries(config,
    {...routing,withdrawalHeld:held},paths,async raw=>{
      const u=new URL(raw);
      return new Response(null,{status:u.host==='verdict.games'?status:u.host===leak?200:404,
        headers:{'cache-control':'private, no-store','cdn-cache-control':'no-store',
          'cloudflare-cdn-cache-control':'no-store',...(u.host==='verdict.games'?extra:{})}});
    },{reportDenialFailure(){}}).checkDenials();
  assert.equal(await check(true,503),true);
  assert.equal(await check(false,503),false);
  for(const status of [200,302,308,403,404,500])assert.equal(await check(true,status),false);
  for(const extra of [{location:'https://www.verdict.games/game/hidden'},{'set-cookie':'a=b'},
    {'cache-control':'public'},{'cdn-cache-control':'public'},{'cloudflare-cdn-cache-control':'public'}])
    assert.equal(await check(true,503,extra),false);
  for(const host of ['www.verdict.games','edge.workers.dev'])assert.equal(await check(true,503,{},host),false);
});
test('frozen service binding requires public canonical success and direct origin isolation',async()=>{
  const {verifiedFrozenControls,cloudflareRouteIdentity}=await import('./cloudflare-routing.mjs');
  const {config}=fixture(),route=config.cloudflareRouting,generation='1'.repeat(64);
  route.workers.PRIVATE_APPLICATION={...route.workers.OWNER,name:'verdictgames-private'};
  Object.assign(route,{runtimePin:'2'.repeat(64),signedOrigin:generation,freezeControls:'3'.repeat(64)});
  const routing={origin:'https://verdict.games',routingVersion:cloudflareRouteIdentity(config)};
  const check=(edge=404,extra={},canonical=200)=>publicationCanaries(config,routing,
    {visible:['/game/a','/developers/a'],denied:['/game/b']},async url=>{
      const direct=url.startsWith(config.workerOrigin);
      return new Response(null,{status:direct?edge:canonical,headers:{'cache-control':'no-store',
        ...direct?{'cdn-cache-control':'no-store',...extra}:{'x-verdict-generation':generation}}});
    }).checkVisible({generation});
  assert.equal(await check(),false);
  config[verifiedFrozenControls]=route.freezeControls;
  assert.equal(await check(),true);
  assert.equal(await check(404,{},404),false);
  assert.equal(await check(200,{'x-verdict-generation':generation}),false);
  for(const header of ['location','set-cookie','x-verdict-generation','cdn-cache-control','cache-control'])
    assert.equal(await check(404,{[header]:'unexpected'}),false);
});
test('paired expiry inspection cannot issue live routing proof or accept clock drift',async()=>{
  const {inspectExpiredGatewayPair}=await import('./cloudflare-routing.mjs');
  async function check(patch={}){
    const first=fixture(),next=fixture();
    const expired={version:'11111111-1111-4111-8111-111111111111',pages:1700000000000,admission:1700000600000};
    for(const [i,{config,state}] of [first,next].entries()){
      config.cloudflareRouting.signedOrigin=state.signed=(i?'b':'d').repeat(64);
      config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
      state.authority={ADMISSION_PAIR_EXPIRES:String(expired.admission)};
      state.change=(role,bindings)=>{
        if(role!=='SHELL')return;
        bindings.find(b=>b.name==='SHELL_FIRST_ISSUED').text=String(expired.pages-480000);
        bindings.find(b=>b.name==='SHELL_LAST_EXPIRES').text=String(expired.pages);
      };
    }
    for(const [role,w] of Object.entries(next.config.cloudflareRouting.workers)){
      w.version=w.version.replace(/^0/,'1');
      if(role!=='GATEWAY')w.name+='-next';
    }
    first.state.incumbent=next.state.incumbent=first.config.cloudflareRouting.workers.GATEWAY.version;
    let sweeps=0;
    const send=(input,init)=>{
      const current=sweeps<2?first:next;
      if(new URL(input).pathname.endsWith('/domains'))sweeps++;
      return current.send(input,init);
    };
    const active={routingVersion:cloudflareRouteIdentity(first.config),generation:first.state.signed,expiresAt:expired.admission};
    return inspectExpiredGatewayPair(first.config,next.config,active,{...expired,...patch},token,send);
  }
  assert.equal(await check(),undefined);
  for(const patch of [{pages:1700000000001},{admission:1700000600001},{version:'21111111-1111-4111-8111-111111111111'}])
    await assert.rejects(check(patch));
});
test('live pair requires exact shell, admission and serving ingress',async()=>{
  const {inspectLiveGatewayPair}=await import('./cloudflare-routing.mjs');
  const now=Date.now();
  async function check(patch={},down=false,gapStatus=0,badPin=false){
    const first=fixture(),next=fixture();
    const expired={version:'11111111-1111-4111-8111-111111111111',live:true,...(gapStatus&&{closedPages:true}),pages:gapStatus?now-1000:now+460000,admission:now+600000};
    for(const [i,{config,state}] of [first,next].entries()){
      config.cloudflareRouting.signedOrigin=state.signed=(i?'b':'d').repeat(64);
      config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
      state.authority={ADMISSION_PAIR_EXPIRES:String(expired.admission)};
      state.change=(role,bindings)=>{
        if(role!=='SHELL')return;
        bindings.find(b=>b.name==='SHELL_FIRST_ISSUED').text=String(expired.pages-480000);
        bindings.find(b=>b.name==='SHELL_LAST_EXPIRES').text=String(expired.pages);
      };
    }
    for(const [role,w] of Object.entries(next.config.cloudflareRouting.workers)){
      w.version=w.version.replace(/^0/,'1');
      if(role!=='GATEWAY')w.name+='-next';
    }
    first.state.incumbent=next.state.incumbent=first.config.cloudflareRouting.workers.GATEWAY.version;
    let sweeps=0;
    const send=(input,init)=>{
      const url=new URL(input);
      if(gapStatus&&url.host==='www.verdict.games'){
        if(url.pathname==='/')return new Response(null,{status:gapStatus,headers:{
          'cache-control':'private, no-store','cdn-cache-control':'no-store'}});
        return new Response(null,{status:200,headers:{'x-verdict-generation':badPin?'x':first.state.signed,
          'x-verdict-catalogue-until':String(expired.admission)}});
      }
      const current=sweeps<2||sweeps>=4?first:next;
      if(new URL(input).pathname.endsWith('/domains'))sweeps++;
      return current.send(input,init);
    };
    const active={routingVersion:cloudflareRouteIdentity(first.config),generation:first.state.signed,expiresAt:expired.admission};
    first.state.down=down;
    return inspectLiveGatewayPair(first.config,next.config,active,{...expired,...patch},now+60000,token,send);
  }
  assert.equal(await check({},false,503),undefined);
  for(const status of [429,200,403,502])await assert.rejects(check({},false,status));
  await assert.rejects(check({},false,503,true));
  await assert.rejects(check({closedPages:true}));
  await assert.rejects(check({closedPages:false},false,503));
  await assert.rejects(check({pages:now-1100},false,503));
  assert.equal(await check(),undefined);
  await assert.rejects(check({},true));
  for(const patch of [{live:false},{pages:now+459999},{admission:now+600001},{version:'21111111-1111-4111-8111-111111111111'}])
    await assert.rejects(check(patch));
});

test('live paired ingress proves the journal successor while closed recovery requires denial',async()=>{
  const {config,send,state}=fixture();
  config.cloudflareRouting.signedOrigin=state.signed='d'.repeat(64);
  config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
  const release={generation:state.signed,routingVersion:cloudflareRouteIdentity(config)};
  const build='b'.repeat(64);
  const candidate={successor:release,from:100,until:200,predecessorPages:300};
  const expired={...candidate,closedPages:true,predecessorPages:90};
  const probe=(pair,headers={},status=200,about=build,now=150)=>verifyPairIngress(config,token,release,build,pair,now,async(url,init)=>{
    if(!url.startsWith('https://www.verdict.games/'))return send(url,init);
    assert.equal(init.method,'HEAD');
    const base={'content-type':'text/html; charset=utf-8','cache-control':'private, no-store'};
    if(url.endsWith('/about'))return new Response(null,{headers:{...base,'x-verdict-build':about}});
    return new Response(null,{status,headers:{...base,...(status===200&&{'x-verdict-generation':state.signed}),...headers}});
  });
  assert.equal((await probe(candidate)).handoff,true);
  assert.equal((await probe(expired,{},503)).withdrawalHeld,true);
  for(const h of [{'set-cookie':'a=b'},{location:'/'},{'cache-control':'public'},{'x-verdict-generation':'a'.repeat(64)},
      {'x-verdict-generation':''},{'content-type':'application/json'}])await assert.rejects(probe(candidate,h));
  for(const p of [expired,{...candidate,closedPages:true},{...candidate,predecessorPages:150},
      {...candidate,successor:{generation:'f'.repeat(64)}}])await assert.rejects(probe(p));
  await assert.rejects(probe(candidate,{},503));
  await assert.rejects(probe(candidate,{},200,'other'));
  await assert.rejects(probe(candidate,{},200,build,200));
});

test('direct canaries bind immutable aliases to signed bytes and keep HTML generation scoped',async()=>{
  const {createHash}=await import('node:crypto');
  const {migrationDigest}=await import('./reconcile-current-data.mjs');
  const {verifiedFrozenControls}=await import('./cloudflare-routing.mjs');
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
  const {config}=fixture(),route=config.cloudflareRouting,generation='1'.repeat(64);
  route.workers.PRIVATE_APPLICATION={...route.workers.OWNER,name:'verdictgames-private'};
  Object.assign(route,{runtimePin:'2'.repeat(64),signedOrigin:generation,freezeControls:'3'.repeat(64),clientAssets:'4'.repeat(64)});
  config[verifiedFrozenControls]=route.freezeControls;
  const asset='_next/static/chunks/app/game/[slug]/page.js';
  const signed={[asset]:sha('bundle')};
  const url='/catalogue-runtime/'+asset.replace('[slug]','%5Bslug%5D');
  let gets=0;
  async function check({path=url,body='bundle',extra={},htmlGeneration=generation,hashes=signed,pin=migrationDigest(signed)}={}){
    const html='<script src="'+path+'"></script>';
    const routing={origin:'https://verdict.games',routingVersion:cloudflareRouteIdentity(config)};
    return publicationCanaries(config,routing,{visible:['/game/a','/developers/a'],denied:['/game/b'],
      changedDocuments:{'/game/a':sha(html)},runtime:true},async (target,init)=>{
      const u=new URL(target);
      if(u.pathname.startsWith('/catalogue-runtime/')){
        assert.equal(u.pathname,url);
        if(init.method==='HEAD')return new Response(null,{status:200});
        gets++;
        assert.equal(init.redirect,'error');
        assert.equal(init.credentials,'omit');
        return new Response(body,{headers:{'x-verdict-asset':'direct-v1','content-type':'text/javascript',
          'cache-control':'private, max-age=3600, must-revalidate','referrer-policy':'no-referrer',
          'x-content-type-options':'nosniff',...extra}});
      }
      const edge=u.origin===config.workerOrigin;
      return new Response(init.method==='GET'?html:null,{status:edge?404:200,headers:{
        'cache-control':'no-store','content-type':'text/html',...edge?{'cdn-cache-control':'no-store'}:
          {'x-verdict-generation':htmlGeneration}}});
    },{runtimeHashes:hashes}).checkVisible({generation,assetSha256:pin});
  }
  assert.equal(await check(),true);
  assert.equal(await check({body:'tamper'}),false);
  assert.equal(await check({body:'x'.repeat(1048577)}),false);
  for(const extra of [{'set-cookie':'x=y'},{'x-verdict-asset':''},{'content-type':'text/html'}])
    await assert.rejects(check({extra}));
  const observed=gets;
  for(const input of [{hashes:null},{hashes:{}},{pin:'0'.repeat(64)},{path:url.replace('page','other')},
    {path:url.replace('page','%70age')},{htmlGeneration:'9'.repeat(64)}])assert.equal(await check(input),false);
  delete route.clientAssets;
  assert.equal(await check(),false);
  assert.equal(gets,observed);
});

test('only an exact predecessor may trigger one extra ingress read and only the successor passes',async()=>{
  for(const [first,last,calls,ok] of [['a','d',2,true],['a','a',2,false],['f','d',1,false],['','d',1,false]]){
    const {config,send,state}=fixture();
    config.cloudflareRouting.signedOrigin=state.signed='d'.repeat(64);
    config.cloudflareRouting.runtimePin=state.runtime='e'.repeat(64);
    const release={generation:state.signed,routingVersion:cloudflareRouteIdentity(config)};
    const build='b'.repeat(64);
    const candidate={active:{generation:'a'.repeat(64)},successor:release,from:100,until:60000,predecessorPages:90000};
    let reads=0,waits=0;
    const verification=verifyPairIngress(config,token,release,build,candidate,150,async(url,init)=>{
      if(!url.startsWith('https://www.verdict.games/'))return send(url,init);
      assert.equal(init.method,'HEAD');
      const base={'content-type':'text/html','cache-control':'private, no-store'};
      if(url.endsWith('/about'))return new Response(null,{headers:{...base,'x-verdict-build':build}});
      return new Response(null,{headers:{...base,'x-verdict-generation':(reads++?last:first).repeat(64)}});
    },async ms=>{assert.equal(ms,5000);waits++});
    if(ok)assert.equal((await verification).handoff,true);
    else await assert.rejects(verification);
    assert.equal(reads,calls);
    assert.equal(waits,calls-1);
  }
});
