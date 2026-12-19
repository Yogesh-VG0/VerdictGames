import {rollingShell} from '../edge/rolling-shell.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {stageShellRefresh} from './stage-shell-refresh.mjs';
import {createShellRenewal} from './shell-renewal.mjs';
import {shellIdentity} from './renew-query-shell.mjs';
import {partitionQueries,verifyQueryPair} from './partition-queries.mjs';

import {pairedShellRenewal} from './paired-shell-renewal.mjs';

async function setup(t,generation='a') {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let time=1000000,alarm,attempt=0;
  const state={generation:generation.repeat(64),revision:'b'.repeat(64),build:'c'.repeat(64),
    certificateExpires:time+3600000,epoch:4};
  const files=new Map(),objects=new Map(),keys=new Map(),alerts=[];
  const storage={
    sql:{exec(q,...args){const rows=db.prepare(q).all(...args);return {toArray:()=>rows}}},
    transactionSync(fn){
      db.exec('BEGIN');
      try{fn();db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}
    },
    transaction:fn=>fn(storage),get:key=>keys.get(key),put:(key,value)=>keys.set(key,value),
    setAlarm:t=>{alarm=t}
  };
  const response=text=>new Response('<html><meta name="robots" content="noindex, nofollow">'+text+
    '<a href="https://yogeshv.me">Author</a></html>',{headers:{'content-type':'text/html'}});
  const args={storage,clock:()=>time,readVerifiedState:()=>({...state}),verifyActive:()=>true,
    alert:e=>alerts.push(e.reason),fence:()=>true,
    privateStore:{putIfAbsent(k,v){if(!files.has(k))files.set(k,v)},get:k=>files.get(k)},
    renderOffline:path=>({upstreamRequests:0,response:response(path+
      (path==='/settings'?'Please sign in to edit your profile.':'')+
      '<div data-offline-view="'+(path.startsWith('/library/')?'owned':path.startsWith('/search')?'search':'genre')+'"></div>')}),
    renderCatalogue:path=>({complete:true,sourceGeneration:state.generation,validUntil:time+300000,
      response:response(path+'<a href="/game/a"></a>'+Array.from({length:13},(_,i)=>
        'aria-label="Go to slide '+(i+1)+': Fixture"').join(' '))}),
    prepareQueries:({source,issued,expires})=>partitionQueries({compact:true,generation:source.generation,
      issued,expires,items:[],scopes:{},records:[null]}),
    bundles:{
      hasBundle:key=>objects.has(key),
      stageBundleIfAbsent(key,part){
        if(++attempt===2)throw Object.assign(Error('interruption'),{code:'SHELL_STAGE_TEMPORARY'});
        assert.ok(!objects.has(key));
        objects.set(key,part);
      },
      verifyBundle(key){
        const {value,pin}=objects.get(key);
        return {...value,pin,bundleHash:pin,readbackHash:pin,compressedBytes:200};
      }
    }
  };
  const restart=()=>createShellRenewal(args);
  const service=restart();
  const initial={...await stageShellRefresh(args),queries:'9'.repeat(64)};
  db.prepare('INSERT INTO shell_live VALUES(1,?,?)').run(shellIdentity(initial),JSON.stringify(initial));
  await service.arm();
  return {db,files,objects,alerts,args,state,initial,setTime:value=>{time=value},getAlarm:()=>alarm,tick:()=>{time=alarm;return restart().alarm()}};
}

test('same-source private alarm resumes immutable bundle and renews two successive leases',async t=>{
  const c=await setup(t);
  assert.equal((await c.tick()).state,'retrying');
  assert.equal(c.objects.size,1);
  assert.equal((await c.tick()).due,1360000);
  assert.equal((await c.tick()).due,1540000);
  assert.equal(c.objects.size,4);
  assert.equal(c.db.prepare('SELECT count(*) n FROM shell_history').get().n,2);
  assert.deepEqual(c.alerts,[]);
});

test('retention cannot silently reuse a projection after owner policy changes',async t=>{
  const c=await setup(t);
  c.state.ownerCards=true;
  const updated=await stageShellRefresh({...c.args,previous:c.initial});
  assert.equal(updated.source.ownerCards,true);
});

test('restart fails closed on missing staged bytes, policy drift or stale query issue time',async t=>{
  for(const mode of ['lost','policy','lease']){
    const c=await setup(t);
    assert.equal((await c.tick()).state,'retrying');
    if(mode==='lost'){
      const stage=JSON.parse(c.db.prepare('SELECT receipt FROM shell_stage').get().receipt);
      const page=JSON.parse(new TextDecoder().decode(c.files.get(stage.catalogue.pin))).pages[0];
      c.files.delete(page.hash);
    }
    if(mode==='policy')c.state.ownerCards=true;
    if(mode==='lease'){
      const original=c.args.prepareQueries;
      c.args.prepareQueries=args=>original({...args,issued:args.issued+1});
    }
    assert.equal((await c.tick()).state,'blocked');
    assert.equal(c.objects.size,1);
    assert.equal(c.db.prepare('SELECT pin FROM shell_live').get().pin,shellIdentity(c.initial));
    assert.equal(c.alerts.length,1);
  }
});

async function setupPair(t) {
  const successor=await setup(t),recovery=await setup(t,'e');
  const {db}=successor;
  const keys=new Map();
  const storage={...successor.args.storage,get:key=>keys.get(key),put:(key,value)=>keys.set(key,value)};
  storage.transaction=fn=>fn(storage);
  const input={storage,successor:successor.args,recovery:recovery.args,verifyPair:()=>true,
    clock:successor.args.clock,alert:successor.args.alert};
  const restart=()=>pairedShellRenewal(input);
  const service=restart();
  for(const [name,lane] of Object.entries({successor,recovery})) {
    db.prepare('INSERT INTO '+name+'_shell_live VALUES(1,?,?)').run(shellIdentity(lane.initial),JSON.stringify(lane.initial));
  }
  await service.arm();
  const tick=()=>{
    successor.setTime(successor.getAlarm());
    recovery.setTime(successor.getAlarm());
    return restart().alarm();
  };
  const pins=()=>['successor','recovery'].map(name=>db.prepare('SELECT pin FROM '+name+'_shell_live WHERE slot=1').get().pin);
  return {successor,recovery,input,tick,pins,db,restart};
}

test('paired alarm checkpoints each interrupted lane and advances both pointers together',async t=>{
  const c=await setupPair(t),before=c.pins();
  for(let attempt=0;attempt<2;attempt++) {
    assert.equal((await c.tick()).state,'retrying');
    assert.deepEqual(c.pins(),before);
  }
  assert.equal((await c.tick()).state,'armed');
  const after=c.pins();
  assert.ok(after.every((pin,index)=>pin!==before[index]));
  assert.equal((await c.tick()).state,'armed');
  assert.ok(c.pins().every((pin,index)=>pin!==after[index]));
  assert.equal(c.db.prepare('SELECT count(*) n FROM paired_shell_history').get().n,2);
  assert.deepEqual(c.successor.alerts,[]);
});

test('lost recovery fence rolls back the first lane too',async t=>{
  const c=await setupPair(t),before=c.pins();
  await c.tick();
  await c.tick();
  c.input.recovery.fence=()=>false;
  assert.equal((await c.tick()).state,'blocked');
  assert.deepEqual(c.pins(),before);
  for(const prefix of ['paired','successor','recovery'])
    assert.equal(c.db.prepare('SELECT count(*) n FROM '+prefix+'_shell_history').get().n,0);
  assert.deepEqual(c.successor.alerts,['publication-unconfirmed']);
});

test('a failed alarm registration after a paired commit is recovered without replay',async t=>{
  const c=await setupPair(t);
  await c.tick();
  await c.tick();
  const before=c.pins();
  const storage=c.input.storage;
  const transaction=storage.transaction;
  storage.transaction=fn=>{
    if(storage.get('same-source-renewal').state==='confirming')throw Error('alarm persistence unavailable');
    return transaction(fn);
  };
  await assert.rejects(c.tick(),/alarm persistence unavailable/);
  const committed=c.pins();
  assert.ok(committed.every((pin,index)=>pin!==before[index]));
  assert.equal(storage.get('same-source-renewal').state,'confirming');
  assert.deepEqual(c.successor.alerts,[]);
  storage.transaction=transaction;
  assert.equal((await c.tick()).state,'armed');
  assert.deepEqual(c.pins(),committed);
  assert.equal(c.db.prepare('SELECT count(*) n FROM paired_shell_history').get().n,1);
});


test('private manifests serve refreshed pages without changing source or trusting the caller',async t=>{
  const c=await setupPair(t),lease='d'.repeat(64);
  const current=c.restart();
  t.mock.method(Date,'now',c.successor.args.clock);
  const request=new Request('https://www.verdict.games/',{headers:{accept:'text/html'}});
  for(const lane of ['successor','recovery']) {
    const source=c[lane].state;
    const worker=rollingShell({lane,source,lease,authority:'paired'});
    const env={
      RENEWALS:{getByName:name=>name==='paired'?current:null},
      SHELL_GROUP_VISIBILITY:'1',FROZEN_LEASE_PIN:lease,APP_BUILD:source.build,
      PUBLIC_CATALOGUE_GENERATION:source.generation,READ_ADMISSION_GENERATION:source.generation,
      READ_ADMISSION:{getByName:()=>({confirmShell:g=>g===source.generation})}
    };
    const fetch=()=>worker.fetch(request,env);
    assert.equal((await fetch()).status,200);
    if(lane==='successor') {
      await c.tick();
      await c.tick();
      await c.tick();
    }
    assert.equal((await fetch()).status,200);
    const real=env.RENEWALS;
    env.RENEWALS={getByName:()=>({current:async()=>current.current(lane==='successor'?'recovery':'successor')})};
    assert.equal((await fetch()).status,503);
    env.RENEWALS=real;
    env.READ_ADMISSION={getByName:()=>({confirmShell:()=>false})};
    assert.equal((await fetch()).status,503);
  }
});

test('private page RPC rejects unreferenced, corrupt, expired and replaced objects',async t=>{
  const c=await setupPair(t),current=c.restart();
  const {catalogue}=await current.current('successor');
  const pin=catalogue.pages[0].hash;
  const bytes=c.successor.files.get(pin);
  assert.deepEqual(await current.page('successor',pin),bytes);
  await assert.rejects(current.page('successor',c.successor.initial.catalogue.pin),/outside/);
  c.successor.files.set(pin,Buffer.alloc(bytes.length));
  await assert.rejects(current.page('successor',pin),/Invalid stored page/);
  c.successor.files.set(pin,bytes);
  const store=c.successor.args.privateStore;
  const get=store.get;
  store.get=hash=>{
    if(hash===pin)c.successor.setTime(catalogue.expires);
    return get(hash);
  };
  await assert.rejects(current.page('successor',pin),/superseded/);
  await assert.rejects(current.page('successor',pin),/expired/);
});

test('an ambiguous commit acknowledgement is reconciled against both live journal edges',async t=>{
  const c=await setupPair(t);
  await c.tick();
  await c.tick();
  const before=c.pins();
  const commit=c.input.storage.transactionSync;
  let writes=0;
  c.input.storage.transactionSync=fn=>{
    writes++;
    commit(fn);
    throw Error('Interrupted after commit');
  };
  assert.equal((await c.tick()).state,'armed');
  assert.equal(writes,1);
  assert.ok(c.pins().every((pin,i)=>pin!==before[i]));
  assert.equal(c.db.prepare('SELECT count(*) n FROM paired_shell_history').get().n,1);
});

test('only a protected initial pair can seed the journal and partial bootstrap rolls back',async t=>{
  const successor=await setup(t),recovery=await setup(t,'e');
  const {db}=successor;
  const keys=new Map();
  const storage={...successor.args.storage,get:k=>keys.get(k),put:(k,v)=>keys.set(k,v)};
  storage.transaction=fn=>fn(storage);
  let permitted=false;
  for(const [name,lane] of Object.entries({successor,recovery})){
    const r=lane.initial;
    const parts=lane.args.prepareQueries({source:r.source,issued:lane.args.clock(),expires:r.catalogue.expires});
    const receipts={};
    for(const [role,part] of Object.entries(parts)){
      const key='initial/'+name+'/'+role+'/'+part.pin;
      lane.objects.set(key,part);
      receipts[role]=lane.args.bundles.verifyBundle(key);
    }
    r.queries=verifyQueryPair(parts,receipts,r.source);
    lane.args.initialFence=(_pair,pin)=>pin===shellIdentity(r)&&(name==='successor'||permitted);
  }
  const input={storage,successor:successor.args,recovery:recovery.args,verifyPair:()=>true,
    initialPair:()=>({successor:successor.initial,recovery:recovery.initial}),
    clock:successor.args.clock,alert:successor.args.alert};
  const start=()=>pairedShellRenewal(input).arm();
  await assert.rejects(start,/Initial pair drift/);
  assert.equal(db.prepare('SELECT count(*) n FROM successor_shell_live').get().n,0);
  permitted=true;
  assert.equal((await start()).state,'armed');
  await assert.rejects(start,/already registered/);
});
