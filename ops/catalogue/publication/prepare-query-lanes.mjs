import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareFrozenWindows,frozenRoleProof} from './frozen-windows.mjs';
import {buildPrivateServices} from './build-private-services.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Both builders consume exactly one verified compilation per interval. Only
// the generation differs. All six interval digests are independently checked.
export async function prepareQueryLanes({sources,compile,readVerifiedSources,start,count}){
  const [live,recovery]=sources;
  assert.notEqual(live.generation,recovery.generation);
  assert.deepEqual({...live,generation:recovery.generation},recovery);
  // Each observation already verifies both generations. Share the same
  // preflight and final observations so a slow second network read cannot
  // leave a single builder retaining every interval while the other waits.
  const checks=[];
  const reads=[0,0];
  let current;
  let stopped=false;
  const packets=[];
  const inputs=structuredClone(sources);
  const plans=await Promise.all(inputs.map((source,index)=>prepareFrozenWindows({
    source,start,count,readVerifiedSource:async()=>{
      const step=reads[index]++;
      assert.ok(step<2);
      const observed=await (checks[step]??=readVerifiedSources());
      assert.deepEqual(observed,inputs);
      return observed[index];
    },
    async compile({issued,expires}){
      assert.ok(!stopped);
      current??={issued,first:index,...Promise.withResolvers()};
      const shared=current;
      assert.equal(issued,shared.issued);
      if(shared.first!==index){
        current=undefined;
        shared.resolve(Promise.resolve().then(()=>compile(issued)));
      }
      const {parts,owner,receipt}=await shared.promise;
      assert.equal(issued,receipt.issued);
      assert.equal(expires,receipt.expires);
      const values=[parts.search.value,parts.genre.value,owner].map(value=>({...value,generation:source.generation}));
      assert.deepEqual(values.map(digest),receipt.pins[index]);
      const [SEARCH,EXPLORE,OWNER]=values;
      if(issued===start)packets[index]={SEARCH,EXPLORE,OWNER};
      return {...receipt,SEARCH,EXPLORE,OWNER};
    }
  }))).catch(error=>{
    stopped=true;
    current?.reject(error);
    throw error;
  });
  assert.equal(current,undefined);
  return plans.map((plan,index)=>{
    const packet=packets[index];
    for(const [role,value] of Object.entries(packet))frozenRoleProof(plan,role,value);
    return {plan,packet};
  });
}

export async function compileQueryLane({plan,packet},build,pin){
  const {SEARCH,EXPLORE,OWNER}=packet;
  const part=value=>({value,pin:digest(value)});
  return buildPrivateServices({build,generation:plan.source.generation,pin,owner:OWNER,
    parts:{search:part(SEARCH),genre:part(EXPLORE)},frozen:plan});
}
