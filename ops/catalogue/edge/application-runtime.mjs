const digest=/^[a-f0-9]{64}$/;
const asset=/^\/_next\/static\/(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/_(?:build|ssg)Manifest\.js|chunks\/[\w-]{8}\.js|css\/[\w-]{8}\.css|_vinext_fonts\/[a-z0-9-]+-[a-f0-9]{12}\/[a-z0-9-]+-[a-f0-9]{8}\.woff2)$/;
const types={js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',woff2:'font/woff2'};
const maximum=1024*1024;
const noStore={'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store',
  'Cloudflare-CDN-Cache-Control':'no-store','Vercel-CDN-Cache-Control':'no-store'};
const unavailable=()=>new Response(null,{status:503,headers:noStore});
const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),
  byte=>byte.toString(16).padStart(2,'0')).join('');

// Build from the application output and the complete verified release runtime.
// Never install raw application directories, catalogue documents or source maps.
export async function prepareApplicationRuntime({generation,runtime},files){
  if(!digest.test(generation)||!Array.isArray(runtime)||!runtime.length||!(files instanceof Map))
    throw Error('Missing signed runtime inventory');
  const excluded=new Set();
  for(const name of runtime){
    if(typeof name!=='string'||!/^\/(?:catalogue-runtime\/)?_next\/static\//.test(name))
      throw Error('Unknown signed asset');
    const path=decodeURIComponent(name);
    if(!/^\/[A-Za-z0-9_.\[\]/()-]+$/.test(path)||path.includes('//')||
       path.split('/').some(p=>p==='..'||p==='.'))throw Error('Ambiguous signed asset');
    excluded.add(path.replace(/^\/catalogue-runtime\//,'/'));
  }
  const entries=[],bytes=new Map();
  for(const [path,data] of files){
    if(!asset.test(path)||excluded.has(path))continue;
    if(!(data instanceof Uint8Array)||!data.length||data.length>maximum)throw Error('Invalid application asset');
    const copy=new Uint8Array(data),sha=await hash(copy);
    entries.push([path,copy.length,sha]);
    bytes.set(sha,copy);
  }
  if(!entries.length)throw Error('No isolated application assets');
  const manifest={generation,entries};
  return {manifest,bytes,pin:await hash(new TextEncoder().encode(JSON.stringify(manifest)))};
}

// Private assets binding only, with Worker-first delivery and no direct serving.
// The manifest is compiled into the pinned gateway, never read from a request.
export function applicationRuntime(manifest){
  const encoded=new TextEncoder().encode(JSON.stringify(manifest));
  const {generation,entries}=manifest;
  const files=new Map();
  if(!digest.test(generation)||!Array.isArray(entries)||!entries.length)throw Error('Invalid runtime');
  for(const [path,size,sha] of entries){
    if(!asset.test(path)||!Number.isInteger(size)||size<1||size>maximum||!digest.test(sha)||files.has(path))
      throw Error('Invalid runtime entry');
    files.set(path,{size,sha,type:types[path.split('.').pop()]});
  }
  let pin;
  return (path,method,env)=>{
    const file=files.get(path);
    if(!file)return null;
    return (async()=>{
      try{
        if(env.PUBLIC_CATALOGUE_GENERATION!==generation||env.APP_RUNTIME_PIN!==await (pin??=hash(encoded)))
          return unavailable();
        const response=await env.APP_RUNTIME_BYTES.fetch(new Request('https://private.invalid/'+file.sha,
          {redirect:'manual',signal:AbortSignal.timeout(2000)}));
        if(response.status!==200||response.headers.has('set-cookie')||
           (response.headers.has('content-length')&&response.headers.get('content-length')!==String(file.size))){
          await response.body?.cancel();
          return unavailable();
        }
        // A Worker assets binding may stream without Content-Length. Enforce
        // the signed size while reading and authenticate every byte before use.
        const body=new Uint8Array(file.size);
        const reader=response.body.getReader();
        let used=0;
        try{
          for(;;){
            const {done,value}=await reader.read();
            if(done)break;
            if(value.length>body.length-used){await reader.cancel();return unavailable()}
            body.set(value,used);
            used+=value.length;
          }
        }finally{reader.releaseLock()}
        if(used!==file.size||await hash(body)!==file.sha)return unavailable();
        return new Response(method==='HEAD'?null:body,{headers:{...noStore,'Content-Length':String(file.size),
          'Content-Type':file.type,'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
          'Strict-Transport-Security':'max-age=63072000; includeSubDomains; preload'}});
      }catch{return unavailable()}
    })();
  };
}
