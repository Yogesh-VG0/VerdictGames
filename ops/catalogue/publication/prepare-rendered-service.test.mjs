import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareApplicationShell,preparePublicShell} from './prepare-public-shell.mjs';
import {cataloguePaths,publicShell} from '../edge/public-shell.mjs';
import {renderedAssets,prepareRenderedService} from './prepare-rendered-service.mjs';

async function fixture(ttl=290000){
  const issued=Date.now(),source={generation:'a'.repeat(64),revision:'b'.repeat(64),epoch:6,
    build:'c'.repeat(64),certificateExpires:issued+600000,count:20};
  const slugs=Array.from({length:20},(_,i)=>'title-'+(i+1));
  const visible=new Map(slugs.map((k,i)=>[k,'id'+i]));
  const response=content=>new Response('<html><meta name="robots" content="noindex, nofollow">'+
    content+'<a href="https://yogeshv.me">Creator</a></html>',{headers:{'content-type':'text/html'}});
  const application=await prepareApplicationShell({issued,build:source.build,includeViews:true,
    render:path=>({upstreamRequests:0,response:response(path+'Please sign in to edit your profile.'+
      '<div data-offline-view="'+(path.startsWith('/library/')?'owned':path.startsWith('/search')?'search':'genre')+'"></div>')})});
  const catalogue=await preparePublicShell({...source,issued,paths:cataloguePaths,
    render:path=>({sourceGeneration:source.generation,validUntil:issued+ttl,complete:true,
      response:response(path+slugs.map((slug,i)=>'<a href="/game/'+slug+'" aria-label="Go to slide '+(i+1)+': Title">Game</a>').join(''))})});
  return {application,catalogue,source,visible,ranking:{...source,slugs}};
}

test('combined pinned shell never forwards a prepared anonymous document and revocation is immediate',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-16T10:00:00Z')});
  const args=await fixture();
  const {files,bindings,assets}=await prepareRenderedService({...args,pin:'d'.repeat(64),
    build:async options=>{
      assert.match(options.stdin.contents,/pinnedService/);
      return {outputFiles:[{contents:Buffer.from('fixture')}]};
    }});
  assert.equal(assets.run_worker_first,true);
  assert.equal(files.size,19);
  let permitted=true,reads=0;
  const env={...bindings,SHELL_BYTES:{fetch(req){
    const bytes=files.get(new URL(req.url).pathname.slice(1));
    return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
  }},READ_ADMISSION:{getByName:()=>({confirmShell(generation){
    reads++;
    return generation===args.source.generation && permitted;
  }})}};
  const handler=publicShell(args.catalogue.manifest,args.application.manifest);
  const get=path=>handler.fetch(new Request('https://www.verdict.games'+path,{headers:{accept:'text/html'}}),env);
  for(const path of [...cataloguePaths,'/settings'])assert.equal((await get(path)).status,200);
  assert.equal(reads,5);
  permitted=false;
  for(const path of cataloguePaths)assert.equal((await get(path)).status,503);
  assert.equal((await get('/settings')).status,200);
});

test('reject withdrawn links, reordered ranks, generation drift, expiry and damaged bytes',async()=>{
  const args=await fixture();
  const {ranking,visible,catalogue}=args;
  for(const patch of [{ranking:{...ranking,slugs:[...ranking.slugs].reverse()}},
    {ranking:{...ranking,epoch:7}}, {now:catalogue.manifest.expires},
    {visible:new Map([...visible].slice(1).concat([['replacement','new']]))}]){
    assert.throws(()=>renderedAssets({...args,...patch}),/Invalid rendered shell/);
  }
  catalogue.files.values().next().value[0]^=1;
  assert.throws(()=>renderedAssets(args),/Invalid rendered shell/);
});

test('paired shell switches on the query interval and stops on revocation, wrong pin or expiry',async t=>{
  const {createHash}=await import('node:crypto');
  const {pairedShell}=await import('../edge/paired-shell.mjs');
  const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const start=Date.parse('2026-12-16T10:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:start});
  const args=await fixture(300000);
  t.mock.timers.setTime(start+180000);
  const next=(await fixture(300000)).catalogue;
  const catalogues=[args.catalogue,next];
  const source={...args.source,ordersExpire:start+600000};
  const windows=catalogues.map(({manifest:{issued,expires}})=>({issued,expires}));
  const plan={source,windows,variants:[],pin:digest([source,windows,[]])};
  const input={...args,paired:{plan,catalogues},pin:'d'.repeat(64),build:async opts=>{
    assert.match(opts.stdin.contents,/pairedShell\(/);
    return {outputFiles:[{contents:Buffer.from('fixture')}]};
  }};
  t.mock.timers.setTime(start);
  const {bindings,files}=await prepareRenderedService(input);
  const sequence=catalogues.map(({manifest,pin})=>({manifest,pin}));
  const shell=pairedShell(args.application.manifest,sequence,digest(sequence),plan.pin);
  let allowed=true;
  const env={...bindings,READ_ADMISSION:{getByName:()=>({confirmShell:()=>allowed})},
    SHELL_BYTES:{fetch(req){const b=files.get(new URL(req.url).pathname.slice(1));
      return new Response(b,{headers:{'content-length':String(b.length)}})}}};
  const status=async(ms,overrides={})=>{
    t.mock.timers.setTime(start+ms);
    const response=await shell.fetch(new Request('https://www.verdict.games/',{headers:{accept:'text/html'}}),{...env,...overrides});
    return response.status;
  };
  assert.equal(await status(-1),503);
  for(const ms of [0,179999,180000,300001,479999])assert.equal(await status(ms),200);
  assert.equal(await status(480000),503);
  const separate=pairedShell(args.application.manifest,sequence,digest(sequence),plan.pin,source.certificateExpires);
  let forwarded=0;
  const get=(path,opts={},headers={})=>separate.fetch(new Request('https://www.verdict.games'+path,
    {headers:{accept:'text/html',...headers}}),{...env,APP:{fetch(){forwarded++;return new Response('bad')}},...opts});
  for(const path of ['/about','/terms','/privacy']){
    const result=await get(path);
    assert.equal(result.status,200);
    assert.equal(result.headers.get('cache-control'),'private, no-store');
  }
  for(const path of ['/','/calendar','/search','/auth/confirm','/about?test','/compare','/deals','/settings'])
    assert.equal((await get(path)).status,503);
  for(const key of ['APP_BUILD','APP_SHELL_MANIFEST','PUBLIC_SHELL_MANIFEST','FROZEN_LEASE_PIN','READ_ADMISSION_GENERATION'])
    assert.equal((await get('/about',{[key]:'f'.repeat(64)})).status,503);
  for(const key of ['cookie','authorization','next-action'])
    assert.equal((await get('/about',{},{[key]:'test'})).status,503);
  assert.equal(forwarded,0);
  t.mock.timers.setTime(source.certificateExpires);
  assert.equal((await get('/about')).status,503);
  assert.equal(await status(301000,{FROZEN_LEASE_PIN:'e'.repeat(64)}),503);
  allowed=false;
  assert.equal(await status(301000),503);
  next.files.values().next().value[0]^=1;
  await assert.rejects(prepareRenderedService({...input,now:start}),/Invalid rendered shell/);
});
