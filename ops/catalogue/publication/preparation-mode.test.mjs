import test from 'node:test';
import assert from 'node:assert/strict';
import {preparationMode,verifyFallbackFeed} from './preparation-mode.mjs';
const slot='2026-12-20T14:53:00.000Z',now=Date.parse(slot)+120000;
const env={GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_REF:'refs/heads/main',GITHUB_RUN_ATTEMPT:'1',
  GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR_ID:'363931734',CATALOGUE_EXTERNAL_CRON_ACTOR_ID:'363931734',
  GITHUB_TRIGGERING_ACTOR:'cron',GITHUB_ACTOR:'cron',PAIR_FEED_SLOT:slot};
const event={inputs:{mode:'external_cron',scheduled_slot_utc:slot}};
test('only a fresh scheduled feed slot can start automatic paired preparation',()=>{
  assert.deepEqual(preparationMode(env,event,now),{full:true,leadHours:8,slot:Date.parse(slot)});
  for(const patch of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_REF:'refs/heads/dev'},{GITHUB_ACTOR_ID:'1'},
    {GITHUB_TRIGGERING_ACTOR:'user'},{PAIR_FEED_SLOT:''},{CATALOGUE_EXTERNAL_CRON_ACTOR_ID:'1'}]){
    assert.throws(()=>preparationMode({...env,...patch},event,now));
  }
  for(const t of [now-121000,now+1800000])assert.throws(()=>preparationMode(env,event,t));
  const other='2026-12-20T14:52:00.000Z';
  assert.throws(()=>preparationMode({...env,PAIR_FEED_SLOT:other},
    {inputs:{...event.inputs,scheduled_slot_utc:other}},now));
});
test('manual preparation defaults to sampling and schedule uses full mode',()=>{
  const manual={...env,GITHUB_ACTOR_ID:'175027490',PAIR_FEED_SLOT:''};
  assert.deepEqual(preparationMode(manual,{}),{full:false});
  assert.deepEqual(preparationMode({...manual,PREPARE_COMPLETE:'true'},{}),{full:true});
  assert.deepEqual(preparationMode({...manual,GITHUB_EVENT_NAME:'schedule'},{}),{full:true,leadHours:6});
});
test('the single inactive-upload callback preserves its actual player slot and actor',()=>{
  const slot='2026-12-21T10:13:00.000Z',at=Date.parse(slot);
  const invoke=(s,t,patch={})=>preparationMode({...env,PAIR_FEED_SLOT:s,...patch},
    {inputs:{mode:'external_cron',scheduled_slot_utc:s}},t);
  assert.deepEqual(invoke(slot,at),{full:true,leadHours:8,slot:at,continuation:true});
  assert.throws(()=>invoke(slot,at,{GITHUB_RUN_ATTEMPT:'2'}));
  assert.throws(()=>invoke(slot,at,{GITHUB_ACTOR_ID:'175027490'}));
  assert.throws(()=>invoke(slot,at+1800001));
  const nextDay=at+86400000;
  assert.equal(invoke(new Date(nextDay).toISOString(),nextDay).continuation,undefined);
  for(const t of [at-3600000,at+3600000])assert.throws(()=>invoke(new Date(t).toISOString(),t));
});

test('expiry fallback binds the actual claimed slot and that interval’s complete provider feed',()=>{
  for(const hour of ['04','10','16','22']){
    const slot='2026-12-22T'+hour+':13:00.000Z',at=Date.parse(slot);
    const invoke=(patch={})=>preparationMode({...env,PAIR_FEED_SLOT:slot,...patch},
      {inputs:{mode:'external_cron',scheduled_slot_utc:slot}},at+60000);
    const mode=invoke();
    assert.deepEqual(mode,{full:true,leadHours:6,slot:at,feedSlot:at-80*60000});
    const saved={fetched_at:new Date(mode.feedSlot+90000).toISOString(),payload:{complete:true,results:[{}]}};
    verifyFallbackFeed(mode,saved);
    for(const t of [mode.feedSlot-1,mode.feedSlot+1800000,mode.slot])
      assert.throws(()=>verifyFallbackFeed(mode,{...saved,fetched_at:new Date(t).toISOString()}));
    for(const payload of [{complete:true,results:[]},{complete:false,results:[{}]}])
      assert.throws(()=>verifyFallbackFeed(mode,{...saved,payload}));
    for(const patch of [{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_ACTOR_ID:'175027490'},{GITHUB_TRIGGERING_ACTOR:'user'}])
      assert.throws(()=>invoke(patch));
  }
});
