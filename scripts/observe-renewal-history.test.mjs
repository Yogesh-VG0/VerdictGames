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
test('selects only first attempts on main within the UTC and generation windows',async()=>{
  const {selectedObservations}=await import('./observe-renewal-history.mjs');
  const run=(id,at,patch={})=>({id,conclusion:'success',head_branch:'main',run_attempt:1,run_started_at:new Date(at).toISOString(),...patch});
  const runs=[run(1,midnight-hour/2),run(2,midnight+hour/2),
    run(3,midnight-1,{head_branch:'preview'}),run(4,midnight+1,{run_attempt:2}),
    run(5,midnight+2,{conclusion:'failure'}),run(6,midnight+2*hour)];
  assert.deepEqual(selectedObservations(runs,cycles,midnight).map(r=>r.id),[1,2]);
  assert.deepEqual(selectedObservations(runs.slice(2),[],midnight),[]);
});

test('routine publication requires the scheduled workflow or the exact external scheduler',async()=>{
  const {routineRun}=await import('./observe-renewal-history.mjs');
  const base={conclusion:'success',head_branch:'main',run_attempt:1,event:'workflow_dispatch',
    path:'.github/workflows/scheduled-maintenance.yml',actor:{id:123},triggering_actor:{id:123}};
  assert.equal(routineRun(base,'123'),true);
  const prepare={...base,path:'.github/workflows/prepare-protected-pair.yml'};
  assert.equal(routineRun({...prepare,event:'schedule'}),true);
  assert.equal(routineRun(prepare,'123'),false);
  assert.equal(routineRun(base),false);
  for(const patch of [{actor:{id:42}},{triggering_actor:{id:42}},{event:'push'},{run_attempt:2},
    {head_branch:'preview'},{path:'other'},{conclusion:'failure'}]){
    assert.equal(routineRun({...base,...patch},'123'),false);
  }
});
