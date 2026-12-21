import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareRuntimeOverlay} from './runtime-overlay.mjs';
import {applicationRuntime} from '../edge/application-runtime.mjs';

test('additional application assets preserve all signed paths and reject incomplete output',async()=>{
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const old='/_next/static/chunks/12345678.js',file=Buffer.from('old');
  const path='/_next/static/a793d7d7-2506-431a-a533-d552872557dd/_buildManifest.js';
  const input={build:sha('app'),generation:sha('generation'),staticPin:sha('static'),
    inventory:[[old,file.length,sha(file)]],expires:Date.now()+60000};
  const files=new Map([[path,Buffer.from('new')],[old,file]]);
  const overlay=await prepareRuntimeOverlay(input,files);
  assert.equal(overlay.manifest.entries.length,1);
  assert.equal(sha(overlay.assets.get(overlay.pin)),overlay.pin);
  const read=applicationRuntime(overlay.manifest);
  assert.equal(read(old,'GET',{}),null);
  const response=await read(path,'GET',{APP_RUNTIME_PIN:overlay.receipt.overlay,
    PUBLIC_CATALOGUE_GENERATION:input.generation,
    APP_RUNTIME_BYTES:{fetch:req=>new Response(overlay.assets.get(new URL(req.url).pathname.slice(1)))}});
  assert.equal(await response.text(),'new');
  files.set(old,Buffer.from('bad'));
  await assert.rejects(prepareRuntimeOverlay(input,files),/changed/);
  files.set(old,file);
  files.set('/_next/static/unknown.js',file);
  await assert.rejects(prepareRuntimeOverlay(input,files),/Unserved/);
});
test('fully signed clients forward through the pinned origin without duplicate client assets',async()=>{
  const {overlayGateway}=await import('../edge/overlay-gateway.mjs');
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const path='/_next/static/chunks/12345678.js',bytes=Buffer.from('export default 1;');
  const input={build:sha('app'),generation:sha('generation'),staticPin:sha('static'),
    inventory:[[path,bytes.length,sha(bytes)]],expires:Date.now()+60000};
  const overlay=await prepareRuntimeOverlay(input,new Map([[path,bytes]]));
  assert.equal(overlay.assets.size,1);
  assert.equal(overlay.manifest.signedOnly,true);
  const pin=sha('release');
  const request=new Request('https://www.verdict.games'+path,{headers:{'cf-connecting-ip':'192.0.2.1'}});
  let reads=0;
  const env={RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:input.generation,APP_RUNTIME_PIN:overlay.pin,
    APP_RUNTIME_BYTES:{fetch:req=>new Response(overlay.assets.get(new URL(req.url).pathname.slice(1)))},
    ORIGIN:{fetch:req=>{
      reads++;
      assert.equal(req.headers.get('x-verdict-binding-pin'),'ORIGIN:'+pin);
      return new Response(bytes,{headers:{'x-verdict-binding-pin':'ORIGIN:'+pin}});
    }}};
  const gateway=overlayGateway(pin,overlay);
  assert.equal(await (await gateway.fetch(request,env)).text(),bytes.toString());
  assert.equal((await gateway.fetch(request,{...env,PUBLIC_CATALOGUE_GENERATION:sha('other')})).status,503);
  const bad=overlayGateway(pin,overlay);
  assert.equal((await bad.fetch(request,{...env,APP_RUNTIME_BYTES:{fetch:()=>new Response('bad')}})).status,503);
  assert.equal(reads,1);
  const home=await gateway.fetch(new Request('https://www.verdict.games/',{headers:{'cf-connecting-ip':'192.0.2.1'}}),
    {...env,SHELL:{fetch:()=>new Response('home',{headers:{'x-verdict-binding-pin':'SHELL:'+pin,
      'content-type':'text/html','x-verdict-application-build':sha('wrong')}})}});
  assert.equal(home.status,200);
  assert.equal(home.headers.get('x-verdict-application-build'),input.build);
  await assert.rejects(prepareRuntimeOverlay(input,new Map()),/No isolated/);
  await assert.rejects(prepareRuntimeOverlay(input,new Map([[path,Buffer.from('changed')]])),/changed/);
});

test('only exact anonymous client bytes receive a browser lease bounded by the signed expiry',async()=>{
  const {overlayGateway}=await import('../edge/overlay-gateway.mjs');
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const path='/_next/static/chunks/12345678.js',bytes=Buffer.from('export default 1;');
  const input={build:sha('app'),generation:sha('generation'),staticPin:sha('static'),
    inventory:[[path,bytes.length,sha(bytes)]],expires:Date.now()+60000};
  const overlay=await prepareRuntimeOverlay(input,new Map([[path,bytes]]));
  const pin=sha('release');
  const gateway=overlayGateway(pin,overlay);
  const get=(suffix='',headers={},extra={},body=bytes)=>gateway.fetch(new Request('https://www.verdict.games'+path+suffix,
    {headers:{'cf-connecting-ip':'192.0.2.1',...headers}}),{
    RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:input.generation,APP_RUNTIME_PIN:overlay.pin,
    APP_RUNTIME_BYTES:{fetch:req=>new Response(overlay.assets.get(new URL(req.url).pathname.slice(1)))},
    ORIGIN:{fetch:()=>new Response(body,{headers:{'x-verdict-binding-pin':'ORIGIN:'+pin,
      'content-type':'text/javascript; charset=utf-8','cache-control':'private, no-store',...extra}})}
  });
  const ok=await get();
  assert.equal(await ok.text(),bytes.toString());
  assert.match(ok.headers.get('cache-control'),/^private, max-age=[1-5]\d, must-revalidate$/);
  assert.equal(ok.headers.get('cdn-cache-control'),'no-store');
  for(const args of [['?v=1'],['',{cookie:'a=b'}],['',{authorization:'test'}],['',{range:'bytes=0-1'}],
    ['',{}, {'set-cookie':'a=b'}],['',{}, {'content-type':'text/html'}],['',{}, {'content-encoding':'gzip'}]]){
    assert.doesNotMatch((await get(...args)).headers.get('cache-control')??'',/max-age=/);
  }
  for(const body of ['export default 2;','short','longer than expected!'])
    assert.equal((await get('',{},{},body)).status,503);
});

test('leases authenticated Next chunks without granting encoded aliases or unversioned pages',async()=>{
  const {overlayGateway}=await import('../edge/overlay-gateway.mjs');
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const bytes=Buffer.from('export default 2;'),pin=sha('release');
  const prefix='/_next/static/chunks/';
  const nested=prefix+'app/game/[slug]/page-0123456789abcdef.js';
  const lazy=prefix+'901.3b4d78a2b02582a5.js';
  const plain=prefix+'app/layout.js';
  const files=new Map([nested,lazy,plain].map(path=>[path,bytes]));
  const input={build:sha('app'),generation:sha('generation'),staticPin:sha('static'),
    inventory:[...files.keys()].map(path=>[path,bytes.length,sha(bytes)]),expires:Date.now()+60000};
  const overlay=await prepareRuntimeOverlay(input,files);
  const gateway=overlayGateway(pin,overlay);
  let calls=0;
  const get=(path,headers={},body=bytes)=>gateway.fetch(new Request('https://www.verdict.games/catalogue-runtime'+path,
    {headers:{'cf-connecting-ip':'192.0.2.1',...headers}}),{
    RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:input.generation,APP_RUNTIME_PIN:overlay.pin,
    APP_RUNTIME_BYTES:{fetch:req=>new Response(overlay.assets.get(new URL(req.url).pathname.slice(1)))},
    ORIGIN:{fetch:()=>{
      calls++;
      return new Response(body,{headers:{'x-verdict-binding-pin':'ORIGIN:'+pin,
        'content-type':'text/javascript','cache-control':'private, no-store'}});
    }},
  });
  for(const path of [nested,nested.replace('[slug]','%5Bslug%5D'),lazy]){
    const result=await get(path);
    assert.match(result.headers.get('cache-control'),/^private, max-age=/);
    assert.equal(result.headers.get('cdn-cache-control'),'no-store');
    assert.equal(await result.text(),bytes.toString());
  }
  for(const args of [[plain],[nested.replace('game','g%61me')],[lazy+'?x=1'],[nested,{cookie:'a=b'}]])
    assert.match((await get(...args)).headers.get('cache-control'),/no-store/);
  assert.equal((await get(nested,{},'export default 3;')).status,503);
  assert.equal(calls,8);
});
