import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifiedClientAssets,clientAssetRouting,clientUploadManifest} from './verified-client-assets.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const denied=Array.from({length:7},(_,i)=>String(i).repeat(36));
const deniedPaths=denied.map(x=>'/game/'+x.slice(0,18));
const path='/_next/static/chunks/12345678.js';
const newer='/_next/static/css/new-abcdef.css';
function input(name=path,bytes=Buffer.from('public')){
  const files=new Map([[name,bytes],[newer,Buffer.from('body{}')]]);
  const item=n=>[n,files.get(n).length,hash(files.get(n))];
  const manifest={generation:hash('game'),entries:[item(newer)]};
  const receipt={generation:manifest.generation,build:hash('client'),kind:'paired-client-v1',
    inventory:[item(name),['/icon.png',1,hash('i')]],overlay:hash(JSON.stringify(manifest))};
  return {runtime:{manifest,receipt,runtimePin:hash(JSON.stringify(receipt))},files,denied,deniedPaths};
}

test('only signed physical files get catalogue aliases, with no private path exposure',()=>{
  const bundle=verifiedClientAssets(input());
  assert.deepEqual([...bundle.paths.keys()],[path,newer,'/catalogue-runtime'+path]);
  assert.deepEqual(clientAssetRouting.run_worker_first,['/*','!/_next/static/*','!/catalogue-runtime/_next/static/*']);
  const hasher={init:()=>createHash('sha256')};
  const {manifest,payloads}=clientUploadManifest(bundle,bundle.pin,hasher);
  assert.equal(payloads.size,2);
  assert.deepEqual(manifest[path],manifest['/catalogue-runtime'+path]);
  assert.throws(()=>clientUploadManifest(bundle,hash('unapproved'),hasher));
  bundle.paths.get(path)[0]^=1;
  assert.throws(()=>clientUploadManifest(bundle,bundle.pin,hasher));
});

test('reject changed hashes, new private content, duplicate entries and unsafe paths',()=>{
  for(const n of ['../file.js','a.js.map','index.html','%2e/file.css','a//b.js','_headers','a.js?name'])
    assert.throws(()=>verifiedClientAssets(input('/_next/static/'+n)));
  for(const text of [denied[2],deniedPaths[4],'sb_secret_abcdefgh'])
    assert.throws(()=>verifiedClientAssets(input(path,Buffer.from(text))));
  for(const mutate of [
    a=>a.files.delete(path),a=>a.files.get(newer)[0]^=1,
    a=>a.runtime.receipt.build=hash('wrong'),a=>a.runtime.manifest.entries.pop(),
    a=>a.denied=denied.slice(1),
  ]){
    const a=input();mutate(a);assert.throws(()=>verifiedClientAssets(a));
  }
  assert.throws(()=>verifiedClientAssets(input(newer)));
});

import {gzipSync} from 'node:zlib';
import {directDelivery,deliveryPin,directSession,directSettings} from './verified-client-assets.mjs';

test('the direct route is pinned to its build, provider addresses, exact paths and settings',()=>{
  const {runtime,...rest}=input();
  const data=verifiedClientAssets({runtime,...rest});
  const {manifest}=clientUploadManifest(data,data.pin,{init:()=>createHash('sha256')});
  const encoded=()=>gzipSync(JSON.stringify(manifest)).toString('base64');
  const approved=deliveryPin(data.pin,manifest);
  const open=()=>directDelivery(runtime,encoded(),approved);
  assert.equal(open().files.size,2);
  const settings={base_path:'/',html_handling:'none',not_found_handling:'none',serve_directly:true,
    raw_run_worker_first:clientAssetRouting.run_worker_first};
  assert.ok(directSettings(settings));
  for(const key of Object.keys(settings))assert.ok(!directSettings({...settings,[key]:undefined}));
  assert.ok(!directSettings({...settings,raw_run_worker_first:['/*','!/api/*']}));
  const saved=manifest[path];
  delete manifest[path];assert.throws(open);
  manifest['/api/auth/me']=saved;
  assert.throws(()=>directDelivery(runtime,encoded(),deliveryPin(data.pin,manifest)));
});

test('one-use supplied bytes only, with a retention-only session on subsequent releases',async()=>{
  const args=input();
  const data=verifiedClientAssets(args);
  const hasher={init:()=>createHash('sha256')};
  const {manifest}=clientUploadManifest(data,data.pin,hasher);
  const delivery=directDelivery(args.runtime,gzipSync(JSON.stringify(manifest)).toString('base64'),deliveryPin(data.pin,manifest));
  const ids=[...delivery.files.keys()];
  let writes=0;
  const options={delivery,hasher,guard:async()=>{},session:async()=>({jwt:'a.b.c',buckets:[ids]}),
    bucket:async(jwt,form)=>{
      assert.equal(jwt,'a.b.c');
      assert.deepEqual([...form.keys()],ids);
      writes++;
      return {jwt:'d.e.f'};
    }};
  await assert.rejects(directSession(options));
  await assert.rejects(directSession({...options,seed:async()=>Buffer.from('wrong')}));
  const seed=async p=>data.paths.get(p);
  for(const buckets of [[[ids[0],ids[0]]],[['not-known']],[[]]]){
    await assert.rejects(directSession({...options,seed,session:async()=>({jwt:'a.b.c',buckets})}));
  }
  assert.equal(writes,0);
  assert.equal(await directSession({...options,seed}),'d.e.f');
  assert.equal(await directSession({...options,session:async()=>({jwt:'g.h.i',buckets:[]})}),'g.h.i');
  assert.equal(writes,1);
});

import {checkDelivery} from './verified-client-assets.mjs';
test('public canaries require verified bytes, direct headers and canonical URLs',async()=>{
  const inventory=[path,newer,'/_next/static/media/geist.woff2','/catalogue-runtime'+path,
    '/_next/static/chunks/app/games/[slug]/page-12345678.js'].map(p=>[p,1,hash('x')]);
  const reads=[];
  const send=async (url,options)=>{
    assert.equal(options.redirect,'error');
    assert.equal(url.origin,'https://www.verdict.games');
    reads.push(url.pathname);
    return new Response('x',{headers:{'x-verdict-asset':'direct-v1','x-content-type-options':'nosniff',
      'cache-control':'private, max-age=3600, must-revalidate','referrer-policy':'no-referrer',
      'content-type':url.pathname.endsWith('.js')?'text/javascript':url.pathname.endsWith('.css')?'text/css':'font/woff2'}});
  };
  assert.equal(await checkDelivery({inventory},false,send),4);
  assert.equal(await checkDelivery({inventory},true,send),5);
  assert.ok(reads.some(path=>path.includes('%5Bslug%5D')));
  await assert.rejects(checkDelivery({inventory},false,async()=>new Response('x')));
  await assert.rejects(checkDelivery({inventory},false,async(...args)=>{
    const r=await send(...args);
    r.headers.set('Set-Cookie','x=y');
    return r;
  }));
});
