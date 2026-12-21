import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readAssetBytes } from '../edge/asset-bytes.mjs';
import { gunzipSync } from 'node:zlib';
import { verifyPublicBytes } from './public-build-credentials.mjs';

const sum = bytes => createHash('sha256').update(bytes).digest('hex');
const roots = ['/_next/static/', '/catalogue-runtime/_next/static/'];
export const clientAssetRouting = Object.freeze({
  _headers:['/*','  X-Verdict-Asset: direct-v1','  X-Content-Type-Options: nosniff','  Referrer-Policy: no-referrer',
    '  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload',
    '  Cache-Control: private, max-age=3600, must-revalidate','  CDN-Cache-Control: no-store',''].join('\n'),
  html_handling:'none', not_found_handling:'none',
  run_worker_first:Object.freeze(['/*', ...roots.map(root => '!' + root + '*')]),
});

// Only verified public build output can be placed under the two asset-first
// prefixes. Receipts, account responses, game HTML and JSON stay behind the Worker.
// A catalogue alias is legitimate only for an asset already in the signed catalogue.
function clientInventory(runtime) {
  const {receipt, manifest, runtimePin}=runtime;
  assert.equal(receipt.kind,'paired-client-v1');
  assert.equal(sum(JSON.stringify(receipt)),runtimePin);
  assert.equal(sum(JSON.stringify(manifest)),receipt.overlay);
  assert.equal(manifest.generation,receipt.generation);
  const paths=new Map();
  const insert=(key,bytes)=>{
    assert.ok(!paths.has(key),'Duplicate client URL');
    paths.set(key,bytes);
  };
  for(const list of [receipt.inventory,manifest.entries]){
    for(const [name,size,hash] of list){
      if(!name.startsWith(roots[0])){
        assert.ok(list===receipt.inventory && !name.startsWith(roots[1]));
        continue;
      }
      const relative=name.slice(roots[0].length);
      assert.ok(/^(?:[A-Za-z0-9_-]+\/|\[slug\]\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:js|css|woff2)$/.test(relative) &&
        !relative.includes('..') && name.length<256);
      assert.ok(Number.isSafeInteger(size) && size>0 && size<=1048576 && /^[a-f0-9]{64}$/.test(hash));
      const bytes={size,hash};
      insert(name,bytes);
      if(list===receipt.inventory)insert(roots[1]+relative,bytes);
    }
  }
  assert.ok(paths.size>0);
  const inventory=[...paths].map(([path,b])=>[path,b.size,b.hash]).sort(([a],[b])=>a<b?-1:a>b?1:0);
  const pin=sum(JSON.stringify({build:receipt.build,routing:clientAssetRouting,inventory}));
  return {build:receipt.build,inventory,pin};
}

export function verifiedClientAssets({runtime, files, denied, deniedPaths}) {
  const data=clientInventory(runtime);
  assert.equal(new Set(denied).size,7);
  assert.ok(denied.every(id=>/^[0-9a-f-]{36}$/.test(id)) && deniedPaths.length>=7);
  const paths=new Map();
  for(const [path,size,id] of data.inventory){
    const bytes=files.get(path.startsWith(roots[1])?path.slice('/catalogue-runtime'.length):path);
    assert.ok(bytes instanceof Uint8Array && bytes.length===size && sum(bytes)===id);
    verifyPublicBytes(bytes,[...denied,...deniedPaths]);
    paths.set(path,bytes);
  }
  return {...data,paths};
}

export function clientUploadManifest(verified, approvedPin, hasher) {
  const {build,inventory,paths,pin}=verified;
  assert.equal(pin,approvedPin);
  assert.equal(sum(JSON.stringify({build,routing:clientAssetRouting,inventory})),approvedPin);
  assert.equal(inventory.length,paths.size);
  const manifest=Object.create(null), payloads=new Map();
  for(const [name,size,id] of inventory){
    const bytes=paths.get(name);
    assert.ok(roots.some(prefix=>name.startsWith(prefix)) && !Object.hasOwn(manifest,name));
    assert.ok(bytes?.length===size && sum(bytes)===id);
    const ext=name.slice(name.lastIndexOf('.')+1);
    const mime={js:'text/javascript',css:'text/css',woff2:'font/woff2'}[ext];
    assert.ok(mime);
    const base64=Buffer.from(bytes).toString('base64');
    const hash=hasher.init().update(base64).update(ext).digest('hex').slice(0,32);
    assert.match(hash,/^[a-f0-9]{32}$/);
    const prior=payloads.get(hash);
    if(prior)assert.ok(prior.id===id && prior.mime===mime);
    else payloads.set(hash,{id,mime,base64});
    manifest[name]={hash,size};
  }
  return {manifest,payloads};
}

// The approval binds both provider addresses and signed SHA-256 inventory.
// Never put a receipt or a private digest URL in this assets namespace.
export function deliveryPin(pin,manifest) {
  return sum(JSON.stringify([pin,manifest]));
}

export function directDelivery(runtime,encoded,approved) {
  const {pin,inventory}=clientInventory(runtime);
  const manifest=JSON.parse(gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:128000}));
  assert.match(approved,/^[a-f0-9]{64}$/);
  assert.equal(deliveryPin(pin,manifest),approved);
  assert.equal(Object.keys(manifest).length,inventory.length);
  const files=new Map();
  for(const [path,size,id] of inventory){
    const entry=manifest[path];
    assert.ok(entry && entry.size===size && /^[a-f0-9]{32}$/.test(entry.hash));
    assert.deepEqual(Object.keys(entry).sort(),['hash','size']);
    if(files.has(entry.hash))assert.equal(files.get(entry.hash).id,id);
    else files.set(entry.hash,{path,size,id});
  }
  assert.ok(files.size<=300 && inventory.length<=600);
  return {manifest,files,pin:approved,inventory};
}

export function directSettings(settings) {
  return settings?.base_path==='/' && settings.html_handling==='none' &&
    settings.not_found_handling==='none' && settings.serve_directly===true &&
    JSON.stringify(settings.raw_run_worker_first)===JSON.stringify(clientAssetRouting.run_worker_first);
}

// Only an explicitly approved, one-use bootstrap can copy the public files.
// Missing bytes on a routine renewal fail before any bucket upload.
export async function directSession({delivery,session,bucket,seed,hasher,guard}) {
  const {manifest,files}=delivery;
  const valid=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]+(?:.[a-zA-Z0-9_-]+){2}$/.test(x);
  await guard();
  const {jwt,buckets}=await session(manifest);
  assert.ok(valid(jwt)&&Array.isArray(buckets));
  if(!buckets.length)return jwt;
  assert.ok(seed && buckets.every(b=>Array.isArray(b)&&b.length));
  const requested=buckets.flat();
  assert.ok(new Set(requested).size===requested.length && requested.every(h=>files.has(h)));
  const pending=buckets.map(()=>new FormData());
  let total=0;
  for(let i=0;i<buckets.length;i++){
    for(const hash of buckets[i]){
      const {path,size,id}=files.get(hash);
      total+=size;
      assert.ok(total<=6500000);
      const bytes=await seed(path,size);
      assert.ok(bytes instanceof Uint8Array && bytes.length===size && sum(bytes)===id);
      const ext=path.slice(path.lastIndexOf('.')+1);
      const mime={js:'text/javascript',css:'text/css',woff2:'font/woff2'}[ext];
      const base64=Buffer.from(bytes).toString('base64');
      assert.equal(hasher.init().update(base64).update(ext).digest('hex').slice(0,32),hash);
      pending[i].append(hash,new Blob([base64],{type:mime}),hash);
    }
  }
  let complete;
  for(const form of pending){
    await guard();
    const result=await bucket(jwt,form);
    if(result.jwt){assert.ok(!complete&&valid(result.jwt));complete=result.jwt}
  }
  assert.ok(complete);
  return complete;
}

// Verify small representative files in the certificate fence and the entire
// inventory once on adoption. Never request an arbitrary origin or follow redirects.
export async function checkDelivery({inventory},all,send=fetch){
  const ordered=[...inventory].sort((a,b)=>a[1]-b[1]);
  const small=['.js','.css','.woff2'].map(ext=>ordered.find(([k])=>k.startsWith(roots[0])&&k.endsWith(ext)));
  small.push(ordered.find(([k])=>k.startsWith(roots[1])&&k.endsWith('.js')));
  assert.ok(small.every(Boolean));
  const list=all?ordered:small;
  for(let i=0;i<list.length;i+=4){
    await Promise.all(list.slice(i,i+4).map(async ([path,size,sha])=>{
      const response=await fetchDirect(path,send);
      const bytes=await readAssetBytes(response,size);
      assert.ok(bytes && sum(bytes)===sha);
    }));
  }
  return list.length;
}

async function fetchDirect(path,send){
  const url=new URL(path,'https://www.verdict.games');
  assert.ok(url.origin==='https://www.verdict.games' && url.pathname===path);
  url.pathname=path.replaceAll('[slug]','%5Bslug%5D');
  const r=await send(url,{redirect:'error',credentials:'omit',cache:'no-store',
    headers:{'Accept-Encoding':'identity'},signal:AbortSignal.timeout(6000)});
  const type=r.headers.get('content-type')?.split(';')[0];
  assert.ok(r.status===200 && !r.headers.has('set-cookie') && r.headers.get('x-verdict-asset')==='direct-v1' &&
    r.headers.get('x-content-type-options')==='nosniff' && r.headers.get('referrer-policy')==='no-referrer' &&
    r.headers.get('cache-control')==='private, max-age=3600, must-revalidate' &&
    (path.endsWith('.js')?['text/javascript','application/javascript'].includes(type):
      type===(path.endsWith('.css')?'text/css':'font/woff2')));
  return r;
}

// The signed checkpoint contains hashes, without byte lengths. Bound each
// stream to the same maximum as clientInventory, even without Content-Length.
export async function checkRuntimeReferences(paths,hashes,send){
  const files=new Map();
  for(const raw of paths){
    const path=raw.replaceAll(/%5[Bb]slug%5[Dd]/g,'[slug]');
    const key=path.slice('/catalogue-runtime/'.length);
    if(!path.startsWith(roots[1]) || path.includes('%') || path.includes('..') ||
      !/\.(js|css|woff2)$/.test(key) || !Object.hasOwn(hashes,key) || !/^[a-f0-9]{64}$/.test(hashes[key]))return false;
    files.set(path,hashes[key]);
  }
  const entries=[...files];
  for(let i=0;i<entries.length;i+=4){
    const checks=await Promise.all(entries.slice(i,i+4).map(async ([path,sha])=>{
      const response=await fetchDirect(path,send);
      const hash=createHash('sha256');
      let size=0;
      if(!response.body)return false;
      for await(const chunk of response.body){
        size+=chunk.byteLength;
        if(size>1048576)return false;
        hash.update(chunk);
      }
      return size>0 && hash.digest('hex')===sha;
    }));
    if(!checks.every(Boolean))return false;
  }
  return entries.length>0;
}
