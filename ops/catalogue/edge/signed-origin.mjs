// Bind only to the protected publication Worker. The signed service still
// owns visibility, withdrawals, byte integrity, expiry and canonical aliases.
const host='https://www.verdict.games';
const denied=(status=503)=>new Response(null,{status,headers:{'Cache-Control':'private, no-store',
  'CDN-Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
const document=/^\/(?:game|developers)\/[a-z0-9_-]+\/?$/i;
const asset=/^\/(?:catalogue-runtime\/)?_next\/static\/[a-zA-Z0-9_./\[\]-]+\.(?:css|js|woff2?|ttf)$/;
const brand=new Set(['/VERDICT_LOGO_main.png','/apple-icon.png','/favicon.ico','/icon.png','/icon-192.png',
  '/icon-32.png','/icon-512.png','/icon-maskable-512.png','/manifest.json','/og-default.png']);
export const isSignedBrandAsset = path => brand.has(path);
export function signedOrigin({generation,expires,origin,runtime,gameApi=[]},app,clock=Date.now){
  if(!/^[a-f0-9]{64}$/.test(generation)||!Number.isSafeInteger(expires)||
    (origin!==host && !/^https:\/\/verdictgames-offline-scoped-preview\.[a-z0-9-]+\.workers\.dev$/.test(origin))||
    !Array.isArray(runtime)||!runtime.length||runtime.some(p=>(!asset.test(p)&&!brand.has(p))||p.includes('..')||p.includes('//')))
    throw Error('Invalid signed origin manifest');
  const assets=new Set(runtime);
  const panels=new Set(gameApi);
  if(!Array.isArray(gameApi)||panels.size!==gameApi.length||gameApi.length>20_000||
    gameApi.some(k=>typeof k!=='string'||!/^\/api\/games\/[a-z0-9-]{1,100}\/(related|system-requirements)$/.test(k)))
    throw Error('Invalid signed panel inventory');
  return {async fetch(request,env,ctx){
    const url=new URL(request.url);
    if(url.origin!==host)return denied(404);
    let path;
    try{path=decodeURIComponent(url.pathname)}catch{return denied(404)}
    if(/[\\%]/.test(path)||path.includes('//')||path.split('/').some(s=>s==='.'||s==='..'))return denied(404);
    // Only the first-party logo can use the signed original. Other image
    // transformations and remote URLs stay with the application.
    let resource=url.pathname;
    if(path==='/_next/image'&&assets.has('/VERDICT_LOGO_main.png')&&
       url.searchParams.size===3&&url.searchParams.get('url')==='/VERDICT_LOGO_main.png'&&
       /^(?:32|48|64|96|128|256)$/.test(url.searchParams.get('w'))&&url.searchParams.get('q')==='75'){
      path=resource='/VERDICT_LOGO_main.png';
    }
    // Next exports refer to a namespaced URL. Some signed inventories
    // contain the original physical path and others already carry the prefix.
    if(path.startsWith('/catalogue-runtime/_next/static/')&&!assets.has(path)){
      const physical=path.slice('/catalogue-runtime'.length);
      if(!assets.has(physical))return denied(404);
      path=resource=physical;
    }
    const file=assets.has(path),map=path==='/sitemap.xml'||path==='/sitemap-catalogue.xml';
    const panelPath=path.endsWith('/')?path.slice(0,-1):path;
    const panel=panels.has(panelPath);
    if(panel)path=panelPath;
    // An absent title in a prepared release must never trigger a live ranking.
    if(!panel&&panels.size&&/^\/api\/games\/[^/]+\/related$/i.test(panelPath))return denied(404);
    if(panel){
      resource=path;
      if(path.endsWith('/related')){
        const requested=Number(url.searchParams.get('limit')??'4');
        resource+='?limit='+(Number.isFinite(requested)?Math.max(1,Math.min(12,Math.trunc(requested))):4);
      }
    }
    if(!file&&!map&&!panel&&!document.test(path)){
      if(/^\/(?:game|developers|catalogue-runtime|game-api-assets)(?:\/|$)/i.test(path))return denied(404);
      return app.fetch(request,env,ctx);
    }
    if(!['GET','HEAD'].includes(request.method))return denied(405);
    const fresh=()=>env.PUBLIC_CATALOGUE_GENERATION===generation&&clock()<expires;
    if(!fresh()||!env.SIGNED_CATALOGUE)return denied();
    const read=async method=>{
      // Do not forward credentials, untrusted routing headers, projection
      // switches, cache validators or fallback query parameters to the signer.
      const r=await env.SIGNED_CATALOGUE.fetch(new Request(origin+resource,{
        method,headers:{'x-verdict-request-generation':generation},redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(6000)}));
      if(r.status===200&&fresh()&&!r.headers.has('set-cookie')&&
        r.headers.get('x-verdict-generation')===generation&&
        (!panel||(r.headers.get('x-verdict-canonical-slug')===path.split('/')[3]&&
          r.headers.get('x-verdict-panel')===path.split('/')[4]&&
          /^application\/json(?:;|$)/i.test(r.headers.get('content-type')??'')))&&
        /(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control')??''))return r;
      await r.body?.cancel();
      const location=r.headers.get('location');
      if(fresh()&&[307,308].includes(r.status)&&!file&&!map&&!panel&&location&&document.test(location)&&
        location!==url.pathname&&!r.headers.has('set-cookie')&&r.headers.get('cache-control')==='no-store')
        return new Response(null,{status:r.status,headers:{Location:location+url.search,'Cache-Control':'private, no-store'}});
      return denied(r.status===404?404:503);
    };
    try{
      if(!file&&!map&&!panel&&(url.searchParams.has('_rsc')||
        ['cookie','authorization','proxy-authorization','rsc','next-router-state-tree','next-action'].some(k=>request.headers.has(k)))){
        const before=await read('HEAD');
        if(before.status!==200)return before;
        const response=await app.fetch(request,env,ctx);
        let after;
        try{after=await read('HEAD')}catch{await response.body?.cancel();return denied()}
        if(after.status!==200){await response.body?.cancel();return after}
        const out=new Response(response.body,response);
        for(const key of ['cache-control','cdn-cache-control','cloudflare-cdn-cache-control','vercel-cdn-cache-control'])
          out.headers.set(key,'private, no-store');
        return out;
      }
      return await read(request.method);
    }catch{return denied()}
  }};
}
