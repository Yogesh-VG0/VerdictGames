import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {sealPair,openPair} from './paired-artifact.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const limit=64*1024*1024;

// Sealed parts are addressed by a digest of their ciphertext. The encrypted
// parent authenticates ordering, generation, role and payload digest.
export function privateParts(directory,key,generation){
  assert.match(generation,/^[a-f0-9]{64}$/);
  const parts=[];
  let total=0;
  function put(role,data){
    assert.ok(parts.length<128&&/^[a-z0-9-]{1,48}$/.test(role));
    const item={generation,role,index:parts.length,data};
    const pin=digest(item);
    const bytes=sealPair(item,key);
    total+=bytes.length;
    assert.ok(total<=limit);
    const hash=sha(bytes);
    const path=join(directory,'paired-part-'+hash+'.bin');
    writeFileSync(path,bytes,{flag:'wx',mode:0o600});
    const receipt={role,index:item.index,pin,hash,size:bytes.length};
    readPart(directory,key,generation,receipt);
    parts.push(receipt);
    return receipt.index;
  }
  function worker(role,part){
    assert.ok(sha(part.bytes)===part.bundleHash);
    const bytes=gzipSync(part.bytes);
    assert.ok(bytes.length<=3145728);
    return put(role,{bundleHash:part.bundleHash,bindings:part.bindings,gzip:bytes.toString('base64')});
  }
  function assets(packs){
    const files=new Map();
    for(const pack of packs)for(const [id,bytes] of pack.files){
      assert.ok(sha(bytes)===id);
      files.set(id,bytes);
    }
    const indexes=[];
    let batch=[],size=0;
    const flush=()=>{
      indexes.push(put('page-assets',batch));
      batch=[];size=0;
    };
    for(const [id,bytes] of files){
      assert.ok(bytes.length>0&&bytes.length<=1048576);
      if(size+bytes.length>4*1024*1024)flush();
      batch.push([id,Buffer.from(bytes).toString('base64')]);
      size+=bytes.length;
    }
    if(batch.length)flush();
    return indexes;
  }
  return {worker,assets,receipts:()=>structuredClone(parts)};
}

export function readPart(directory,key,generation,receipt){
  const {hash,pin,role,index,size}=receipt;
  assert.match(hash,/^[a-f0-9]{64}$/);
  const bytes=readFileSync(join(directory,'paired-part-'+hash+'.bin'));
  assert.ok(bytes.length===size&&sha(bytes)===hash);
  const item=openPair(bytes,key,pin);
  assert.ok(item.generation===generation&&item.role===role&&item.index===index);
  return item.data;
}
