import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cataloguePathPatterns } from './catalogue-paths.mjs';

test('only approved catalogue routes can match a rewrite, with a single capture', () => {
  const paths = ['/game/a','/game/abc','/developers/a','/developers/a_b'];
  const rules = cataloguePathPatterns(paths).map(src => new RegExp(src));
  for (const path of paths) {
    const matches = rules.map(rule => rule.exec(path)).filter(Boolean);
    assert.equal(matches.length, 1);
    assert.deepEqual([...matches[0]], [path, path.slice(1)]);
  }
  for (const path of ['/game/a/', '/game/ab', '/game/ABC', '/game/a_b', '/game/a/admin', '/api/games/a']) {
    assert.equal(rules.some(rule => rule.test(path)), false);
  }
});

test('reject invalid inventories and expression metacharacters', () => {
  for (const invalid of [[], ['/game/a','/game/a'], ['/game/a|b'], ['/developers/../admin'],
    ['/game/(.*)'], ['/game/' + 'x'.repeat(101)], [null], ['/game/a?b'], ['/admin/users']]) {
    assert.throws(() => cataloguePathPatterns(invalid));
  }
});
import { retainedTrialPlan, catalogueTrialRoutes, retainedTrialRoutes } from './catalogue-trial-routes.mjs';
import { catalogueOrigin, catalogueIngress, privateFields, trialIngress } from './catalogue-ingress.mjs';

const key = 'c'.repeat(64);
const capturedAt = Date.now() - 1000;
const release = {deployment:'vgcat-'+'a'.repeat(32),generation:'b'.repeat(64),capturedAt,expires:capturedAt+21600000};
function request(path='/game/a', extra={}, encoding='gzip') {
  const req = new Request(catalogueIngress+path,{headers:{
    'x-vg-origin':key,'x-vg-catalogue-trial':release.deployment,...extra,
  }});
  return Object.assign(req,{cf:{clientAcceptEncoding:encoding}});
}

test('retained renewals enforce inventory and pilot limits independently of future rollout capacity',()=>{
  const pair=['/game/portal-2','/developers/wooden-crow'];
  const paths=pair.concat(Array.from({length:4000},(_,i)=>'/game/'+String(i).padStart(100,'a')));
  const id=release.deployment;
  const plan=retainedTrialPlan(paths,id);
  assert.equal(plan.fullTrialFits,false);
  assert.ok(plan.privateRouteCount>100);
  assert.equal(plan.retainedTrialCount,4);
  assert.throws(()=>catalogueTrialRoutes(paths,id),/capacity/);
  assert.throws(()=>retainedTrialRoutes(id,3),/capacity/);
  assert.throws(()=>retainedTrialPlan(paths.slice(1),id),/Missing/);
  assert.throws(()=>retainedTrialPlan([...pair,'/api/private'],id),/path/);
  assert.throws(()=>retainedTrialPlan([...pair,...pair],id),/inventory/);
  assert.equal(retainedTrialPlan(pair,id).privateRouteCount,catalogueTrialRoutes(pair,id).length);
});

test('only opt-in GET requests can reach the private trial, within provider limits',()=>{
  const paths=['/game/a','/developers/b'];
  const rules=catalogueTrialRoutes(paths,release.deployment);
  assert.throws(()=>catalogueTrialRoutes(paths,release.deployment,rules.length-1));
  for(const rule of rules){
    assert.deepEqual(rule.methods,['GET']);
    assert.ok(rule.missing.length<=16);
    for(const field of ['cookie','authorization','x-vg-origin','x-verdict-history'])
      assert.ok(rule.missing.some(x=>x.key===field));
    assert.ok(rule.has.some(x=>x.key==='x-vg-catalogue-trial' && x.value==='^'+release.deployment+'$'));
    assert.equal(rule.transforms[0].args,'$VERDICT_CATALOGUE_ORIGIN_KEY');
  }
});

test('reject direct, stale, personal, unsupported and incompatible reads before service execution',async()=>{
  let calls=0;
  const service={fetch(){calls++;throw Error()}};
  const read=catalogueOrigin(service,key,release);
  for(const h of [...privateFields,'x-verdict-history','x-vg-origin','x-vg-catalogue-trial','next-url','rsc'])
    assert.equal((await read(request(undefined,{[h]:'1'}))).status,404);
  for(const path of ['/game/a?x=2','/api/auth/me','/packs/a.bin','/vg-catalogue/private.json'])
    assert.equal((await read(request(path))).status,404);
  assert.equal((await read(request(undefined,{},'br, gzip;q=0'))).status,404);
  for(const expires of [Date.now()-1,release.expires+1])
    assert.equal((await catalogueOrigin(service,key,{...release,expires})(request())).status,404);
  assert.equal(calls,0);
});

test('one private service read, never retry withdrawal, redirect, invalid response or outage',async()=>{
  let calls=0;
  for(const status of [403,404,302,503,200]){
    const read=catalogueOrigin({fetch(req){
      calls++;
      assert.equal(req.headers.has('x-vg-origin'),false);
      assert.equal(req.headers.has('x-forwarded-host'),false);
      assert.equal(req.headers.get('x-verdict-service-generation'),release.generation);
      return new Response('private',{status,headers:{'set-cookie':'private'}});
    }},key,release);
    const res=await read(request(undefined,{'x-forwarded-host':'attacker.invalid'}));
    assert.equal(res.status,503);
    assert.equal(res.headers.get('cdn-cache-control'),'no-store');
    assert.equal(await res.text(),'');
  }
  assert.equal(calls,5);
});

test('pinned HTML and Flight are distinct and never shared',async()=>{
  for(const flight of [true,false]){
    let seen;
    const read=catalogueOrigin({fetch(req){
      seen=req;
      return new Response('bytes',{headers:{'content-type':flight?'text/x-component':'text/html',
        'content-encoding':'gzip','content-security-policy':"default-src 'self'",
        'cache-control':'private, no-store','x-nextjs-deployment-id':release.deployment,
        'server-timing':'verdict-pilot;desc="'+release.generation+'"'}});
    }},key,release);
    const res=await read(flight?request('/game/a?_rsc=ok',{rsc:'1','x-deployment-id':release.deployment}):request());
    assert.equal(res.status,200);
    assert.equal(seen.headers.has('rsc'),flight);
    assert.equal(seen.url,'https://www.verdict.games/game/a');
  }
});

test('expiry returns a document once to the guarded site without reading the expired pack',async()=>{
  const service={fetch(){throw Error('unexpected retry')}};
  const expires=Date.now()-1000;
  const read=catalogueOrigin(service,key,{...release,expires,capturedAt:expires-21600000});
  for(const path of ['/game/a','/developers/b']){
    const res=await read(request(path));
    assert.equal(res.status,307);
    assert.equal(res.headers.get('cache-control'),'private, no-store');
    assert.equal(res.headers.get('vercel-cdn-cache-control'),'no-store');
    const target=new URL(res.headers.get('location'));
    assert.equal(target.href,'https://www.verdict.games'+path+'?__vg_dynamic=1');
    assert.equal((await read(request(path+target.search))).status,404);
    for(const rule of catalogueTrialRoutes([path],release.deployment)){
      assert.ok(rule.missing.some(x=>x.type==='query' && target.searchParams.has(x.key)));
    }
    for(const headers of [{cookie:'session=x'},{authorization:'test'},{'x-vg-origin':'invalid'},
        {rsc:'1','x-deployment-id':release.deployment},{'next-router-prefetch':'1'}]){
      const rejected=await read(request(path,headers));
      assert.ok(rejected.status>=400);
      assert.equal(rejected.headers.has('location'),false);
    }
  }
  assert.equal((await read(request('/vg-catalogue/_next/static/chunks/client.js'))).status,404);
});

test('previous deployment can fetch only its verified browser graph within the current lease',async()=>{
  const prior='vgcat-'+'d'.repeat(32);
  const prefix='/vg-catalogue/_next/static/';
  const old=prefix+'chunks/previous.js', next=prefix+'chunks/next.js', font=prefix+'media/a.woff2';
  const assets={[prior]:{[old]:true,[font]:true},[release.deployment]:{[next]:true,[font]:true}};
  const calls=[];
  const service={fetch(req){
    calls.push(req.url);
    return new Response('client',{headers:{'cache-control':'public, max-age=31536000, immutable'}});
  }};
  const read=catalogueOrigin(service,key,{...release,assets});
  for (const path of [old+'?dpl='+prior,next+'?dpl='+release.deployment,font])
    assert.equal((await read(request(path))).status,200);
  const previous = {'x-vg-catalogue-trial':prior};
  for (const path of [old+'?dpl='+prior,font])
    assert.equal((await read(request(path,previous))).status,200);
  for (const path of [next, font+'?dpl='+release.deployment, '/game/a','/developers/b'])
    assert.equal((await read(request(path,previous))).status,404);
  for (const extra of [{cookie:'session=x'},{'x-vg-origin':'0'.repeat(64)},
    {'x-vg-catalogue-trial':'vgcat-'+'e'.repeat(32)},{rsc:'1','x-deployment-id':prior}])
    assert.equal((await read(request(old,{...previous,...extra}))).status,404);
  for (const path of [old+'?dpl='+release.deployment,next+'?dpl='+prior,old+'?dpl='+prior+'&v=1',
    old+'?dpl=vgcat-'+'e'.repeat(32),prefix+'chunks/unknown.js','/game/a?dpl='+prior])
    assert.equal((await read(request(path))).status,404);
  assert.equal((await read(request('/game/a',{rsc:'1','x-deployment-id':prior}))).status,404);
  const expires=Date.now()-1;
  const expired=catalogueOrigin(service,key,{...release,assets,expires,capturedAt:expires-21600000});
  assert.equal((await expired(request(old+'?dpl='+prior))).status,503);
  assert.deepEqual(calls,[old,next,font,old,font].map(p=>'https://www.verdict.games'+p));
});

test('same-slot HTTP trial needs a generation-specific grant and exact canary path', async () => {
  const trial = { ...release, client:'f'.repeat(64) };
  const env = { CATALOGUE_TRIAL_ACCESS:release.generation+':'+key,
    ACTIVE_GENERATION:release.generation, FLIGHT_GENERATION:release.generation,
    PUBLIC_GENERATION:release.generation, CLIENT_SHA256:trial.client,
    LEDGER:{}, VERDICT_VISIBILITY_ACCESS:'fixture' };
  const calls=[];
  const worker={fetch(req,bindings){
    calls.push([req.url,req.headers.has('x-vg-origin'),'CATALOGUE_TRIAL_ACCESS' in bindings]);
    return new Response('fixture',{headers:{'cache-control':'private, no-store',
      'content-encoding':'gzip','content-type':'text/html','content-security-policy':"default-src 'self'",
      'x-nextjs-deployment-id':release.deployment,'server-timing':'verdict-pilot;desc="'+release.generation+'"'}});
  }};
  const run=(req,changes={})=>trialIngress(req,worker,{...env,...changes},{},trial);
  const path='/game/portal-2';
  for (const field of Object.keys(env)) assert.equal((await run(request(path),{[field]:undefined})).status,404);
  for (const access of [key, 'a'.repeat(64)+':'+key, release.generation+':'+key+'0'])
    assert.equal((await run(request(path),{CATALOGUE_TRIAL_ACCESS:access})).status,404);
  for (const req of [request('/game/other'),request('/api/auth/me'),request(path,{cookie:'session'}),
    request(path,{'x-vg-origin':'0'.repeat(64)}),request('/vg-catalogue/_next/static/chunks/unknown.js')])
    assert.equal((await run(req)).status,404);
  assert.deepEqual(calls,[]);
  for (const url of [path,'/developers/wooden-crow']) assert.equal((await run(request(url))).status,200);
  assert.deepEqual(calls,[['https://www.verdict.games'+path,false,false],
    ['https://www.verdict.games/developers/wooden-crow',false,false]]);
});

test('retained trial selects only the two approved documents and their matching Flight paths', () => {
  const rules = retainedTrialRoutes(release.deployment);
  assert.equal(rules.length, 4);
  assert.throws(() => retainedTrialRoutes(release.deployment, 3));
  const matches = path => rules.filter(rule => new RegExp(rule.src).test(path));
  for (const path of ['/game/portal-2', '/developers/wooden-crow']) {
    const selected = matches(path);
    assert.equal(selected.length, 2);
    assert.equal(selected.filter(rule => rule.has.some(h => h.key === 'rsc')).length, 1);
    for (const rule of selected) {
      assert.deepEqual(rule.methods, ['GET']);
      assert.equal(new RegExp(rule.src).exec(path)[1], path.slice(1));
      assert.ok(rule.missing.some(h => h.key === 'cookie'));
      assert.ok(rule.has.some(h => h.key === 'x-vg-catalogue-trial' && h.value === '^'+release.deployment+'$'));
    }
  }
  for (const path of ['/game/portal', '/game/portal-20', '/developers/other', '/game/wooden-crow', '/api/auth/me'])
    assert.deepEqual(matches(path), []);
});

test('after rotation only the retained asset rule can forward the previous browser marker',()=>{
  const current=release.deployment, prior='vgcat-'+'1'.repeat(32), other='vgcat-'+'2'.repeat(32);
  const assets='/vg-catalogue/_next/static/chunks/previous.js';
  const rules=retainedTrialRoutes(current,4,prior);
  assert.equal(rules.length,4);
  for (const rule of rules) {
    const asset=new RegExp(rule.src).test(assets);
    const matcher=new RegExp(rule.has.find(item=>item.key==='x-vg-catalogue-trial').value);
    assert.ok(matcher.test(current));
    assert.equal(matcher.test(prior),asset);
    for(const id of [other,prior+'0','prefix'+prior,'']) assert.equal(matcher.test(id),false);
    for(const key of ['cookie','authorization','x-verdict-history','x-vg-origin'])
      assert.ok(rule.missing.some(item=>item.key===key));
  }
  assert.equal(rules.filter(rule=>new RegExp(rule.src).test(assets)).length,1);
  for(const value of [current,'',null,prior+'|.*',prior+'0',123])
    assert.throws(()=>retainedTrialRoutes(current,4,value));
});

test('ordinary navigation requires a separate grant and tracks the active graph without rotating CDN rules',async()=>{
  const { retainedPublicRoutes } = await import('./catalogue-trial-routes.mjs');
  const rules=retainedPublicRoutes(4);
  assert.equal(rules.length,4);
  assert.throws(()=>retainedPublicRoutes(3));
  const path='/game/portal-2', asset='/vg-catalogue/_next/static/chunks/example.js';
  function match(path,headers={}) {
    const url=new URL('https://www.verdict.games'+path);
    const h=new Headers({'accept-encoding':'gzip',...headers});
    const matches=({type,key,value})=>{
      const input=type==='host'?url.host:type==='query'?url.searchParams.get(key):h.get(key);
      return input!==null && (!value || new RegExp(value).test(input));
    };
    return rules.filter(r=>new RegExp(r.src).test(url.pathname) && r.has.every(matches) && !r.missing.some(matches)).length;
  }
  for(const rule of rules) {
    assert.ok(rule.missing.length<=16);
    assert.deepEqual(rule.methods,['GET']);
    assert.equal(rule.transforms[0].args,'$VERDICT_CATALOGUE_ORIGIN_KEY');
  }
  for(const p of [path,'/developers/wooden-crow',asset]) assert.equal(match(p),1);
  for(const p of ['/game/other','/api/auth/me',path+'?rawgId=42',path+'?__vg_dynamic=1']) assert.equal(match(p),0);
  for(const h of ['cookie','authorization','x-verdict-history','x-vg-origin','range','next-action'])
    assert.equal(match(path,{[h]:'1'}),0);
  const previous=release.deployment;
  for(const id of [previous,'vgcat-'+'e'.repeat(32)]) {
    const graph={...release,deployment:id,client:'f'.repeat(64),generation:id.slice(-1).repeat(64),
      assets:{[previous]:{[asset]:true}}};
    const grant=graph.generation+':'+key;
    const env={ACTIVE_GENERATION:graph.generation,FLIGHT_GENERATION:graph.generation,
      PUBLIC_GENERATION:graph.generation,CLIENT_SHA256:graph.client,LEDGER:{},VERDICT_VISIBILITY_ACCESS:'fixture'};
    let calls=0;
    const worker={fetch(req,bindings){
      calls++;
      assert.ok(!req.headers.has('x-vg-origin') && !('CATALOGUE_TRIAL_ACCESS' in bindings));
      if(new URL(req.url).pathname===asset) return new Response('asset',{headers:{'cache-control':'public, max-age=31536000, immutable'}});
      return new Response('ok',{headers:{'cache-control':'private, no-store','content-encoding':'gzip',
        'content-type':req.headers.has('rsc')?'text/x-component':'text/html','content-security-policy':"default-src 'self'",
        'x-nextjs-deployment-id':id,'server-timing':'verdict-pilot;desc="'+graph.generation+'"'}});
    }};
    const run=(p,h={},access='retained-v1:'+grant,version=graph)=>{
      const req=request(p);
      req.headers.delete('x-vg-catalogue-trial');
      for(const [k,v] of Object.entries(h))req.headers.set(k,v);
      return trialIngress(req,worker,{...env,CATALOGUE_TRIAL_ACCESS:access},{},version);
    };
    assert.equal((await run(path,{},grant)).status,404);
    for(const h of [{'x-vg-catalogue-trial':id},{cookie:'1'},{authorization:'1'},{'x-vg-origin':'bad'},
        {rsc:'1','x-deployment-id':'vgcat-'+'0'.repeat(32)}])
      assert.equal((await run(path,h)).status,404);
    for(const p of [path+'?__vg_dynamic=1',path+'?rawgId=42',asset+'?dpl=vgcat-'+'0'.repeat(32),'/game/other'])
      assert.equal((await run(p)).status,404);
    const redirected=await run(path+'?utm_source=abc');
    assert.equal(redirected.status,307);
    const location=new URL(redirected.headers.get('location'));
    assert.equal(location.origin,'https://www.verdict.games');
    assert.equal(location.searchParams.get('utm_source'),'abc');
    assert.equal(match(location.pathname+location.search),0);
    const expiry=Date.now()-1000;
    assert.equal((await run(path,{},undefined,{...graph,capturedAt:expiry-21600000,expires:expiry})).status,307);
    assert.equal(calls,0);
    const flight={rsc:'1','x-deployment-id':id};
    assert.equal(match(path,flight),1);
    assert.equal((await run(path)).status,200);
    assert.equal((await run(path+'?_rsc=42',flight)).status,200);
    assert.equal((await run(asset+'?dpl='+previous)).status,200);
    assert.equal(calls,3);
  }
});

test('an unmarked catalogue rule set retains exact document membership and fails closed on capacity',async()=>{
  const {cataloguePublicRoutes}=await import('./catalogue-trial-routes.mjs');
  const pair=['/game/portal-2','/developers/wooden-crow'];
  const paths=pair.concat(Array.from({length:11500},(_,i)=>'/game/example-game-'+i));
  const rules=cataloguePublicRoutes(paths);
  const compare=cataloguePublicRoutes(paths,100,['portal-2','example-game-10'])
    .find(r=>new RegExp(r.src).test('/compare'));
  const query=new RegExp(compare.has.find(c=>c.key==='g1').value);
  const plan=retainedTrialPlan(paths,'vgcat-'+'7'.repeat(32),undefined,['/game/portal-2','/game/example-game-10']);
  assert.equal(plan.combinedRouteCount,rules.length+1);
  assert.equal(plan.pickerCount,2);
  assert.throws(()=>retainedTrialPlan(paths,'vgcat-'+'7'.repeat(32),undefined,['/game/not-in-this-release']));
  assert.ok(query.test('portal-2') && query.test('example-game-10'));
  assert.ok(!query.test('portal-20') && !query.test('example-game-1'));
  assert.ok(compare.missing.length<=16);
  assert.throws(()=>cataloguePublicRoutes(paths,100,['absent']));
  assert.throws(()=>cataloguePublicRoutes(paths,100,['portal-2','portal-2']));
  assert.ok(rules.length<=100);
  assert.throws(()=>cataloguePublicRoutes(paths,rules.length-1),/capacity/);
  assert.throws(()=>cataloguePublicRoutes(paths.slice(1)),/verified/);
  const html=rules.slice(0,-2).map(rule=>new RegExp(rule.src));
  for(const path of [...pair,paths.at(-1),paths[5555]])
    assert.equal(html.filter(r=>r.test(path)).length,1);
  for(const path of ['/game/example-game-11500','/game/portal-2/','/developers/a','/api/auth/me'])
    assert.ok(html.every(r=>!r.test(path)));
  for(const rule of rules) {
    assert.ok(!rule.has.some(c=>c.key==='x-vg-catalogue-trial'));
    for(const key of ['authorization','cookie','x-vg-origin','__vg_dynamic','rawgId'])
      assert.ok(rule.missing.some(c=>c.key===key));
  }
});
