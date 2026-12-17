import test from 'node:test';
import assert from 'node:assert/strict';
import {preparedOriginManifest} from '../edge/build-panel-origin.mjs';
import {createCurrentPublicDocuments} from './current-public-documents.mjs';
import {signedOrigin} from '../edge/signed-origin.mjs';

const generation='a'.repeat(64),origin='https://verdictgames-offline-scoped-preview.example.workers.dev';
const runtime=['/manifest.json','/VERDICT_LOGO_main.png','/_next/static/css/hashed.css','/catalogue-runtime/_next/static/chunks/example.js'];
const document='/game/title';
function fixture(){
  const calls=[],policy={now:1,gen:generation,status:200};
  const handler=signedOrigin({generation,expires:10,origin,runtime},{fetch(){
    calls.push('app');if(policy.withdraw)policy.status=404;
    return new Response('private',{headers:{'cache-control':'public'}});
  }},()=>policy.now);
  const env={PUBLIC_CATALOGUE_GENERATION:generation,SIGNED_CATALOGUE:{fetch(request){
    const u=new URL(request.url);
    assert.equal(u.origin,origin);
    assert.equal(u.search,'');
    assert.equal(request.redirect,'manual');
    assert.equal(request.headers.has('cookie'),false);
    assert.equal(request.headers.has('authorization'),false);
    calls.push(request.method);
    if(policy.drop)throw Error();
    if(policy.expire)policy.now=10;
    return new Response(request.method==='HEAD'?null:'signed',{status:policy.status,
      headers:{'x-verdict-generation':policy.gen,'cache-control':'no-store',...policy.headers}});
  }}};
  const get=(path=document,headers={})=>handler.fetch(new Request('https://www.verdict.games'+path,{headers}),env);
  return {calls,policy,get};
}

test('only public signed documents and exact runtime files use the binding',async()=>{
  const {calls,get}=fixture();
  for(const path of [document,'/developers/studio','/sitemap.xml','/sitemap-catalogue.xml',...runtime])
    assert.equal(await (await get(path+'?x=1')).text(),'signed');
  assert.equal((await get('/catalogue-runtime/unknown.js')).status,404);
  assert.equal((await get('/game-api-assets/secret')).status,404);
  assert.equal(await (await get('/library')).text(),'private');
  assert.deepEqual(calls,[...Array(8).fill('GET'),'app']);
});

test('generation drift, origin failure, expiry, redirects and withdrawn games never fall through',async()=>{
  for(const changes of [{drop:true},{expire:true},{now:10},{gen:'b'.repeat(64)},{status:404},
      {status:307,headers:{location:'https://other.invalid'}},{headers:{'set-cookie':'bad=1'}},{headers:{'cache-control':'public'}}]){
    const {policy,get,calls}=fixture();
    Object.assign(policy,changes);
    assert.equal((await get()).status,changes.status===404?404:503);
    assert.ok(!calls.includes('app'));
  }
});

test('personalized reads are fenced before and after the application',async()=>{
  for(const withdraw of [true,false]){
    const {policy,get,calls}=fixture();
    policy.withdraw=withdraw;
    const r=await get(document,{cookie:'session=private',authorization:'Bearer example'});
    assert.deepEqual(calls,['HEAD','app','HEAD']);
    assert.match(r.headers.get('cache-control'),/no-store/);
    assert.equal(r.status,withdraw?404:200);
    assert.equal(await r.text(),withdraw?'':'private');
  }
});

test('only exact logo sizes use the pinned image, never a remote transformation or duplicate parameter',async()=>{
  const {get,calls}=fixture();
  const url='/_next/image?url=%2FVERDICT_LOGO_main.png&w=96&q=75';
  assert.equal(await (await get(url)).text(),'signed');
  for(const other of [url+'&url=x',url.replace('96','1024'),url.replace('%2F','https://example.org/')])
    assert.equal(await (await get(other)).text(),'private');
  assert.deepEqual(calls,['GET','app','app','app']);
});

test('prepared panels strip credentials, clamp limits and refuse missing or expired assets',async()=>{
  const api='/api/games/title/related';
  const signed=signedOrigin({generation,origin,expires:20,runtime,gameApi:[api]},
    {fetch(){assert.fail('must not bypass a signed panel')}},()=>1);
  const request=new Request('https://www.verdict.games'+api+'?limit=77&private=1',{headers:{Cookie:'session=private'}});
  for(const status of [200,404,503]){
    const result=await signed.fetch(request,{PUBLIC_CATALOGUE_GENERATION:generation,SIGNED_CATALOGUE:{fetch(r){
      assert.equal(r.url,origin+api+'?limit=12');
      assert.equal(r.headers.has('cookie'),false);
      return new Response(null,{status,headers:{'cache-control':'no-store','x-verdict-generation':generation,
        'x-verdict-canonical-slug':'title','x-verdict-panel':'related','content-type':'application/json'}});
    }}});
    assert.equal(result.status,status);
  }
  assert.throws(()=>signedOrigin({generation,origin,expires:20,runtime,gameApi:['/api/games/title/reviews']},{}));
});

test('prepared origin requires complete coverage and binds each packed response to its route',async()=>{
  const manifest={origin,generation,expires:30,runtime};
  const base='/api/games/title/';
  const file='/game-api-assets/title/related-pack.json';
  const members=[{id:'one',kind:'related',data:{all:[{slug:'two'}],quality:[]}},
    {id:'one',kind:'system-requirements',data:{success:true,data:{requirements:null}}}];
  const gameApi=members.map(({id,kind},index)=>[base+kind,
    {id,index,kind,file,slug:'title',expiresAt:20,count:2}]);
  const release={origin,generation,expiresAt:30,documents:[['/game/title','/game/title.html']],gameApi};
  const card={id:'one',slug:'title'};
  const list={isSystemManaged:true,isPublic:true,games:[card]};
  const overview={generation,fingerprint:'e'.repeat(64),expires:20,result:{page:1,hasNext:false,items:[list]}};
  const pack=managedOverview=>preparedOriginManifest(manifest,{...release,managedOverview});
  assert.deepEqual(pack(overview).managedOverview,overview);
  for(const change of [{generation:'0'.repeat(64)},{expires:31},{fingerprint:''}])
    assert.throws(()=>pack({...overview,...change}),/Invalid prepared list/);
  for(const change of [{ownerId:'private'},{isPublic:false},{games:[{...card,slug:'changed'}]}])
    assert.throws(()=>pack({...overview,result:{...overview.result,items:[{...list,...change}]}}),/Invalid prepared list/);
  assert.throws(()=>preparedOriginManifest(manifest,{...release,gameApi:gameApi.slice(1)}),/Missing prepared/);
  assert.throws(()=>preparedOriginManifest(manifest,{...release,gameApi:[...gameApi,
    [base.replace('title','wrong')+'related',gameApi[0][1]]]}),/does not match/);
  let now=10,withdraw=false,active=true,fallback=0,change={};
  const signed=createCurrentPublicDocuments(release,()=>now);
  const front=signedOrigin(preparedOriginManifest(manifest,release),{fetch(){fallback++;return new Response()}},()=>now);
  const env={PUBLIC_CATALOGUE_GENERATION:generation,
    VISIBILITY:{prepare:()=>({bind:()=>({first:()=>active?{permitted:1}:null})})},
    ASSETS:{fetch(req){
      assert.equal(new URL(req.url).pathname,file);
      if(withdraw)active=false;
      return Response.json(members);
    }},
    SIGNED_CATALOGUE:{async fetch(req){
      const res=await signed.fetch(req,env);
      for(const [name,value] of Object.entries(change))res.headers.set(name,value);
      return res;
    }}};
  const get=(kind,method='GET')=>front.fetch(new Request('https://www.verdict.games'+base+kind,{method}),env);
  assert.deepEqual(await (await get('related/?limit=2')).json(),{success:true,data:[{slug:'two'}]});
  assert.deepEqual(await (await get('system-requirements')).json(),members[1].data);
  assert.equal((await get('related','HEAD')).body,null);
  for(change of [{'x-verdict-canonical-slug':'other'},{'x-verdict-panel':'system-requirements'},
    {'content-type':'text/html'},{'x-verdict-generation':'b'.repeat(64)}])
    assert.equal((await get('related')).status,503);
  change={};
  now=20;
  assert.equal((await get('related')).status,503);
  now=10;
  withdraw=true;
  assert.equal((await get('related')).status,503);
  assert.equal(fallback,0);
});

test('namespaced Next assets resolve only to certified physical files through the signed service', async () => {
  const physical='/_next/static/css/hashed.css';
  const path='/catalogue-runtime'+physical;
  const release={origin,generation,expiresAt:10,documents:[],aliases:[],runtime:[physical]};
  const documents=createCurrentPublicDocuments(release,()=>1);
  const edge=signedOrigin({...release,expires:10},{fetch:()=>assert.fail('unexpected fallback')},()=>1);
  let permitted=1, reads=0;
  const env={PUBLIC_CATALOGUE_GENERATION:generation,
    VISIBILITY:{prepare:()=>({bind:()=>({first:()=>({permitted})})})},
    ASSETS:{fetch:req=>{
      assert.equal(req.url,origin+physical);
      assert.equal(req.headers.has('cookie'),false);
      reads++;
      return new Response('body{}',{headers:{'Content-Type':'text/css'}});
    }},
    SIGNED_CATALOGUE:{fetch:req=>documents.fetch(req,env)}};
  const get=url=>edge.fetch(new Request('https://www.verdict.games'+url,{headers:{cookie:'private=1'}}),env);
  assert.equal(await (await get(path+'?bust=1')).text(),'body{}');
  assert.equal((await documents.fetch(new Request(origin+path),env)).status,200);
  assert.equal((await get(path+'.js')).status,404);
  permitted=0;
  assert.equal((await get(path)).status,503);
  assert.equal(reads,2);
});
