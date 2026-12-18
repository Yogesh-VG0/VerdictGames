import {renewalClock} from './renewal-clock.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {partitionQueries} from './partition-queries.mjs';
import {DatabaseSync} from 'node:sqlite';
import {shellJournal} from './shell-journal.mjs';
import {renewQueryShell,shellIdentity} from './renew-query-shell.mjs';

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

test('durable journal survives restart, rejects revoked authority and rolls back a torn switch',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let interrupted=true,allowed=false;
  const storage={
    transactionSync(fn){
      db.exec('BEGIN');
      try{fn();db.exec('COMMIT')}catch(error){db.exec('ROLLBACK');throw error}
    },
    sql:{exec(query,...args){
      const rows=db.prepare(query).all(...args);
      if(interrupted&&query.startsWith('UPDATE shell_live'))throw Error('interrupt');
      return {toArray:()=>rows};
    }}
  };
  const {publisher,run,stats}=fixture();
  const initial=publisher.readVerifiedActive();
  const pin=shellIdentity(initial);
  const restart=()=>Object.assign(publisher,shellJournal(storage,async()=>true,()=>allowed,()=>180000));
  restart();
  await assert.rejects(run(),/No verified/);
  db.prepare('INSERT INTO shell_live VALUES(1,?,?)').run(pin,JSON.stringify(initial));
  await assert.rejects(run(),/Unconfirmed/);
  allowed=true;
  restart();
  await assert.rejects(run(),/Unconfirmed/);
  assert.equal(db.prepare('SELECT count(*) n FROM shell_history').get().n,0);
  assert.equal(db.prepare('SELECT pin FROM shell_live').get().pin,pin);
  interrupted=false;
  restart();
  assert.equal((await run()).state,'renewed');
  assert.equal(db.prepare('SELECT count(*) n FROM shell_stage').get().n,0);
  assert.equal(db.prepare('SELECT parent FROM shell_history').get().parent,pin);
  assert.throws(()=>publisher.readCheckpoint('renew/'+pin),/Superseded/);
  assert.equal(stats()[0],1);
  restart();
  assert.equal((await run()).state,'current');
});

function controlledClock(){
  const {publisher,set,stats}=fixture();
  let time=100000,record,alarm,edge;
  const alerts=[];
  const storage={
    get:()=>record,
    put:(_key,v)=>{record=v},
    setAlarm:t=>{alarm=t},
    transaction:fn=>fn(storage)
  };
  const commit=publisher.compareAndPublish;
  publisher.compareAndPublish=request=>{
    commit(request);
    edge=[request.previous,request.target];
  };
  publisher.committed=(from,to)=>edge?.[0]===from&&edge[1]===to;
  const create=()=>renewalClock({storage,publisher,clock:()=>time,alert:e=>alerts.push(e.reason)});
  return {publisher,storage,create,move:t=>{time=t;set(t)},stats,alerts,scheduled:()=>alarm};
}

test('durable alarm survives restart, deduplicates delivery and advances after verified publication',async()=>{
  const c=controlledClock();
  const first=await c.create().arm();
  assert.equal(c.scheduled(),180000);
  await assert.rejects(c.create().arm(),/already registered/);
  c.move(180000);
  const runner=c.create();
  const [a,b]=await Promise.all([runner.alarm(),runner.alarm()]);
  assert.deepEqual(a,b);
  assert.deepEqual(c.stats(),[1,2,1]);
  assert.equal(c.scheduled(),360000);
  c.storage.put('',first);
  assert.equal((await c.create().alarm()).due,360000);
  assert.deepEqual(c.stats(),[1,2,1]);
});

test('missed deadline and authority failure never replay a switch',async()=>{
  for(const missed of [true,false]){
    const c=controlledClock();
    await c.create().arm();
    c.move(missed?240000:180000);
    if(!missed)c.publisher.readVerifiedActive=()=>{throw Error('fence')};
    assert.equal((await c.create().alarm()).state,'blocked');
    assert.deepEqual(c.stats(),[0,0,0]);
    assert.deepEqual(c.alerts,[missed?'overlap-exhausted':'authority-unavailable']);
  }
});

test('only retry known temporary staging interruptions and persist the retry budget',async()=>{
  const c=controlledClock();
  await c.create().arm();
  c.publisher.stageShell=()=>{throw Object.assign(Error('offline'),{code:'SHELL_STAGE_TEMPORARY'})};
  c.move(180000);
  assert.equal((await c.create().alarm()).state,'retrying');
  assert.equal(c.scheduled(),185000);
  assert.equal((await c.create().alarm()).attempts,1);
  c.move(185000);
  assert.equal((await c.create().alarm()).state,'retrying');
  c.move(195000);
  assert.equal((await c.create().alarm()).state,'blocked');
  assert.deepEqual(c.alerts,['retry-window-exhausted']);
  assert.equal(c.stats()[2],0);
});

test('a temporary initial read recovers across restart without staging before verification',async()=>{
  const c=controlledClock();
  await c.create().arm();
  const read=c.publisher.readVerifiedActive;
  let reads=0;
  c.publisher.readVerifiedActive=()=>{
    reads++;
    throw Object.assign(Error('busy'),{code:'SHELL_READ_TEMPORARY'});
  };
  c.move(180000);
  assert.equal((await c.create().alarm()).retryAt,185000);
  await c.create().alarm();
  assert.equal(reads,1);
  assert.deepEqual(c.stats(),[0,0,0]);
  c.publisher.readVerifiedActive=read;
  c.move(185000);
  assert.equal((await c.create().alarm()).due,360000);
  assert.deepEqual(c.stats(),[1,2,1]);
});

test('transient reads cannot extend overlap or resubmit an uncertain switch',async()=>{
  for(const afterCommit of [false,true]){
    const c=controlledClock();
    await c.create().arm();
    const read=c.publisher.readVerifiedActive;
    c.publisher.readVerifiedActive=()=>{
      if(afterCommit && !c.stats()[2])return read();
      throw Object.assign(Error('busy'),{code:'SHELL_READ_TEMPORARY'});
    };
    c.move(afterCommit?180000:239999);
    assert.equal((await c.create().alarm()).state,'blocked');
    assert.equal((await c.create().alarm()).state,'blocked');
    assert.equal(c.stats()[2],afterCommit?1:0);
  }
});

test('owner-enabled releases cannot renew with a missing, stale or unverified owner projection',async()=>{
  const {createHash}=await import('node:crypto');
  for(const mode of ['missing','expired','readback','valid']){
    const {publisher:p,run,stats}=fixture();
    p.readVerifiedActive().source.ownerCards=true;
    const parts=p.readVerifiedQueries();
    if(mode!=='missing'){
      const value={generation:parts.search.value.generation,issued:180000,expires:mode==='expired'?479999:480000,cards:{},shapes:[]};
      const pin=createHash('sha256').update(JSON.stringify(value)).digest('hex');
      parts.owner={value,pin};
      const verify=p.verifyBundle;
      p.verifyBundle=key=>key.includes('/owner/')&&mode==='readback'?{...verify(key),readbackHash:'wrong'}:verify(key);
    }
    if(mode==='valid'){
      assert.equal((await run()).state,'renewed');
      assert.deepEqual(stats(),[1,3,1]);
    }else{
      await assert.rejects(run());
      assert.equal(stats()[2],0);
    }
  }
});
