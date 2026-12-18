import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareFrozenWindows,frozenRoleProof} from './frozen-windows.mjs';
import {frozenService} from '../edge/frozen-service.mjs';
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const start=Date.parse('2026-12-18T17:45:00Z');
const source={generation:sha(1),revision:sha(2),epoch:6,build:sha(3),count:2,
  ordersPin:sha(4),ownerCards:true,certificateExpires:start+900000,ordersExpire:start+700000};
const compile=({issued,expires})=>{
  const common={generation:source.generation,issued,expires};
  return {...source,SEARCH:{...common,partition:'search'},EXPLORE:{...common,partition:'genre'},
    OWNER:{...common,cards:{},shapes:[]}};
};
const base={source,start,count:3,compile,readVerifiedSource:()=>({...source})};
test('reject uncovered intervals, changed owner generation and late source drift',async()=>{
  await assert.rejects(prepareFrozenWindows({...base,count:4}),/Invalid frozen/);
  await assert.rejects(prepareFrozenWindows({...base,compile:args=>{
    const r=compile(args);if(args.issued>start)r.OWNER.generation=sha('changed');return r;
  }}),/Invalid rebuilt interval/);
  let calls=0;
  await assert.rejects(prepareFrozenWindows({...base,readVerifiedSource:()=>({...source,epoch:source.epoch+calls++})}),/source drift/);
});
test('only the compiled lease is eligible, with a fresh visibility read and fail-closed expiry',async()=>{
  const plan=await prepareFrozenWindows({...base,compile:args=>{
    const r=compile(args); if(args.issued>start)r.OWNER.cards.example=['new'];return r;
  }});
  const owner=compile(plan.windows[0]).OWNER;
  const proof=frozenRoleProof(plan,'OWNER',owner);
  let now=start-1,allowed=true,reads=0;
  const env={READ_ADMISSION_GENERATION:source.generation,PUBLIC_CATALOGUE_GENERATION:source.generation,
    SHELL_GROUP_VISIBILITY:'1',OWNER_CARD_PIN:sha(owner),FROZEN_LEASE_PIN:plan.pin,
    READ_ADMISSION:{getByName:()=>({confirmShell:()=>{reads++;return allowed}})}};
  const handler=frozenService((value,key)=>({fetch:async(req,e)=>{
    assert.equal(e.OWNER_CARD_PIN,key);assert.equal(sha(value),key);
    return new Response(String(value.issued));
  }}),owner,proof,'OWNER',()=>now);
  const read=()=>handler.fetch(new Request('https://www.verdict.games/api/lists/example?scope=mine'),env);
  assert.equal((await read()).status,503);
  for(const row of plan.windows){
    now=row.issued;assert.equal(await (await read()).text(),String(now));
  }
  allowed=false;assert.equal((await read()).status,503);assert.equal(reads,4);
  allowed=true;now=plan.windows.at(-1).expires;assert.equal((await read()).status,503);
  now=start;env.FROZEN_LEASE_PIN=sha(6);assert.equal((await read()).status,503);
  plan.windows[1].pins[1]=sha(7);assert.throws(()=>frozenRoleProof(plan,'OWNER',owner));
});
