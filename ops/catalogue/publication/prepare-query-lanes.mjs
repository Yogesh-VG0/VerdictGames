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
  const current=new Map();
  const packets=[];
  const inputs=structuredClone(sources);
  const plans=await Promise.all(inputs.map((source,index)=>prepareFrozenWindows({
    source,start,count,readVerifiedSource:async()=>{
      const observed=await readVerifiedSources();
      assert.deepEqual(observed,inputs);
      return observed[index];
    },
    async compile({issued,expires}){
      if(!current.has(issued))current.set(issued,{result:compile(issued),readers:new Set()});
      const shared=current.get(issued);
      assert.ok(!shared.readers.has(index));
      shared.readers.add(index);
      if(shared.readers.size===2)current.delete(issued);
      const {parts,owner,receipt}=await shared.result;
      assert.equal(issued,receipt.issued);
      assert.equal(expires,receipt.expires);
      const values=[parts.search.value,parts.genre.value,owner].map(value=>({...value,generation:source.generation}));
      assert.deepEqual(values.map(digest),receipt.pins[index]);
      const [SEARCH,EXPLORE,OWNER]=values;
      if(issued===start)packets[index]={SEARCH,EXPLORE,OWNER};
      return {...receipt,SEARCH,EXPLORE,OWNER};
    }
  })));
  assert.equal(current.size,0);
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
