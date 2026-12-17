import test from 'node:test';
import assert from 'node:assert/strict';
import {stageShellRefresh,shellRefreshDue,requireShellOverlap} from './stage-shell-refresh.mjs';

test('stage only complete verified bytes, retain previous pins on drift and resume interrupted writes',async()=>{
  let time=1000000,renders=0;
  const state={generation:'a'.repeat(64),build:'b'.repeat(64),epoch:42,revision:'c'.repeat(64),certificateExpires:time+3600000};
  const stored=new Map();
  const response=text=>new Response('<html><meta name="robots" content="noindex, nofollow">'+text+
    '<a href="https://yogeshv.me">Creator</a></html>',{headers:{'content-type':'text/html'}});
  const store={putIfAbsent(key,value){if(!stored.has(key))stored.set(key,value)},get:key=>stored.get(key)};
  const renderOffline=path=>{
    renders++;
    const view=path.startsWith('/library/')?'owned':path.startsWith('/search')?'search':'genre';
    return {response:response(path+(path==='/settings'?'Please sign in to edit your profile.':'')+
      '<div data-offline-view="'+view+'"></div>'),upstreamRequests:0};
  };
  const renderCatalogue=path=>({response:response(path+'<a href="/game/fixture"></a>'+
    Array.from({length:13},(_,i)=>'aria-label="Go to slide '+(i+1)+': Fixture"').join(' ')),
    complete:true,sourceGeneration:state.generation,validUntil:time+300000});
  const run=(extra={})=>stageShellRefresh({clock:()=>time,readVerifiedState:()=>({...state}),
    privateStore:store,renderOffline,renderCatalogue,...extra});
  await assert.rejects(run({privateStore:{...store,get:()=>new Uint8Array(1)}}),/readback/);
  assert.equal(stored.size,1);
  const previous=await run();
  assert.equal(stored.size,21);
  const baseline=renders;
  assert.deepEqual(await run({previous}),{changed:false});
  const firstPage=JSON.parse(stored.get(previous.catalogue.pin)).pages[0].hash;
  const original=stored.get(firstPage);
  stored.delete(firstPage);
  assert.equal((await run({previous})).changed,true);
  assert.deepEqual(stored.get(firstPage),original);
  stored.set(firstPage,new Uint8Array(original.length));
  await assert.rejects(run({previous}),/readback/);
  stored.set(firstPage,original);
  let checks=0;
  await assert.rejects(run({previous,readVerifiedState:()=>({...state,epoch:state.epoch+checks++})}),/Source changed/);
  const path='/api/search?q=example';
  const discovery=data=>({previous,discoveryPaths:[path],renderCatalogue:key=>key!==path?renderCatalogue(key):{
    ...renderCatalogue(key),publicRequest:key,response:Response.json({success:true,data},{headers:{'cache-control':'s-maxage=300'}})}});
  const page={total:1,page:1,pageSize:25,hasMore:false,items:[{slug:'fixture',id:'1'}]};
  const prepared=await run(discovery(page));
  assert.notEqual(prepared.catalogue.pin,previous.catalogue.pin);
  assert.deepEqual(await run({...discovery(page),previous:prepared}),{changed:false});
  await assert.rejects(run(discovery({...page,degraded:true})),/Incomplete/);
  await assert.rejects(run(discovery({...page,items:[]})),/Incomplete/);
  const altered={...previous,catalogue:{...previous.catalogue,expires:time+86400000}};
  assert.equal((await run({previous:altered})).catalogue.expires,previous.catalogue.expires);
  time=shellRefreshDue(previous);
  const renewal=await run({previous});
  assert.equal(renewal.changed,true);
  const cutoff=requireShellOverlap(previous,renewal,time);
  assert.equal(cutoff,previous.catalogue.expires-60000);
  assert.throws(()=>requireShellOverlap(previous,renewal,cutoff),/overlap/);
  assert.throws(()=>requireShellOverlap(previous,{...renewal,source:{...state,epoch:43}},time),/overlap/);
  time+=70000;
  const refreshed=await run({previous});
  assert.equal(refreshed.application.pin,previous.application.pin);
  assert.notEqual(refreshed.catalogue.pin,previous.catalogue.pin);
  assert.equal(renders,baseline);
  let reads=0;
  await assert.rejects(run({previous,readVerifiedState:()=>({...state,epoch:state.epoch+reads++})}),/Source changed/);
  await assert.rejects(run({previous,renderCatalogue:path=>({...renderCatalogue(path),complete:false})}),/Unqualified/);
  await assert.rejects(run({previous,readVerifiedState:()=>({...state,certificateExpires:time+10})}),/expiring/);
});
