import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {stageShellRefresh} from './stage-shell-refresh.mjs';
import {createShellRenewal} from './shell-renewal.mjs';
import {shellIdentity} from './renew-query-shell.mjs';
import {partitionQueries} from './partition-queries.mjs';

async function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let time=1000000,alarm,attempt=0;
  const state={generation:'a'.repeat(64),revision:'b'.repeat(64),build:'c'.repeat(64),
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
  return {db,files,objects,alerts,args,state,initial,tick:()=>{time=alarm;return restart().alarm()}};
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
