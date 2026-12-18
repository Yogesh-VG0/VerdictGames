import test from 'node:test';
import assert from 'node:assert/strict';
import { hashShell, publicShell } from '../edge/public-shell.mjs';
import { prepareApplicationShell, preparePublicShell } from './prepare-public-shell.mjs';

const generation='a'.repeat(64);
const body=new TextEncoder().encode('public page');
const hash=await hashShell(body);
test('preparation pins both public responses to the earliest expiry',async()=>{
  const issued=Date.now();
  const hero=Array.from({length:13},(_,i)=>'<button aria-label="Go to slide '+(i+1)+': Title"></button>').join('');
  const prepare=overrides=>preparePublicShell({issued,generation,certificateExpires:issued+20000,
    render:async path=>({sourceGeneration:generation,validUntil:issued+(path==='/'?5000:8000),complete:true,
      response:new Response('<html><a href="/game/example">'+path+hero+'</a><a href="https://yogeshv.me">Author</a></html>',
        {headers:{'content-type':'text/html'}}),...overrides})});
  for(const content of ['',hero+'Some game collections are temporarily unavailable']){
    const response=new Response('<html><a href="/game/title"></a><a href="https://yogeshv.me"></a>'+content+'</html>',
      {headers:{'content-type':'text/html'}});
    await assert.rejects(prepare({response}),/Incomplete homepage/);
  }
  await assert.rejects(preparePublicShell({generation,issued,certificateExpires:issued+20000,paths:['/','/explore?type=all-time&sort=rating','/calendar'],
    render:async path=>({sourceGeneration:generation,validUntil:issued+5000,complete:true,
      response:new Response('<html><a href="/game/example">'+path+hero+'</a><a href="https://yogeshv.me">Author</a>'+
        (path==='/calendar'?'Some release sources are unavailable.':'')+'</html>',{headers:{'content-type':'text/html'}})})}),/Incomplete ranking/);
  const pack=await prepare({});
  assert.equal(pack.manifest.expires,issued+5000);
  assert.equal(pack.files.size,2);
  for(const bad of [{complete:false},{sourceGeneration:'b'.repeat(64)},{validUntil:issued},
    {response:new Response('private',{headers:{'set-cookie':'private','content-type':'text/html'}})}]){
    await assert.rejects(prepare(bad));
  }
});
async function fixture(t) {
  const issued=Date.parse('2026-12-16T10:00:00Z');
  t.mock.timers.enable({apis:['Date'],now:issued});
  const release={generation,issued,expires:issued+60000,pages:[{path:'/',hash,size:body.length}]};
  const app=publicShell(release);
  const env={PUBLIC_CATALOGUE_GENERATION:generation,READ_ADMISSION_GENERATION:generation,
    PUBLIC_SHELL_MANIFEST:await hashShell(new TextEncoder().encode(JSON.stringify(release))),
    READ_ADMISSION:{getByName:()=>({reserve:async (_,start)=>({start,ok:true,hold:32})})},
    VISIBILITY:{prepare:()=>({bind:(gen,pin)=>({all:async()=>({success:true,meta:{rows_read:3},results:[{permitted:Number(gen===generation&&pin===generation)}]})})})},
    SHELL_BYTES:{fetch:async req=>{
      assert.equal(req.url,'https://private.invalid/'+hash);
      return new Response(body,{headers:{'content-length':String(body.length)}});
    }},
    APP:{fetch:async()=>new Response('dynamic')}};
  return {env,send:(path='/',headers={},method='GET')=>app.fetch(
    new Request('https://www.verdict.games'+path,{method,headers:{accept:'text/html',...headers}}),env)};
}
test('cold start verifies prebuilt bytes, withdrawal during fetch prevents reuse',async t=>{
  const {send,env}=await fixture(t);
  const res=await send();
  assert.equal(await res.text(),'public page');
  assert.match(res.headers.get('cache-control'),/no-store/);
  assert.equal(await (await send('/',{},'HEAD')).text(),'');
  const good=env.SHELL_BYTES.fetch;
  for(const reply of [()=>new Response('wrong bytes',{headers:{'content-length':'11'}}),
      ()=>new Response(null,{status:404}),()=>{throw Error('timeout')},
      req=>{env.VISIBILITY=null;return good(req)}]){
    env.SHELL_BYTES.fetch=reply;
    assert.equal((await send()).status,503);
  }
});
test('private and non-document variants stay on the app',async t=>{
  const {send}=await fixture(t);
  for(const key of ['cookie','authorization','rsc','next-action','next-url','range','origin','next-router-prefetch']){
    assert.equal(await (await send('/',{[key]:'1'})).text(),'dynamic');
  }
  for(const path of ['/api/auth/me','/library','/?foo','/explore?platform=pc'])
    assert.equal(await (await send(path)).text(),'dynamic');
  assert.equal(await (await send('/',{},'POST')).text(),'dynamic');
  assert.equal((await send('/__shell/'+hash)).status,404);
});
test('drift, quota refusal and expiry fail closed',async t=>{
  const {send,env}=await fixture(t);
  for(const key of ['PUBLIC_SHELL_MANIFEST','READ_ADMISSION_GENERATION','PUBLIC_CATALOGUE_GENERATION','READ_ADMISSION']){
    const old=env[key];env[key]='bad';assert.equal((await send()).status,503);env[key]=old;
  }
  const good=env.SHELL_BYTES.fetch;
  env.SHELL_BYTES.fetch=req=>{t.mock.timers.tick(60000);return good(req)};
  assert.equal((await send()).status,503);
  assert.equal((await send()).status,503);
});

test('only a complete offline application pack can skip catalogue admission',async t=>{
  const issued=Date.now(),build='b'.repeat(64);
  t.mock.timers.enable({apis:['Date'],now:issued});
  const prepare=(content='',upstreamRequests=0,headers={})=>prepareApplicationShell({build,issued,
    render:async path=>({upstreamRequests,response:new Response(
      '<html>'+path+content+'<a href="https://yogeshv.me">Creator</a></html>',
      {headers:{'content-type':'text/html',...headers}})})});
  await assert.rejects(prepare('',1));
  await assert.rejects(prepare('',0,{'set-cookie':'session=example'}));
  await assert.rejects(prepare('<a href="/game/withdrawn">'));
  await assert.rejects(prepare('x'.repeat(1048577)));
  await assert.rejects(preparePublicShell({paths:['/calendar']}),/Unsupported/);
  const {manifest,files,pin}=await prepare();
  assert.equal(files.size,8);
  assert.throws(()=>publicShell({...manifest,pages:manifest.pages.slice(1)}));
  const shell=publicShell({generation,issued,expires:issued+20000,pages:[{path:'/',hash,size:body.length}]},manifest);
  const env={APP_BUILD:build,APP_SHELL_MANIFEST:pin,SHELL_BYTES:{fetch:async req=>{
    const bytes=files.get(new URL(req.url).pathname.slice(1));
    return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
  }}};
  const read=path=>shell.fetch(new Request('https://www.verdict.games'+path,{headers:{accept:'text/html'}}),env);
  assert.equal((await read('/')).status,503);
  for(const {path} of manifest.pages){
    const res=await read(path);
    assert.equal(res.headers.get('x-verdict-build'),build);
    assert.ok((await res.text()).includes(path));
  }
  for(const key of ['APP_BUILD','APP_SHELL_MANIFEST']){
    const original=env[key];env[key]=generation;
    assert.equal((await read('/news')).status,503);
    env[key]=original;
  }
  t.mock.timers.tick(86400000);
  assert.equal((await read('/news')).status,503);
});

test('private fallback overrides shared cache directives on success and error and retains session cookies',async t=>{
  const {send,env}=await fixture(t);
  env.APP.fetch=async req=>new Response(req.headers.get('cookie')??'guest',{status:401,headers:{
    'set-cookie':'session=; Max-Age=0','cache-control':'public','cloudflare-cdn-cache-control':'max-age=600'}});
  for(const cookie of ['alpha','bravo','']){
    const res=await send('/',{cookie});
    assert.equal(res.status,401);
    assert.equal(await res.text(),cookie);
    assert.match(res.headers.get('set-cookie'),/Max-Age=0/);
    assert.match(res.headers.get('cloudflare-cdn-cache-control'),/no-store/);
  }
  env.APP.fetch=async()=>new Response('app',{headers:{'cache-control':'public'}});
  for(const path of ['/api/auth/me','/api/library','/profile/example','/admin','/settings','/library/lists/example','/auth/confirm'])
    assert.match((await send(path)).headers.get('cache-control'),/no-store/);
  assert.equal((await send('/api/news')).headers.get('cache-control'),'public');
  env.APP.fetch=()=>{throw Error('offline')};
  assert.equal((await send('/library')).status,503);
});

test('visibility checks close the admission lane on missing or excessive D1 measurements',async t=>{
  const {send,env}=await fixture(t);
  const closed=[];
  env.READ_ADMISSION.getByName=()=>({
    reserve:async(_,start)=>({ok:true,start,hold:32}),
    close:async start=>closed.push(start)
  });
  for(const rows_read of [undefined,-1,33,2.5,32]){
    env.VISIBILITY.prepare=()=>({bind:()=>({all:async()=>({
      success:true,meta:{rows_read},results:[{permitted:1}]
    })})});
    assert.equal((await send()).status,rows_read===32?200:503);
  }
  assert.deepEqual(closed,Array(4).fill(Date.parse('2026-12-16T00:00:00Z')));
});

test('offline forms exclude tokens, cookies, redirects and router traffic',async()=>{
  const issued=Date.now();
  const prepare=meta=>prepareApplicationShell({build:generation,issued,includeForms:true,render:async path=>({
    upstreamRequests:0,response:new Response('<html>'+meta+'<a href="https://yogeshv.me">Creator</a>'+path+
      (path==='/settings'?'Please sign in to edit your profile.':'')+'</html>',
      {headers:{'content-type':'text/html'}})
  })});
  await assert.rejects(prepare(''),/privacy metadata/);
  const pack=await prepare('<meta name="robots" content="noindex, nofollow">');
  const handler=publicShell(pack.manifest);
  const env={APP_BUILD:generation,APP_SHELL_MANIFEST:pack.pin,
    SHELL_BYTES:{fetch:async req=>{
      const file=pack.files.get(new URL(req.url).pathname.slice(1));
      return new Response(file,{headers:{'content-length':String(file.length)}});
    }},APP:{fetch:async()=>new Response('dynamic')}};
  const read=(path,headers={})=>handler.fetch(new Request('https://www.verdict.games'+path,
    {headers:{accept:'text/html',...headers}}),env);
  assert.doesNotThrow(()=>publicShell({...pack.manifest,pages:pack.manifest.pages.filter(p=>p.path!=='/settings')}));
  for(const path of ['/reset-password','/auth/confirm','/settings']){
    const form=await read(path);
    assert.equal(form.headers.get('x-verdict-build'),generation);
    assert.equal(form.headers.get('referrer-policy'),'no-referrer');
    assert.equal(form.headers.get('x-robots-tag'),'noindex, nofollow');
    for(const res of [await read(path+'?code=fixture'),await read(path,{cookie:'session=example'}),
        await read(path,{authorization:'Bearer example'}),await read(path,{rsc:'1'})]){
      assert.match(res.headers.get('cache-control'),/no-store/);
      assert.equal(await res.text(),'dynamic');
    }
  }
});

test('neutral documents carry no personalized data and require independent owner confirmation',async()=>{
  const issued=Date.now();
  const {manifest,files,pin}=await prepareApplicationShell({build:generation,issued,includeViews:true,
    render:async path=>{
      const view=path.includes('__vg_prepare')?(path.startsWith('/search')?'search':path.startsWith('/explore')?'genre':'owned'):'';
      return {upstreamRequests:0,response:new Response('<html><meta name="robots" content="noindex, nofollow">'+
        '<div data-offline-view="'+view+'">'+path+'</div>'+(path==='/settings'?'Please sign in to edit your profile.':'')+
        '<a href="https://yogeshv.me">Creator</a></html>',
        {headers:{'content-type':'text/html'}})};
    }});
  const shell=publicShell(manifest);
  let status=404,reads=0;
  const env={APP_BUILD:generation,APP_SHELL_MANIFEST:pin,SHELL_BYTES:{fetch:async req=>{
    reads++;
    const bytes=files.get(new URL(req.url).pathname.slice(1));
    return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
  }},APP:{fetch:async request=>{
    if (request.method!=='HEAD') return new Response('dynamic');
    assert.equal(request.url,'https://www.verdict.games/api/lists/example?scope=mine');
    assert.equal(request.headers.get('cookie'),'session=alpha');
    return new Response(null,{status,headers:{'cache-control':'private, no-store'}});
  }}};
  const read=(path,headers={})=>shell.fetch(new Request('https://www.verdict.games'+path,
    {headers:{accept:'text/html',cookie:'session=alpha',...headers}}),env);
  for (status of [404,401,302,200,503]){
    const res=await read('/library/lists/example');
    assert.equal(res.status,[404,401].includes(status)?404:503);
    assert.equal(reads,0);
  }
  status=204;
  const own=await read('/library/lists/example');
  assert.equal(own.status,200);
  assert.match(own.headers.get('cache-control'),/no-store/);
  assert.match(own.headers.get('x-robots-tag'),/noindex/);
  assert.doesNotMatch(await own.text(),/alpha|example/);
  for(const path of ['/search','/search?q=...','/search?q=foo&q=bar','/search?q=foo&tab=deals','/explore']){
    assert.equal(await (await read(path)).text(),'dynamic');
  }
  assert.equal((await read('/search?__vg_prepare=search')).status,404);
  assert.equal(await (await read('/search?q=foo',{rsc:'1'})).text(),'dynamic');
  for(const path of ['/search?q=foo&platform=PC','/explore?type=genre&genre=puzzle']){
    const res=await read(path);
    assert.equal(res.headers.get('x-verdict-build'),generation);
    assert.doesNotMatch(await res.text(),/foo|alpha|puzzle/);
  }
});

test('prepared JSON shares visibility and pins, never accepts personalized or changed queries',async t=>{
  const {env}=await fixture(t);
  const issued=Date.now(), path='/api/search?q=fixture';
  const bytes=new TextEncoder().encode('{"success":true}');
  const release={generation,issued,expires:issued+1000,pages:[{path,size:bytes.length,hash:await hashShell(bytes)}]};
  const app=publicShell(release);
  env.PUBLIC_SHELL_MANIFEST=await hashShell(new TextEncoder().encode(JSON.stringify(release)));
  env.SHELL_BYTES={fetch:()=>new Response(bytes,{headers:{'content-length':String(bytes.length)}})};
  const get=(target=path,headers={})=>app.fetch(new Request('https://www.verdict.games'+target,
    {headers:{accept:'application/json',...headers}}),env);
  const response=await get();
  assert.match(response.headers.get('content-type'),/application\/json/);
  assert.match(response.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await response.json(),{success:true});
  for (const h of [{cookie:'x=y'},{authorization:'Bearer fixture'},{rsc:'1'},{accept:'text/html'}])
    assert.equal(await (await get(path,h)).text(),'dynamic');
  assert.equal(await (await get(path+'&page=2')).text(),'dynamic');
  assert.throws(()=>publicShell({...release,pages:[{...release.pages[0],path:'/api/lists/example?scope=mine'}]}));
  env.VISIBILITY=null;
  assert.equal((await get()).status,503);
});

test('private embedded HTML retains inherited pins, UTF-8 bytes, integrity and callback fallback',async()=>{
  const {embeddedApplication}=await import('../edge/public-shell.mjs');
  const pack=await prepareApplicationShell({build:generation,issued:Date.now(),render:async path=>({
    upstreamRequests:0,response:new Response('<html>\u8a66\u5408<a href="https://yogeshv.me">Creator</a>'+path+'</html>',
      {headers:{'content-type':'text/html'}})
  })});
  const env=Object.create({APP_BUILD:generation,APP_SHELL_MANIFEST:pack.pin,APP:{fetch:()=>new Response('dynamic')}});
  const files=Object.fromEntries([...pack.files].map(([hash,bytes])=>[hash,new TextDecoder().decode(bytes)]));
  const send=(path='/about')=>embeddedApplication(pack.manifest,files).fetch(new Request('https://www.verdict.games'+path,
    {headers:{accept:'text/html'}}),env);
  assert.match(await (await send()).text(),/\u8a66\u5408/);
  assert.equal(await (await send('/about?code=x')).text(),'dynamic');
  assert.equal((await send('/__shell/test')).status,404);
  const key=pack.manifest.pages.find(p=>p.path==='/about').hash;
  files[key]=files[key].replace('Creator','Changed');
  assert.equal((await send()).status,503);
  assert.throws(()=>embeddedApplication({...pack.manifest,kind:undefined},files));
});
test('headerless Worker assets still require the exact size and digest',async t=>{
  const {send,env}=await fixture(t);
  const stream=(text,headers)=>new Response(new ReadableStream({
    start(controller){
      for(const part of [text.slice(0,3),text.slice(3)])controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    }
  }),{headers});
  env.SHELL_BYTES.fetch=()=>stream('public page');
  assert.equal(await (await send()).text(),'public page');
  for(const reply of [()=>stream('public pag'),()=>stream('public pages'),()=>stream('public fake'),
    ()=>stream('public page',{'content-length':'12'}),()=>stream('public page',{'set-cookie':'bad=1'})]){
    env.SHELL_BYTES.fetch=reply;
    assert.equal((await send()).status,503);
  }
});
