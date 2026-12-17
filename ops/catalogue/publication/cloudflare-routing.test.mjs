import {test} from 'node:test';
import assert from 'node:assert/strict';
import {verifyPrivateBindings,cloudflareRouteIdentity,validRoutingVersion} from './cloudflare-routing.mjs';
import {publicationCanaries,verifyPublicationRouting,readRoutingCredential} from './hosted-publication-adapters.mjs';

const token='test_'.repeat(8);
function fixture(){
  const accountId='a'.repeat(32),zoneId='b'.repeat(32),pin='c'.repeat(64);
  const roles=['GATEWAY','ORIGIN','SEARCH','EXPLORE','OWNER','SHELL'];
  const workers=Object.fromEntries(roles.map((role,i)=>[role,{name:'verdictgames-'+role.toLowerCase(),
    version:'00000000-0000-4000-8000-00000000000'+i,etag:String(i).repeat(64)}]));
  const config={accountId,cloudflareRouting:{zoneId,pin,workers},workerOrigin:'https://edge.workers.dev'};
  const domains=['verdict.games','www.verdict.games'].map(hostname=>({hostname,service:workers.GATEWAY.name,zone_id:zoneId,environment:'production'}));
  const state={routes:[],domains,info:{page:1,total_count:2},disabled:false,requests:0};
  const send=async(input,init)=>{
    const url=new URL(input);
    assert.equal(init.redirect,'manual');
    if(url.host==='www.verdict.games'){
      assert.equal(init.headers,undefined);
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
    const role=roles.find(r=>p.includes('/'+workers[r].name+'/'));
    const w=workers[role];
    if(p.endsWith('/subdomain'))return reply({enabled:state.disabled,previews_enabled:false});
    if(p.endsWith('/deployments')){
      const drift=++state.requests>6&&state.drift;
      return reply({deployments:[{versions:[{percentage:state.split?90:100,version_id:drift?'other':w.version}]}]});
    }
    assert.ok(p.endsWith('/versions/'+w.version));
    const bindings=[{name:'RELEASE_PIN',type:'plain_text',text:state.pin??pin}];
    for(const name of role==='GATEWAY'?roles.slice(1):role==='ORIGIN'?[]:role==='SHELL'?['APP','OWNER']:['APP']){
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
      state.change?.(role,bindings);
    }
    return reply({id:w.version,resources:{script:{etag:state.etag??w.etag},bindings,
      script_runtime:{assets:{raw_run_worker_first:true,serve_directly:false}}}});
  };
  return {config,state,send};
}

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
