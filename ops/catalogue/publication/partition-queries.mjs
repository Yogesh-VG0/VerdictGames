import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Neither partition grants access. Both require the existing visibility DO
// and the same verified source. Route directly to one handler per request.
export function partitionQueries(pack) {
  const {generation,issued,expires,compact,items,scopes,...search}=pack;
  if(!compact || !search.records?.length || !Array.isArray(items) || !scopes ||
     !/^[a-f0-9]{64}$/.test(generation) || !Number.isSafeInteger(issued) ||
     !Number.isSafeInteger(expires) || expires<=issued || expires-issued>300000)
    throw Error('Invalid partition source');
  const common={generation,issued,expires,compact};
  const split = (partition,payload)=>{
    const value={...common,partition,...payload};
    const bytes=Buffer.from(JSON.stringify(value));
    return {value,pin:digest(bytes),bytes:bytes.length,gzip:gzipSync(bytes).length};
  };
  return {search:split('search',search),genre:split('genre',{items,scopes})};
}

// Validate actual bundled sizes and readback, not only compressed index bytes.
export function verifyQueryPair(parts,receipts) {
  const pair={};
  for(const name of ['search','genre']) {
    const {value,pin}=parts[name];
    const receipt=receipts[name];
    if(!receipt || value.partition!==name || pin!==digest(JSON.stringify(value)) ||
       receipt.pin!==pin || !Number.isSafeInteger(receipt.compressedBytes) ||
       receipt.compressedBytes<1 || receipt.compressedBytes>3*1024*1024 ||
       !/^[a-f0-9]{64}$/.test(receipt.bundleHash) || receipt.readbackHash!==receipt.bundleHash ||
       !['generation','issued','expires'].every(k=>value[k]===parts.search.value[k] && receipt[k]===value[k]))
      throw Error('Unqualified query pair');
    pair[name]={pin,hash:receipt.bundleHash};
  }
  return digest(JSON.stringify(pair));
}
