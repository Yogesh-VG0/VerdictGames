import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {assess,observe,dependencies} from './serving.mjs';

const generation='a'.repeat(64),release='b'.repeat(64),asset='/_next/static/a.css';
const inventory={routes:[
  {url:'/about',type:'page',handlers:['GET'],dependencies:['a']},
  {url:'/api/games/[slug]/reviews',type:'api',handlers:['GET']},
],modules:{a:{api:['/api/games/${slug}/reviews','/api/internal/activity'],entries:[{kind:'button',offset:1},{kind:'form',offset:3}]}}};
function evidence(){
  const row=(path,role)=>({method:'GET',path,status:200,
    receipt:{generation,release,role,contract:true,maxCpuMs:8,fallback:false,digestMatches:true,expectedRole:role}});
  return {generation,release,assets:[asset],bindings:{[asset]:'GATEWAY'},backend:[{path:'/api/internal/activity',role:'CATALOGUE',contract:true,release,generation,maxCpuMs:8,status:200,fallback:false}],actions:[{site:'a#3',release,generation,asserted:true}],
    traces:[{requests:[row('/about','SHELL'),row('/api/games/[slug]/reviews','ORIGIN'),row(asset,'GATEWAY')]}]};
}
test('real dispatch and private contract receipts cover an action, document, background read and asset',async()=>{
  assert.ok(dependencies(inventory).calls.every(c=>c.handler));
  assert.equal((await assess(inventory,evidence())).passed,true);
});
test('fail closed on missing telemetry, generation drift, unsafe cache, failed assets and expensive fallback',async()=>{
  for(const mutate of [
    e=>e.backend.pop(), e=>e.bindings[asset]='ORIGIN', e=>e.actions.pop(), e=>e.traces.pop(), e=>e.assets.push('/missing'),
    (_,r)=>r.pop(), (_,r)=>r[2].receipt.digestMatches=false, (_,r)=>r[0].status=503,
    (_,r)=>r[1].generation=release,(_,r)=>r[1].receipt.release=generation,
    (_,r)=>r[1].receipt.maxCpuMs=10.01,(_,r)=>r[1].receipt.fallback=true,
    (_,r)=>r[1].receipt.role='OWNER',(_,r)=>r[0].personal=true,(_,r)=>delete r[0].receipt,
    (_,r)=>r.push({...r[0],path:'/missing'}), e=>e.traces[0].errors=['pageerror']
  ]){
    const e=evidence();
    mutate(e,e.traces[0].requests);
    assert.equal((await assess(inventory,e)).passed,false,String(mutate));
  }
});
test('observer redacts parameters and retains incomplete and failed background requests',()=>{
  const page=new EventEmitter(),stop=observe(page,'https://local.test',inventory);
  const req={url:()=> 'https://local.test/api/games/private/reviews?token=secret',method:()=> 'GET',
    headers:()=>({authorization:'secret'}),resourceType:()=> 'fetch'};
  page.emit('request',req);
  page.emit('response',{request:()=>req,status:()=>503,headers:()=>({})});
  page.emit('requestfinished',req);
  page.emit('request',req);
  const result=stop();
  assert.deepEqual(result.requests.map(r=>r.status),[503,0]);
  assert.doesNotMatch(JSON.stringify(result),/private|secret/);
  assert.equal(page.listenerCount('request'),0);
});
