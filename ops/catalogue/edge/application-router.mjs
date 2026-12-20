import {applicationRuntime} from './application-runtime.mjs';
import {checkRateLimit, getConfigForPath} from '../../../src/lib/security/burst.ts';
import {rateLimitBucket} from '../../../src/lib/security/request.ts';
import {applicationPaths,anonymousForms,cataloguePaths} from './public-shell.mjs';

const shells=new Set([...applicationPaths,...anonymousForms,...cataloguePaths.map(p=>p.split('?')[0])]);
// CI checks these namespaces against the application route tree. Leave
// encoded paths and all nested route matching to the framework.
const apiNamespaces=new Set(['admin','auth','calendar','compare','cron','developers','editorial-reviews',
  'follow','games','gx','homepage','ingest','internal','library','lists','profile','rawg','recommendations','reviews','search']);
const privatePath=/^\/(?:api\/)?(?:auth|admin|library|settings|profile|reset-password|lists|recommendations|follow|cron|internal|ingest)(?:\/|$)/;
const marker='x-verdict-binding-pin';
const host='https://www.verdict.games';
const noStore={'cache-control':'private, no-store','cdn-cache-control':'no-store',
  'cloudflare-cdn-cache-control':'no-store','vercel-cdn-cache-control':'no-store'};
const denialHeaders={...noStore,'x-content-type-options':'nosniff','x-frame-options':'DENY',
  'referrer-policy':'no-referrer','content-security-policy':"default-src 'none'; frame-ancestors 'none'",
  'strict-transport-security':'max-age=63072000; includeSubDomains; preload',
  'permissions-policy':'camera=(), microphone=(), geolocation=()'};
const closed=(status=503)=>new Response(null,{status,headers:noStore});
const valid=pin=>typeof pin==='string' && /^[a-f0-9]{64}$/.test(pin);

// Only for private service bindings. The marker identifies a coordinated
// deployment, never a substitute for authentication or catalogue admission.
export function pinnedService(pin,role,handler){
  if(!valid(pin)||!['ORIGIN','SEARCH','EXPLORE','SHELL','OWNER'].includes(role))throw Error('Invalid binding pin');
  const identity=role+':'+pin;
  return {async fetch(request,env,ctx){
    if(request.headers.get(marker)!==identity || env.RELEASE_PIN!==pin)return closed();
    const clean=new Request(request,{redirect:'manual'});
    clean.headers.delete(marker);
    // A prepared service can miss or need an ownership HEAD. Never accept
    // an unmarked fallback or a previous release behind a current wrapper.
    let bindings=env;
    if(role!=='ORIGIN' && env.APP){
      bindings=Object.create(env,{APP:{enumerable:true,value:{async fetch(input){
        if(new URL(input.url).origin!==host || !['GET','HEAD'].includes(input.method) ||
           input.headers.has(marker))return closed();
        const forwarded=new Request(input,{redirect:'manual'});
        // Ownership probes originate inside the shell, so they never pass
        // through the gateway's OWNER dispatch. Pin that hop independently.
        const probe=role==='SHELL' && input.method==='HEAD' &&
          /^https:\/\/www\.verdict\.games\/api\/lists\/[a-z0-9_-]{1,150}\?scope=mine$/i.test(input.url);
        const target=probe?'OWNER':'ORIGIN';
        const service=probe?env.OWNER:env.APP;
        if(!service)return closed();
        forwarded.headers.set(marker,target+':'+pin);
        const result=await service.fetch(forwarded);
        if(result.headers.get(marker)!==target+':'+pin){
          await result.body?.cancel();
          return closed();
        }
        const response=new Response(result.body,result);
        response.headers.delete(marker);
        return response;
      }}}});
    }
    const response=await handler.fetch(clean,bindings,ctx);
    const out=new Response(response.body,response);
    out.headers.set(marker,identity);
    return out;
  }};
}

// Deploy one immutable router per approved binding set. Reverting a release
// requires reverting the whole set. Never retry a denied request on another
// version. ORIGIN retains all application and signed-document protections.
export function applicationRouter(pin,runtime){
  const serve=runtime && applicationRuntime(runtime);
  if(!valid(pin))throw Error('Invalid router pin');
  return {async fetch(request,env){
    const url=new URL(request.url);
    const apex=url.origin==='https://verdict.games'||url.origin==='http://verdict.games';
    if((url.origin!==host && !apex && url.origin!=='http://www.verdict.games') ||
       request.headers.has(marker) ||
       url.searchParams.has('__vg_prepare') || url.pathname.startsWith('/__shell/'))return closed(404);
    if(env.RELEASE_PIN!==pin)return closed();
    // Use this only behind the Cloudflare zone. Discard viewer-supplied
    // forwarding chains before either application or fast-path throttling.
    const ip=request.headers.get('cf-connecting-ip');
    if(!ip || ip.length>45 || !/^[a-fA-F0-9:.]+$/.test(ip))return closed();
    if(url.origin!==host){
      // Never resolve a path beginning with // as a new authority, or
      // replay mutations across origins. Keep callback URLs out of caches.
      if(request.method!=='GET' && request.method!=='HEAD')return closed(403);
      url.protocol='https:';
      url.hostname='www.verdict.games';
      return new Response(null,{status:308,headers:{...denialHeaders,Location:url.href}});
    }
    const path=url.pathname;
    const read=request.method==='GET'||request.method==='HEAD';
    // Static catalogue links can request Next's export-only root tree.
    // There is no tree resource on the application origin. Passing this to
    // Next first redirects the RSC cache key and then returns the same 404.
    if(read && path==='/__next._tree.txt')
      return new Response(null,{status:404,headers:denialHeaders});
    // The signed origin only knows canonical developer hubs. Preserve the
    // reviewed Next redirect before routing to the document inventory.
    if(read && (path==='/developers/iron-gate-studio'||path==='/developers/iron-gate-studio/')){
      url.pathname='/developers/dvoid';
      return new Response(null,{status:308,headers:{...denialHeaders,Location:url.href}});
    }
    if(serve && read && path.startsWith('/_next/static/') &&
       !['range','x-http-method-override','next-action','x-verdict-publication-projection'].some(k=>request.headers.has(k))){
      const response=serve(path,request.method,env);
      if(response)return response;
    }
    const personal=request.headers.has('cookie')||request.headers.has('authorization')||
      request.headers.has('proxy-authorization');
    // Some browser ports still attach same-origin cookies despite omit.
    // Only the two explicitly public GETs may opt out of cookie handling.
    const publicRead=request.method==='GET' && (path==='/api/search'||path==='/api/rawg/lists') &&
      request.headers.get('x-verdict-public')==='discovery' &&
      !['authorization','proxy-authorization','next-action','x-http-method-override','x-verdict-publication-projection']
        .some(key=>request.headers.has(key));
    let role='ORIGIN';
    if(read){
      if(path==='/api/search' && (!personal||publicRead))role='SEARCH';
      else if(path==='/api/rawg/lists' && (!personal||publicRead))role='EXPLORE';
      else if(path==='/api/library/stats'||/^\/api\/lists\/[a-z0-9_-]{1,150}$/i.test(path)&&
          url.search==='?scope=mine')role='OWNER';
      else if(shells.has(path)||
          /^\/library\/lists\/[a-z0-9_-]{1,150}$/i.test(path))role='SHELL';
    }
    let limits;
    if(read && (path.startsWith('/api/') || path==='/search')){
      const config=getConfigForPath(path,request.method);
      const result=checkRateLimit(ip+':'+rateLimitBucket(path)+':'+request.method,config);
      limits={'X-RateLimit-Limit':String(config.limit),'X-RateLimit-Remaining':String(result.remaining),
        'X-RateLimit-Reset':String(Math.ceil(result.resetAt/1000))};
      if(!result.allowed)return Response.json({error:'Too many requests. Please try again later.'},
        {status:429,headers:{...limits,...noStore,'retry-after':String(Math.max(1,Math.ceil((result.resetAt-Date.now())/1000)))}});
    }
    if(read && path.startsWith('/api/')){
      const namespace=path.split('/',3)[2];
      if(/^[a-z0-9-]+$/.test(namespace)&&!apiNamespaces.has(namespace))
        return new Response(null,{status:404,headers:{...limits,...denialHeaders}});
      // Supabase auth reads the session from cookies. Never infer a positive
      // identity or short-circuit any request carrying potential credentials.
      if(!personal && path==='/api/auth/me' && !url.search &&
         !['next-action','x-http-method-override','x-verdict-publication-projection'].some(k=>request.headers.has(k))){
        return new Response(request.method==='HEAD'?null:JSON.stringify({success:false,error:'Not authenticated'}),
          {status:401,headers:{...limits,...denialHeaders,'content-type':'application/json','vary':'Cookie'}});
      }
    }
    const sensitive=personal||!read||role==='OWNER'||privatePath.test(path);
    try {
      const input=new Request(request,{redirect:'manual'});
      if(sensitive&&read){
        input.headers.set('cache-control','private, no-store');
        input.headers.delete('if-none-match');
        input.headers.delete('if-modified-since');
      }
      input.headers.delete('x-verdict-public');
      if(publicRead)input.headers.delete('cookie');
      input.headers.delete('forwarded');
      input.headers.delete('x-real-ip');
      input.headers.set('x-forwarded-for',ip);
      input.headers.set('x-forwarded-host',url.host);
      input.headers.set('x-forwarded-proto','https');
      const identity=role+':'+pin;
      input.headers.set(marker,identity);
      const response=await env[role].fetch(input);
      if(response.headers.get(marker)!==identity){
        await response.body?.cancel();
        return closed();
      }
      const out=new Response(response.body,response);
      out.headers.delete(marker);
      if(publicRead)out.headers.delete('set-cookie');
      if(limits && !out.headers.has('X-RateLimit-Limit'))
        for(const [name,value] of Object.entries(limits))out.headers.set(name,value);
      if(sensitive || response.status>=400 || response.headers.has('set-cookie')){
        for(const [name,value] of Object.entries(noStore))out.headers.set(name,value);
      }
      return out;
    }catch{return closed()}
  }};
}

// A separate immutable entry point for the settled-withdrawal hold. There
// is no request header or mutable environment flag that opens the gateway.
export function heldWithdrawalRouter(pin,build){
  const router=applicationRouter(pin);
  if(!valid(build))throw Error('Invalid held application build');
  const deny=()=>new Response(null,{status:503,headers:denialHeaders});
  return {async fetch(request,env){
    if(request.url==='https://verdict.games/' && ['GET','HEAD'].includes(request.method))
      return router.fetch(request,env);
    if(request.url!==host+'/about'||request.method!=='HEAD'||env.RELEASE_PIN!==pin||
       [marker,'authorization','cookie','proxy-authorization','x-http-method-override',
        'next-action','x-verdict-publication-projection','range'].some(h=>request.headers.has(h)))return deny();
    const ip=request.headers.get('cf-connecting-ip');
    if(!ip)return deny();
    try{
      const probe=new Request(host+'/about',{method:'HEAD',headers:{'cf-connecting-ip':ip,accept:'text/html'}});
      const res=await router.fetch(probe,{RELEASE_PIN:pin,SHELL:env.SHELL});
      await res.body?.cancel();
      if(res.status!==200||res.headers.has('set-cookie')||res.headers.has('location')||
         res.headers.get('x-verdict-build')!==build||!res.headers.get('content-type')?.startsWith('text/html')||
         !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(res.headers.get('cache-control')??''))return deny();
      return new Response(null,{headers:{...denialHeaders,'content-type':'text/html','x-verdict-build':build}});
    }catch{return deny();}
  }};
}
