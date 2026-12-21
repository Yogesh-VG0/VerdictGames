import {readAssetBytes} from './asset-bytes.mjs';
import {applicationRouter} from './application-router.mjs';

const unavailable=()=>new Response(null,{status:503,headers:{
  'strict-transport-security':'max-age=63072000; includeSubDomains; preload',
  'x-content-type-options':'nosniff','referrer-policy':'no-referrer',
  'cache-control':'private, no-store','cdn-cache-control':'no-store','x-robots-tag':'noindex'
}});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  b=>b.toString(16).padStart(2,'0')).join('');
const clientFile=/^(?:chunks\/[\w-]{8,}\.js|css\/[\w-]{8,}\.css|(?:media|_vinext_fonts\/[\w-]+)\/[\w.-]{8,}\.woff2)$/;
const nextChunk=/^chunks\/(?:\d+\.[a-f0-9]{16}|(?:app|next)\/(?:[\w-]+\/|\[slug\]\/)*[\w-]+-[a-f0-9]{16})\.js$/;

// The receipt covers the signed catalogue inventory and the independent
// client manifest. The version compiler supplies both, never the request.
export function overlayGateway(pin,{receipt,manifest,direct}){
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
  // Only fingerprinted client bytes from the two authenticated inventories
  // may be reused by the requesting browser. Keep shared caches disabled.
  const clients=new Map();
  for(const [path,size,sha] of [...receipt.inventory,...manifest.entries]){
    const relative=/^\/(?:catalogue-runtime\/)?_next\/static\/(.+)$/.exec(path)?.[1];
    if(relative&&(clientFile.test(relative)||nextChunk.test(relative))&&
       Number.isSafeInteger(size)&&size>0&&size<=1048576&&/^[a-f0-9]{64}$/.test(sha))
      clients.set(path,{size,sha});
  }
  let expected,inspected=false;
  return {async fetch(req,env,ctx){
    try{
      const valid=()=>env.RELEASE_PIN===pin&&env.PUBLIC_CATALOGUE_GENERATION===receipt.generation&&
        env.APP_RUNTIME_PIN===expected&&Date.now()<receipt.expires;
      expected??=await hash(raw);
      if(direct && (env.APP_CLIENT_ASSETS!==direct || !/^[a-f0-9]{64}$/.test(direct)))return unavailable();
      if(!valid()||!env.APP_RUNTIME_BYTES)return unavailable();
      const path=decodeURIComponent(new URL(req.url).pathname);
      if(path.includes(expected)||privatePaths.has(path)||path.startsWith('/__runtime/'))return unavailable();
      if(!inspected){
        // The direct release embeds the receipt in the pinned module. Nothing
        // except public client files is uploaded to that assets namespace.
        if(!direct){
          const r=await env.APP_RUNTIME_BYTES.fetch(new Request('https://private.invalid/'+expected,
            {redirect:'manual',signal:AbortSignal.timeout(2500)}));
          const bytes=await readAssetBytes(r,raw.length);
          if(!bytes||await hash(bytes)!==expected)return unavailable();
        }
        if(await hash(new TextEncoder().encode(JSON.stringify(manifest)))!==receipt.overlay)return unavailable();
        inspected=true;
      }
      if(!valid())return unavailable();
      const response=await router.fetch(req,Object.create(env,{APP_RUNTIME_PIN:{value:receipt.overlay}}),ctx);
      if(!valid()){await response.body?.cancel();return unavailable()}
      const file=clients.get(path)??(path.startsWith('/catalogue-runtime/_next/static/')&&
        clients.get(path.slice('/catalogue-runtime'.length)));
      // Next emits [slug] literally or with the brackets escaped in HTML.
      // Never treat other encoded characters as a canonical static URL.
      const rawPath=new URL(req.url).pathname;
      if(file&&req.method==='GET'&&response.status===200&&
         (rawPath===path||rawPath===path.replace('[slug]','%5Bslug%5D'))&&
         !new URL(req.url).search&&
         !['cookie','authorization','proxy-authorization','range','next-action','x-http-method-override',
           'x-verdict-publication-projection'].some(k=>req.headers.has(k))&&
         !['set-cookie','content-encoding','content-range'].some(k=>response.headers.has(k))){
        const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        if(path.endsWith('.js')?['text/javascript','application/javascript'].includes(type):
           path.endsWith('.css')?type==='text/css':type==='font/woff2'){
          const bytes=await readAssetBytes(response,file.size);
          if(!bytes||await hash(bytes)!==file.sha||!valid())return unavailable();
          const headers=new Headers(response.headers);
          const seconds=Math.max(0,Math.min(3600,Math.floor((receipt.expires-Date.now())/1000)-1));
          headers.set('Cache-Control','private, max-age='+seconds+', must-revalidate');
          for(const key of ['CDN-Cache-Control','Cloudflare-CDN-Cache-Control','Vercel-CDN-Cache-Control'])
            headers.set(key,'no-store');
          return new Response(bytes,{headers});
        }
      }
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
