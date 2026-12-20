import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareQueryLanes} from './prepare-query-lanes.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

function fixture(){
  const start=1800000000000;
  const sources=['a','b'].map(c=>({generation:c.repeat(64),revision:hash('projection'),build:hash('build'),
    ordersPin:hash('orders'),count:1,epoch:4,ordersExpire:start+720000,certificateExpires:start+720000,ownerCards:true}));
  const calls=[];
  return {calls,start,sources,count:3,readVerifiedSources:async()=>structuredClone(sources),
    async compile(issued){
      calls.push(issued);
      const {generation,revision,epoch,ordersPin}=sources[0];
      const expires=issued+300000;
      const data={generation,issued,expires};
      const search={...data,partition:'search',records:[issued===start?1:2]};
      const genre={...data,partition:'genre'};
      const owner={...data,cards:{},shapes:[]};
      const pins=sources.map(({generation})=>[search,genre,owner].map(v=>hash({...v,generation})));
      return {parts:{search:{value:search},genre:{value:genre}},owner,
        receipt:{issued,expires,revision,epoch,ordersPin,pins}};
    }};
}

test('each interval is recomputed once and independently bound to each lane',async()=>{
  const input=fixture();
  const [a,b]=await prepareQueryLanes(input);
  assert.deepEqual(input.calls,[input.start,input.start+180000,input.start+360000]);
  assert.equal(a.plan.variants[0].length,2);
  for(const [i,w] of a.plan.windows.entries())assert.notDeepEqual(w.pins,b.plan.windows[i].pins);
});
test('rejects a recovery-only pin mismatch and source changes during compilation',async()=>{
  const input=fixture();
  await assert.rejects(prepareQueryLanes({...input,compile:async issued=>{
    const result=await input.compile(issued);
    result.receipt.pins[1][0]=hash('wrong');
    return result;
  }}));
  const changed=fixture();
  await assert.rejects(prepareQueryLanes({...changed,compile:async issued=>{
    changed.sources[1].epoch++;
    return changed.compile(issued);
  }}));
});

test('a failed reader stops both builders without speculative later intervals',async()=>{
  const input=fixture();
  await assert.rejects(prepareQueryLanes({...input,compile:async issued=>{
    const result=await input.compile(issued);
    result.receipt.pins[1][0]=hash('bad');
    return result;
  }}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(input.calls,[input.start]);
});

test('both lanes share one complete source observation at each boundary',async()=>{
  const input=fixture();
  let reads=0;
  await prepareQueryLanes({...input,readVerifiedSources:async()=>{
    await new Promise(resolve=>setImmediate(resolve));
    reads++;
    return structuredClone(input.sources);
  }});
  assert.equal(reads,2);
  assert.equal(input.calls.length,3);
});
