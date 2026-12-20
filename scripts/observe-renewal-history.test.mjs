import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renewalEvidence,observedRollover} from './observe-renewal-history.mjs';

const hour=3600000, midnight=Date.UTC(2026,11,22);
const pin=n=>String(n).repeat(64);
const cycles=[1,2,3].map(i=>{
  const at=midnight+(i-3)*6*hour-hour;
  return {at,phase:'accepted',operation:'scheduled',run:String(i),head:'a'.repeat(40),
    previousPages:at+2*hour,pages:at+8*hour,catalogue:at+24*hour,
    generation:pin(i),recovery:pin(i+3),predecessor:pin(i-1),build:pin(7),routePin:pin(8),candidate:pin(9)};
});
const samples=cycles.map(({at,generation,build,pages,catalogue})=>({at:at+hour/2,games:20,generation,build,pages,catalogue}));
test('three scheduled renewals require independent observations and exact continuity',()=>{
  assert.equal(renewalEvidence(cycles,samples),true);
  for(const patch of [{operation:'operator'},{phase:'queued'},{run:'1'},{head:'b'.repeat(40)},
    {predecessor:pin(9)},{previousPages:cycles[1].at},{recovery:pin(1)}]){
    assert.equal(renewalEvidence([cycles[0],{...cycles[1],...patch},cycles[2]],samples),false);
  }
  for(const patch of [{games:0},{build:pin(2)},{catalogue:1},{pages:2},{generation:pin(7)},{at:midnight}])
    assert.equal(renewalEvidence(cycles,[samples[0],{...samples[1],...patch},samples[2]]),false);
  assert.equal(renewalEvidence(cycles,samples.slice(1)),false);
});
test('rollover needs populated unexpired observations on both sides of midnight UTC',()=>{
  const after={...samples[2],at:midnight+1};
  assert.equal(observedRollover(samples,midnight),false);
  assert.equal(observedRollover([...samples,after],midnight),true);
  assert.equal(observedRollover([...samples,{...after,pages:midnight}],midnight),false);
});
