import {test} from 'node:test';
import assert from 'node:assert/strict';
import {partitionQueries} from './partition-queries.mjs';
import {renewQueryShell} from './renew-query-shell.mjs';

function fixture(){
  let now=180000;
  const generation='a'.repeat(64);
  let live={queries:'e'.repeat(64),source:{generation,revision:'b'.repeat(64),epoch:1,build:'c'.repeat(64),certificateExpires:990000},
    catalogue:{pin:'1'.repeat(64),expires:300000},application:{pin:'2'.repeat(64),expires:800000}};
  const parts=partitionQueries({compact:true,generation,issued:now,expires:480000,items:[],scopes:{},records:[null]});
  const checkpoints=new Map(),bundles=new Map();
  let switches=0,stages=0;
  const publisher={
    readVerifiedActive:()=>live,
    readCheckpoint:key=>checkpoints.get(key),
    putCheckpointIfAbsent(key,value){if(!checkpoints.has(key))checkpoints.set(key,value)},
    stageShell(){stages++;return {...live,changed:true,catalogue:{pin:'3'.repeat(64),expires:480000}}},
    readVerifiedQueries:()=>parts,
    hasBundle:key=>bundles.has(key),
    stageBundleIfAbsent(key,part){assert.ok(!bundles.has(key));bundles.set(key,part)},
    verifyBundle(key){
      const {value,pin}=bundles.get(key);
      return {...value,pin,bundleHash:pin,readbackHash:pin,compressedBytes:200};
    },
    compareAndPublish({next,deadline}){
      assert.ok(now<deadline);switches++;live=next;
    }
  };
  return {publisher,run:()=>renewQueryShell({clock:()=>now,publisher}),set:t=>{now=t},
    stats:()=>[stages,bundles.size,switches]};
}

test('interrupted pair resumes from exact first bundle and reconciles a lost commit reply',async()=>{
  const {publisher:p,run,stats}=fixture();
  const put=p.stageBundleIfAbsent;
  p.stageBundleIfAbsent=(key,part)=>{
    if(part.value.partition==='genre')throw Error('interruption');
    put(key,part);
  };
  await assert.rejects(run(),/interruption/);
  assert.deepEqual(stats(),[1,1,0]);
  p.stageBundleIfAbsent=put;
  const commit=p.compareAndPublish;
  p.compareAndPublish=x=>{commit(x);throw Error('lost reply')};
  assert.equal((await run()).state,'renewed');
  assert.equal((await run()).state,'current');
  assert.deepEqual(stats(),[1,2,1]);
});

test('failed readback, oversized bundle, lease drift or late traffic cannot publish',async()=>{
  for(const scenario of ['bad','big','drift','late','lease','missed']){
    const {publisher:p,set,run,stats}=fixture();
    const read=p.verifyBundle;
    p.verifyBundle=key=>{
      const r=read(key);
      if(scenario==='bad')r.readbackHash='0'.repeat(64);
      if(scenario==='big')r.compressedBytes=3145729;
      if(scenario==='drift')p.readVerifiedActive=()=>({...fixture().publisher.readVerifiedActive(),queries:'d'.repeat(64)});
      if(scenario==='late')set(240000);
      if(scenario==='lease')r.expires++;
      return r;
    };
    if(scenario==='missed')set(240000);
    await assert.rejects(run());
    assert.equal(stats()[2],0);
  }
});
