import {isFreshSlot,matchesSlot,parseUtcMinute} from '../../maintenance-cron/slots.mjs';
import assert from 'node:assert/strict';

export function preparationMode(env,event,now=Date.now()){
  assert.ok(env.GITHUB_REPOSITORY==='Yogesh-VG0/VerdictGames'&&env.GITHUB_REF==='refs/heads/main'&&
    env.GITHUB_RUN_ATTEMPT==='1');
  if(env.GITHUB_EVENT_NAME==='schedule'){
    assert.ok(!env.PAIR_FEED_SLOT);
    return {full:true,leadHours:6};
  }
  assert.equal(env.GITHUB_EVENT_NAME,'workflow_dispatch');
  if(!env.PAIR_FEED_SLOT){
    assert.equal(env.GITHUB_ACTOR_ID,'175027490');
    return {full:env.PREPARE_COMPLETE==='true'};
  }
  const slot=env.PAIR_FEED_SLOT;
  assert.ok(env.GITHUB_ACTOR_ID==='363931734'&&env.GITHUB_ACTOR_ID===env.CATALOGUE_EXTERNAL_CRON_ACTOR_ID&&
    env.GITHUB_TRIGGERING_ACTOR===env.GITHUB_ACTOR&&env.GITHUB_ACTOR&&
    event.inputs?.mode==='external_cron'&&event.inputs.scheduled_slot_utc===slot&&
    isFreshSlot(slot,now));
  if(slot==='2026-12-21T10:13:00.000Z')return {full:true,leadHours:8,slot:parseUtcMinute(slot),continuation:true};
  // Only the first designated fallback after each provider slot. Keep the
  // actual event slot distinct from the provider timestamp being validated.
  const at=parseUtcMinute(slot);
  if(matchesSlot('13 4,10,16,22 * * *',at))
    return {full:true,leadHours:6,slot:at,feedSlot:at-80*60000};
  assert.ok(matchesSlot('53 2,8,14,20 * * *',parseUtcMinute(slot)));
  return {full:true,leadHours:8,slot:parseUtcMinute(slot)};
}

export function verifyFallbackFeed(mode,saved) {
  const start=mode.slot-80*60000;
  const fetched=Date.parse(saved.fetched_at);
  assert.ok(mode.feedSlot===start && matchesSlot('53 2,8,14,20 * * *',start) &&
    fetched>=start && fetched<start+30*60000 && saved.payload?.complete===true &&
    Array.isArray(saved.payload.results) && saved.payload.results.length>0);
}
