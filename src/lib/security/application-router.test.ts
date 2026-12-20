import {expect,it,vi} from 'vitest';
import {readdirSync} from 'node:fs';
import {applicationRouter,pinnedService} from '../../../ops/catalogue/edge/application-router.mjs';

const origin='https://www.verdict.games';
const current='a'.repeat(64),rollback='b'.repeat(64);
function fixture(pin=current,ip='192.0.2.44'){
  const calls:string[]=[];
  const route=applicationRouter(pin);
  const service=(name:string,version=pin)=>{
    const worker=pinnedService(version,name.toUpperCase(),{async fetch(r:Request){
      calls.push(name);
      expect(r.headers.get('x-verdict-binding-pin')).toBeNull();
      expect(r.headers.get('x-forwarded-for')).toBe(ip);
      expect(r.headers.has('forwarded')).toBe(false);
      expect(r.redirect).toBe('manual');
      return new Response(r.method==='POST'?await r.text():name,{headers:{'Cache-Control':'public'}});
    }});
    return {fetch:(r:Request)=>worker.fetch(r,{RELEASE_PIN:version},undefined)};
  };
  const env={RELEASE_PIN:pin,ORIGIN:service('origin'),SHELL:service('shell'),OWNER:service('owner'),
    SEARCH:service('search'),EXPLORE:service('explore')};
  function send(path:string,headers:Record<string,string>={},method='GET'){
    return route.fetch(new Request(origin+path,{method,headers:{'cf-connecting-ip':ip,
      'x-forwarded-for':'203.0.113.3',forwarded:'for=203.0.113.4',...headers},
      body:method==='POST'?'request body':undefined}),env);
  }
  return {calls,env,service,send};
}

it('passes every API namespace and stops unknown reads without invoking the app',async()=>{
  const {send,calls}=fixture(current,'192.0.2.66');
  for(const entry of readdirSync('src/app/api',{withFileTypes:true})){
    if(entry.isDirectory())expect((await send('/api/'+entry.name)).status,entry.name).toBe(200);
  }
  const count=calls.length;
  for(const method of ['GET','HEAD']){
    const missing=await send('/api/not-an-endpoint',{},method);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Cache-Control')).toContain('no-store');
  }
  expect(calls).toHaveLength(count);
});

it('ends missing export tree reads without a cache-key redirect or a service call',async()=>{
  const {send,calls}=fixture();
  for(const method of ['GET','HEAD']){
    const result=await send('/__next._tree.txt?_rsc=stale',{rsc:'1','next-router-prefetch':'1'},method);
    expect(result.status).toBe(404);
    expect(result.headers.has('location')).toBe(false);
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(await result.text()).toBe('');
  }
  expect(calls).toEqual([]);
  await send('/__next._tree.txt',{},'POST');
  await send('/_next/static/chunks/abcdefgh.js');
  expect(calls).toHaveLength(2);
});

it('denies only credential-free session reads after rate admission',async()=>{
  const {send,calls}=fixture(current,'192.0.2.67');
  for(const method of ['GET','HEAD']){
    const denied=await send('/api/auth/me',{},method);
    expect(denied.status).toBe(401);
    expect(denied.headers.get('X-RateLimit-Remaining')).toBeTruthy();
    expect(denied.headers.get('Cache-Control')).toContain('no-store');
    if(method==='GET')expect(await denied.json()).toEqual({success:false,error:'Not authenticated'});
    else expect(await denied.text()).toBe('');
  }
  expect(calls).toEqual([]);
  for(const k of ['cookie','authorization','proxy-authorization']){
    const res=await send('/api/auth/me',{[k]:'opaque'});
    expect(await res.text()).toBe('origin');
    expect(res.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
  }
});

it('pins legal and settings pages to the shell and prevents private revalidation',async()=>{
  const {send,env}=fixture();
  for(const path of ['/about','/privacy','/terms'])expect(await (await send(path)).text()).toBe('shell');
  const observed:Request[]=[];
  env.SHELL.fetch=vi.fn(async(r:Request)=>{
    observed.push(r);
    return new Response('settings',{headers:{'x-verdict-binding-pin':'SHELL:'+current,'cache-control':'public'}});
  });
  for(const cookie of ['', 'session=alpha','session=beta']){
    const res=await send('/settings',{'if-none-match':'old','if-modified-since':'old',...(cookie?{cookie}:{})});
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(res.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
    const headers=observed.at(-1)!.headers;
    expect(headers.get('cookie')).toBe(cookie||null);
    expect(headers.has('if-none-match')||headers.has('if-modified-since')).toBe(false);
    expect(headers.get('cache-control')).toContain('no-store');
  }
  expect(observed).toHaveLength(3);
});

it('limits prepared and fallback reads together even with changing forwarding headers',async()=>{
  const {send,calls}=fixture(current,'192.0.2.55');
  for(let i=0;i<60;i++){
    const r=await send('/api/search?q=test',{'x-forwarded-for':'192.0.2.'+i,...(i%2?{cookie:'session=x'}:{})});
    expect(r.status).toBe(200);
    expect(r.headers.get('X-RateLimit-Remaining')).toBe(String(59-i));
  }
  const denied=await send('/api/search?q=other');
  expect(denied.status).toBe(429);
  expect(denied.headers.get('retry-after')).toBeTruthy();
  expect(calls).toHaveLength(60);
  expect((await fixture().send('/api/search?q=test')).status).toBe(200);
});

it('pins both releases and stops on a mixed deployment or a denied read',async()=>{
  for(const pin of [current,rollback]){
    const {env,service,calls,send}=fixture(pin);
    expect(await (await send('/')).text()).toBe('shell');
    env.SEARCH=service('search',pin===rollback?current:rollback);
    expect((await send('/api/search?q=x')).status).toBe(503);
    env.EXPLORE.fetch=vi.fn(async()=>new Response(null,{status:403,headers:{'x-verdict-binding-pin':'EXPLORE:'+pin}}));
    expect((await send('/api/rawg/lists')).status).toBe(403);
    env.EXPLORE=service('owner');
    expect((await send('/api/rawg/lists')).status).toBe(503);
    env.EXPLORE.fetch=vi.fn(async()=>new Response('wrong deployment'));
    expect((await send('/api/rawg/lists')).status).toBe(503);
    env.SHELL.fetch=vi.fn(async()=>{throw Error('unreachable')});
    expect((await send('/about')).status).toBe(503);
    expect(calls).toEqual(['shell']);
  }
});

it('preserves private cache boundaries, delegates mutations once, rejects internal requests',async()=>{
  const {send,calls}=fixture();
  for(const path of ['/api/library/stats','/api/lists/a?scope=mine','/api/search?q=a','/library/lists/a']){
    const r=await send(path,{cookie:'session=x'});
    expect(r.headers.get('Cache-Control')).toContain('no-store');
    expect(r.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
  }
  expect(await (await send('/api/library/stats',{},'POST')).text()).toBe('request body');
  expect((await send('/?__vg_prepare=1')).status).toBe(404);
  expect((await send('/',{'x-verdict-binding-pin':current})).status).toBe(404);
  expect((await send('/',{'cf-connecting-ip':''})).status).toBe(503);
  expect(calls).toEqual(['owner','owner','origin','shell','origin']);
});

it('canonicalizes only public hosts without resolving network paths or forwarding credentials',async()=>{
  const {calls,env}=fixture();
  const route=applicationRouter(current);
  function send(url:string,method='GET'){
    return route.fetch(new Request(url,{method,headers:{'cf-connecting-ip':'192.0.2.31'}}),env);
  }
  for(const base of ['https://verdict.games','http://verdict.games','http://www.verdict.games']){
    for(const path of ['/','/search?q=X%2BY&q=Z','//example.org/test','/game/portal-2']){
      for(const method of ['GET','HEAD']){
        const res=await send(base+path,method);
        expect(res.status).toBe(308);
        expect(res.headers.get('Location')).toBe(origin+path);
        expect(res.headers.get('Cache-Control')).toContain('no-store');
        expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
      }
    }
  }
  expect((await send('https://verdict.games/api/reviews','POST')).status).toBe(403);
  expect((await send('https://verdict.games/?__vg_prepare')).status).toBe(404);
  expect((await send('https://verdict.games.example.org/')).status).toBe(404);
  env.RELEASE_PIN=rollback;
  expect((await send('https://verdict.games/')).status).toBe(503);
  expect(calls).toEqual([]);
});

it('binds prepared misses and ownership checks to the exact origin release',async()=>{
  const {env,send,service,calls}=fixture();
  let app=service('origin');
  const prepared=pinnedService(current,'SHELL',{fetch:(r:Request,e:typeof env & {APP:typeof app})=>e.APP.fetch(r)});
  env.SHELL={fetch:(r:Request)=>prepared.fetch(r,{RELEASE_PIN:current,APP:app},undefined)};
  expect(await (await send('/search')).text()).toBe('origin');
  expect((await send('/library/lists/example',{},'HEAD')).headers.has('x-verdict-binding-pin')).toBe(false);
  app=service('origin',rollback);
  expect((await send('/search')).status).toBe(503);
  app={fetch:vi.fn(async()=>new Response('unverified'))};
  const denied=await send('/search');
  expect(denied.status).toBe(503);
  expect(await denied.text()).toBe('');
  expect(app.fetch).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['origin','origin']);
});

it('removes residual browser cookies only on opted-in public discovery reads',async()=>{
  const {env,send}=fixture(current,'192.0.2.87');
  const headers={'x-verdict-public':'discovery',cookie:'session=private'};
  for(const [path,role] of [['/api/search?q=portal','SEARCH'],['/api/rawg/lists?type=genre','EXPLORE']] as const){
    env[role].fetch=vi.fn(async(r:Request)=>{
      expect(r.headers.has('cookie')).toBe(false);
      expect(r.headers.has('x-verdict-public')).toBe(false);
      return new Response('public',{headers:{'set-cookie':'session=other','x-verdict-binding-pin':role+':'+current}});
    });
    const response=await send(path,headers);
    expect(await response.text()).toBe('public');
    expect(response.headers.has('set-cookie')).toBe(false);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(await (await send(path,{...headers,authorization:'Bearer test'})).text()).toBe('origin');
    expect(await (await send(path,{cookie:headers.cookie})).text()).toBe('origin');
  }
  expect(await (await send('/api/library/stats',headers)).text()).toBe('owner');
  expect(await (await send('/api/search',headers,'POST')).text()).toBe('request body');
});

it('sends shell ownership probes only to the pinned owner service and never retries a denial',async()=>{
  const {env,send,calls}=fixture();
  const probe=pinnedService(current,'SHELL',{fetch:(_:Request,bindings:{APP:typeof env.ORIGIN})=>
    bindings.APP.fetch(new Request(origin+'/api/lists/sample?scope=mine',{method:'HEAD'}))});
  const ownerService=(version:string,status:number)=>{
    const worker=pinnedService(version,'OWNER',{fetch:(r:Request)=>{
      expect(r.method).toBe('HEAD');
      expect(r.headers.has('x-verdict-binding-pin')).toBe(false);
      calls.push('owner');
      return new Response(null,{status,headers:{'cache-control':'private, no-store'}});
    }});
    return {fetch:(r:Request)=>worker.fetch(r,{RELEASE_PIN:version},undefined)};
  };
  let owner:typeof env.OWNER|undefined=ownerService(current,204);
  env.SHELL={fetch:(r:Request)=>probe.fetch(r,{RELEASE_PIN:current,APP:env.ORIGIN,OWNER:owner},undefined)};
  expect((await send('/library/lists/sample')).status).toBe(204);
  owner=ownerService(current,404);
  expect((await send('/library/lists/sample')).status).toBe(404);
  owner=ownerService(rollback,204);
  expect((await send('/library/lists/sample')).status).toBe(503);
  owner=undefined;
  expect((await send('/library/lists/sample')).status).toBe(503);
  expect(calls).toEqual(['owner','owner']);
});

it('isolates application assets from the signed runtime and verifies bytes even on HEAD',async()=>{
  const {prepareApplicationRuntime}=await import('../../../ops/catalogue/edge/application-runtime.mjs');
  const generation='d'.repeat(64), file='/_next/static/chunks/AcD45_aZ.js';
  const signed='/_next/static/chunks/AbCdEFgh.js';
  const content=new TextEncoder().encode('export{}');
  const files=new Map([file,signed,file+'.map','/game/title.html','/catalogue-runtime'+file].map(path=>[path,content] as const));
  const runtime=['/catalogue-runtime'+signed];
  await expect(prepareApplicationRuntime({generation,runtime:[]},files)).rejects.toThrow();
  const pack=await prepareApplicationRuntime({generation,runtime},files);
  expect(pack.manifest.entries.map(([name])=>name)).toEqual([file]);
  const router=applicationRouter(current,pack.manifest);
  const {env,calls}=fixture();
  const read=vi.fn(async (r:Request)=>{
    expect([...r.headers]).toEqual([]);
    expect(r.method).toBe('GET');
    expect(r.url).toBe('https://private.invalid/'+pack.manifest.entries[0][2]);
    return new Response(content,{headers:{'content-length':String(content.length)}});
  });
  const bindings={...env,APP_RUNTIME_PIN:pack.pin,APP_RUNTIME_BYTES:{fetch:read},PUBLIC_CATALOGUE_GENERATION:generation};
  const send=(path:string,method='GET')=>router.fetch(new Request(origin+path,{method,headers:{
    'cf-connecting-ip':'192.0.2.44',cookie:'session=x',authorization:'Bearer example'}}),bindings);
  const response=await send(file+'?v=xyz');
  expect(response.headers.get('content-type')).toContain('javascript');
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(await response.text()).toBe('export{}');
  expect((await send(file,'HEAD')).body).toBeNull();
  expect(calls).toEqual([]);
  for(const path of [signed,'/catalogue-runtime'+signed,file+'.map','/game/title.html'])
    expect(await (await send(path)).text()).toBe('origin');
  bindings.APP_RUNTIME_PIN=rollback;
  expect((await send(file)).status).toBe(503);
  bindings.APP_RUNTIME_PIN=pack.pin;
  bindings.PUBLIC_CATALOGUE_GENERATION=rollback;
  expect((await send(file)).status).toBe(503);
  bindings.PUBLIC_CATALOGUE_GENERATION=generation;
  expect(read).toHaveBeenCalledTimes(2);
  for(const [text,status] of [['export{}',200],['export{',503],['export{}!',503],['export[]',503]] as const){
    read.mockResolvedValueOnce(new Response(text));
    expect((await send(file)).status).toBe(status);
  }
  content[0]=0;
  expect((await send(file,'HEAD')).status).toBe(503);
  expect((await send(file)).status).toBe(503);
  expect(calls).toHaveLength(4);
});

it('holds all traffic except the canonical redirect and a pinned no-store shell proof',async()=>{
  const {heldWithdrawalRouter}=await import('../../../ops/catalogue/edge/application-router.mjs');
  const gateway=heldWithdrawalRouter(current,rollback);
  const {env,calls}=fixture();
  const send=(url:string,method='HEAD',headers={})=>gateway.fetch(new Request(url,{
    method,headers:{'cf-connecting-ip':'192.0.2.44',...headers}}),env);
  expect((await send('https://verdict.games/')).headers.get('location')).toBe(origin+'/');
  for(const p of ['/','/about?x','/api/search','/sitemap.xml','/game/demo','/auth/confirm','/_next/static/a.js']){
    const r=await send(origin+p);
    expect(r.status).toBe(503);
    expect(r.headers.get('cache-control')).toContain('no-store');
  }
  for(const method of ['GET','POST','OPTIONS'])expect((await send(origin+'/about',method)).status).toBe(503);
  expect((await send(origin+'/about','HEAD',{cookie:'a=b'})).status).toBe(503);
  expect(calls).toEqual([]);
  expect((await send(origin+'/about')).status).toBe(503);
  expect(calls).toEqual(['shell']);
  const headers={'cache-control':'private, no-store','x-verdict-build':rollback,
    'content-type':'text/html','x-verdict-binding-pin':'SHELL:'+current,'x-extra':'private'};
  env.SHELL.fetch=async()=>new Response(null,{headers});
  const proof=await send(origin+'/about');
  expect(proof.status).toBe(200);
  expect(proof.headers.get('x-extra')).toBeNull();
  expect(proof.headers.get('x-verdict-build')).toBe(rollback);
  headers['x-verdict-build']=current;
  expect((await send(origin+'/about')).status).toBe(503);
});

it.each(['GET','HEAD'])('preserves the developer alias in both gateway releases for %s',async method=>{
  for(const pin of [current,rollback]){
    const {send,calls,env}=fixture(pin);
    const path='/developers/iron-gate-studio';
    for(const suffix of ['','/']){
      const res=await send(path+suffix+'?from=valheim',{},method);
      expect(res.status).toBe(308);
      expect(res.headers.get('location')).toBe(origin+'/developers/dvoid?from=valheim');
      expect(res.headers.get('cache-control')).toContain('no-store');
    }
    expect(calls).toEqual([]);
    for(const other of [path+'-2','/developers/dvoid','/api'+path])
      expect((await send(other,{},method)).status).not.toBe(308);
    expect((await send(path,{},'POST')).status).not.toBe(308);
    env.RELEASE_PIN='0'.repeat(64);
    expect((await send(path)).status).toBe(503);
  }
});
