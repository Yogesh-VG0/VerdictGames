import {readAssetBytes} from './asset-bytes.mjs';
import {applicationRouter} from './application-router.mjs';

const unavailable=()=>new Response(null,{status:503,headers:{
  'strict-transport-security':'max-age=63072000; includeSubDomains; preload',
  'x-content-type-options':'nosniff','referrer-policy':'no-referrer',
  'cache-control':'private, no-store','cdn-cache-control':'no-store','x-robots-tag':'noindex'
}});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  b=>b.toString(16).padStart(2,'0')).join('');

// The receipt covers the signed catalogue inventory and the independent
// client manifest. The version compiler supplies both, never the request.
export function overlayGateway(pin,{receipt,manifest}){
  const raw=new TextEncoder().encode(JSON.stringify(receipt));
  const privatePaths=new Set(manifest.entries.map(([, ,sha])=>'/'+sha));
  if(receipt.kind!=='paired-client-v1'||manifest.generation!==receipt.generation||
     !Number.isSafeInteger(receipt.expires)||!Number.isSafeInteger(raw.length)||raw.length>262144)
    throw Error('Invalid runtime receipt');
  const signedOnly=manifest.signedOnly===true;
  if(signedOnly && (manifest.entries.length!==0 ||
      !receipt.inventory.some(([path])=>path.startsWith('/_next/static/'))))
    throw Error('Invalid signed client inventory');
  const router=applicationRouter(pin,signedOnly?undefined:manifest);
  let expected,inspected=false;
  return {async fetch(req,env,ctx){
    try{
      const valid=()=>env.RELEASE_PIN===pin&&env.PUBLIC_CATALOGUE_GENERATION===receipt.generation&&
        env.APP_RUNTIME_PIN===expected&&Date.now()<receipt.expires;
      expected??=await hash(raw);
      if(!valid()||!env.APP_RUNTIME_BYTES)return unavailable();
      const path=decodeURIComponent(new URL(req.url).pathname);
      if(path.includes(expected)||privatePaths.has(path)||path.startsWith('/__runtime/'))return unavailable();
      if(!inspected){
        const r=await env.APP_RUNTIME_BYTES.fetch(new Request('https://private.invalid/'+expected,
          {redirect:'manual',signal:AbortSignal.timeout(2500)}));
        const bytes=await readAssetBytes(r,raw.length);
        if(!bytes||await hash(bytes)!==expected||
           await hash(new TextEncoder().encode(JSON.stringify(manifest)))!==receipt.overlay)
          return unavailable();
        inspected=true;
      }
      if(!valid())return unavailable();
      const response=await router.fetch(req,Object.create(env,{APP_RUNTIME_PIN:{value:receipt.overlay}}),ctx);
      if(!valid()){await response.body?.cancel();return unavailable()}
      if(path==='/' && response.status===200 && req.method==='GET'){
        const out=new Response(response.body,response);
        out.headers.set('X-Verdict-Runtime-Until',String(receipt.expires));
        out.headers.set('X-Verdict-Application-Build',receipt.build);
        return out;
      }
      return response;
    }catch{return unavailable()}
  }};
}
