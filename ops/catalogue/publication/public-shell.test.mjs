import test from 'node:test';
import assert from 'node:assert/strict';
import { hashShell, publicShell } from '../edge/public-shell.mjs';
import { preparePublicShell } from './prepare-public-shell.mjs';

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
    VISIBILITY:{prepare:()=>({bind:(gen,pin)=>({first:async()=>({permitted:Number(gen===generation&&pin===generation)})})})},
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
