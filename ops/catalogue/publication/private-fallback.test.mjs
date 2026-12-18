import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateFallback} from '../edge/private-fallback.mjs';
import {privateApplicationEntry} from '../edge/build-panel-origin.mjs';

test('private fallback preserves account context and isolates each release',async()=>{
  const pin='a'.repeat(64),generation='b'.repeat(64),marker='x-verdict-private-application';
  const env={RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:generation};
  const bridge=privateFallback(pin,generation);
  let calls=0;
  const app=privateFallback(pin,generation,{async fetch(r){
    calls++;
    assert.equal(r.headers.get(marker),null);
    assert.equal(r.headers.get('cookie'),'fixture=true');
    assert.equal(await r.text(),'test');
    return new Response('ok',{headers:{'set-cookie':'fixture=false','cache-control':'public'}});
  }});
  const req=()=>new Request('https://www.verdict.games/api/auth/bootstrap',{
    method:'POST',headers:{cookie:'fixture=true'},body:'test'});
  const remote={fetch:r=>app.fetch(r,env)};
  const result=await bridge.fetch(req(),{...env,PRIVATE_APPLICATION:remote});
  assert.equal(await result.text(),'ok');
  assert.equal(result.headers.get(marker),null);
  assert.equal(result.headers.get('set-cookie'),'fixture=false');
  assert.equal(result.headers.get('cache-control'),'private, no-store');
  assert.equal((await app.fetch(req(),env)).status,503);
  for(const bad of [{RELEASE_PIN:generation},{PUBLIC_CATALOGUE_GENERATION:pin},{SUPABASE_SERVICE_ROLE_KEY:'fixture'},
    {PRIVATE_APPLICATION:{fetch:()=>new Response('unmarked')}}]){
    assert.equal((await bridge.fetch(req(),{...env,PRIVATE_APPLICATION:remote,...bad})).status,503);
  }
  assert.equal(calls,1);
  assert.match(privateApplicationEntry(pin,generation,'./bundle/index.mjs'),/privateFallback/);
  assert.throws(()=>privateApplicationEntry(pin,generation,'../invalid.js'));
});
