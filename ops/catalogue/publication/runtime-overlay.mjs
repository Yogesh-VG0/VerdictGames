import {verifyPublicBytes} from './public-build-credentials.mjs';
import {createHash} from 'node:crypto';
import {prepareApplicationRuntime} from '../edge/application-runtime.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=/^[0-9a-f]{64}$/;

// Include only the additional static client files. All shared URLs must
// retain the signed bytes. The gateway still delegates those to the catalogue.
export async function prepareRuntimeOverlay({generation,build,expires,staticPin,inventory},files){
  if(![generation,build,staticPin].every(v=>typeof v==='string'&&hex.test(v))||
     !Number.isSafeInteger(expires)||expires<=Date.now()||!(files instanceof Map))
    throw Error('Invalid overlay source');
  for(const bytes of files.values())verifyPublicBytes(bytes);
  const signed=new Map();
  for(const [path,size,pin] of inventory){
    if(!path.startsWith('/_next/static/'))continue;
    if(signed.has(path)||!hex.test(pin)||!Number.isSafeInteger(size)||size<=0)
      throw Error('Invalid catalogue runtime');
    signed.set(path,{size,pin});
    if(files.has(path)){
      const bytes=files.get(path);
      if(!(bytes instanceof Uint8Array)||size!==bytes.length||sha(bytes)!==pin)
        throw Error('Shared client asset changed');
    }
  }
  const runtime=[...signed.keys()];
  // When the catalogue already owns every client URL, only the pinned
  // receipt belongs on the gateway. Never invent a second asset to serve.
  const client=[...files.keys()].filter(path=>path.startsWith('/_next/static/'));
  const covered=client.length>0 && client.every(path=>signed.has(path));
  const manifest={generation,entries:[],signedOnly:true};
  const overlay=covered ? {manifest,bytes:new Map(),pin:sha(JSON.stringify(manifest))}
    : await prepareApplicationRuntime({generation,runtime},files);
  const paths=new Set(overlay.manifest.entries.map(([path])=>path));
  for(const path of files.keys()){
    if(path.startsWith('/_next/static/')&&!signed.has(path)&&!paths.has(path))
      throw Error('Unserved client asset');
  }
  const receipt={kind:'paired-client-v1',generation,build,expires,staticPin,
    inventory,overlay:overlay.pin};
  const bytes=Buffer.from(JSON.stringify(receipt));
  if(bytes.length>262144)throw Error('Oversized runtime receipt');
  const pin=sha(bytes);
  return {pin,receipt,manifest:overlay.manifest,assets:new Map([...overlay.bytes,[pin,bytes]])};
}
