import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Reconstruct only the manifest. Storage must separately acknowledge every
// client asset before publication. Never substitute an empty or new asset.
export function pairedRuntimeReceipts({encoded,build,hashes,prior,staged,draft}){
  const {release,candidate}=draft;
  const {entries,sizes}=JSON.parse(gunzipSync(Buffer.from(encoded,'base64'),{maxOutputLength:32000}));
  assert.equal(sizes.length,release.runtime.length);
  const inventory=release.runtime.map((path,i)=>{
    const pin=hashes[path.slice(1)];
    assert.match(pin,/^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(sizes[i])&&sizes[i]>0);
    return [path,sizes[i],pin];
  });
  assert.equal(new Set(entries.map(([path])=>path)).size,entries.length);
  for(const [path,size,pin] of entries){
    assert.ok(path.startsWith('/_next/static/')&&!path.includes('..')&&!Object.hasOwn(hashes,path.slice(1)));
    assert.ok(Number.isSafeInteger(size)&&size>0&&size<=1048576);
    assert.match(pin,/^[a-f0-9]{64}$/);
  }
  const asset=digest(hashes);
  assert.equal(asset,prior.successor.assetSha256);
  assert.equal(asset,candidate.successor.assetSha256);
  assert.equal(candidate.active.generation,prior.successor.generation);
  assert.equal(candidate.successor.generation,release.generation);
  const compute=(record,lane)=>{
    const documentGeneration=record.successor.generation;
    const generation=lane==='successor'?documentGeneration:record.servingRollback.release.generation;
    const {expiresAt:expires,epoch}=record.successor;
    const staticPin=digest({kind:'signed-runtime-only-v1',generation,documentGeneration,static:asset,inventory});
    const manifest={generation,entries};
    const receipt={kind:'paired-client-v1',generation,build,expires,staticPin,inventory,overlay:sha(manifest)};
    const runtimePin=sha(receipt);
    return {manifest,receipt,runtimePin,pin:digest({generation,build,runtimePin,epoch})};
  };
  return ['successor','recovery'].map(lane=>{
    const before=compute(prior,lane);
    assert.ok(before.runtimePin===staged[lane].runtimePin&&before.pin===staged[lane].pin&&
      before.manifest.generation===staged[lane].signedOrigin,'Deployed client receipt drift');
    return compute(candidate,lane);
  });
}
