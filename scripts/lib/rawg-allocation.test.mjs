import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {rawgAllocation,rawgSlotLimit} from './rawg-allocation.mjs';
import {collectRawgPages} from '../../src/lib/external/rawg-discovery.mjs';
import {slots,workflowCron} from '../../ops/maintenance-cron/slots.mjs';
import {dispatchScheduled} from '../../ops/maintenance-cron/worker.mjs';
import {providerBudgets} from './maintenance-provider-budget.mjs';

const {schedules}=rawgAllocation();
const plan={from:'2026-12-01T00:00:00.000Z',schedules};
const env={CATALOGUE_ROTATION_CAPACITY:'full-v2',CATALOGUE_ROTATION_CLAIMED:'true',
  CATALOGUE_ROTATION_RAWG_RESERVED:'15500',CATALOGUE_RAWG_SHARED_ALLOCATION:'19656',
  CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify(plan),CATALOGUE_SOURCE_MUTATION_GUARD:'1',
  CATALOGUE_UPCOMING_CRON_ENABLED:'true',CATALOGUE_FOLLOWUP_CRON_ENABLED:'true',
  CATALOGUE_HOSTED_COMMUNITY_RANKINGS:'true',CATALOGUE_SCOPED_PUBLICATION_HOLD:'false',
  CATALOGUE_PUBLISHER_ENABLED:'true',AUTOMATIC_SLOT:'2026-12-22T02:53:00.000Z'};
const now=Date.parse(env.AUTOMATIC_SLOT);
const job='refresh-upcoming-snapshot';

test('only explicit, fully allocated, claimed slots use the combined plan',()=>{
  assert.equal(rawgSlotLimit({},job,now),null);
  assert.equal(rawgSlotLimit(env,'refresh-player-counts',now),null);
  assert.throws(()=>rawgSlotLimit(env,'re-enrich',now));
  assert.throws(()=>rawgSlotLimit(env,job,now+1800001));
  for(const key of Object.keys(env).filter(k=>k!=='CATALOGUE_ROTATION_CAPACITY'))
    assert.throws(()=>rawgSlotLimit({...env,[key]:''},job,now),key);
  for(const change of [{schedules:schedules.slice(1)},{until:'2026-12-23T00:00:00.000Z'},
    {from:'2026-12-23T00:00:00.000Z'}])
    assert.throws(()=>rawgSlotLimit({...env,CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify({...plan,...change})},job,now));
});

test('31-day caps include separate health probes and cover every declared RAWG job',()=>{
  assert.deepEqual(new Set(schedules.map(s=>slots[s][0])),
    new Set(Object.keys(providerBudgets).filter(k=>providerBudgets[k].rawg>0)));
  assert.deepEqual(rawgAllocation(),{worker:19140,probes:516,total:19656,schedules});
  const health=readFileSync(new URL('../check-rawg-availability.mjs',import.meta.url),'utf8');
  assert.match(health,/attempts: 2,/);
  for(const [job,hour,day,limit] of [['discover-standard','03:37',22,18],['discover-deep','04:53',23,22],
    ['discover-steam-popular','09:57',22,12],['backfill-games','04:51',27,24],['re-enrich','06:47',22,250],
    ['re-enrich','13:47',22,250]]){
    const slot='2026-12-'+day+'T'+hour+':00.000Z';
    assert.equal(rawgSlotLimit({...env,AUTOMATIC_SLOT:slot},job,Date.parse(slot)),limit);
  }
});

test('245 rows require 7 feed pages, with room for all page retries, supplemental lookup and two exact identities',async()=>{
  let pages=0;
  const feed=await collectRawgPages(async page=>{
    pages++;
    return {count:245,results:Array.from({length:page===7?5:40},(_,i)=>{
      const id=40*(page-1)+i+1;
      return {name:String(id),slug:String(id),id};
    })};
  },1000);
  assert.equal(feed.results.length,245);
  assert.ok(feed.complete);
  assert.equal(pages,7);
  assert.ok(pages*2+1+2*2<=rawgSlotLimit(env,job,now));
});

test('actual scheduled fetch wrapper enforces the lower limit even on failed calls',()=>{
  const script=`
    import assert from 'node:assert/strict';
    Date.now=()=>Date.parse(process.env.AUTOMATIC_SLOT);
    let sent=0;
    globalThis.fetch=async (_,options)=>{assert.equal(options.redirect,'error');sent++;throw Error('offline')};
    const {readMaintenanceBudget}=await import('./scripts/lib/maintenance-provider-budget.mjs');
    for(let i=0;i<20;i++)await assert.rejects(fetch('https://api.rawg.io'),/offline/);
    await assert.rejects(fetch('https://api.rawg.io'),/budget reached/);
    assert.equal(sent,20);
    assert.equal(readMaintenanceBudget().provider_attempts.rawg,20);
  `;
  const r=spawnSync(process.execPath,['--input-type=module','-e',script],{
    encoding:'utf8',env:{...env,CATALOGUE_BUDGET_JOB:job}});
  assert.equal(r.status,1,r.stderr);
  assert.match(r.stdout,/"budgetExhausted":\["rawg"\]/);
  assert.equal(r.stderr,'');
});
import { rotationBudget } from './rotation-budget.mjs';
import { runCatalogueWrite } from './guarded-catalogue-write.mjs';
import { checkRotationSource } from './vercel-rotation-source.mjs';
import { resolveMaintenance } from '../../ops/maintenance-cron/resolve.mjs';

const sha='1'.repeat(40);
const chunk='0123456789.js';
const owners=['13 1-11,13-23 * * *','17 0,12 * * *','53 2,8,14,20 * * *'];
const external=[...owners,'47 6 * * *','47 13 * * *'];
const live={...env,GITHUB_SHA:sha,GITHUB_REF:'refs/heads/main',GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',
  GITHUB_EVENT_NAME:'workflow_dispatch',CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify({...plan,schedules:external}),
  CATALOGUE_BUDGET_JOB:'re-enrich',AUTOMATIC_SLOT:'2026-12-22T06:47:00.000Z',CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',
  VERDICT_VERCEL_HOME_CHUNK:chunk,CATALOGUE_VERCEL_ROTATION:sha+':'+chunk,CATALOGUE_PUBLISHER_ENABLED:'false'};
test('Vercel rotation requires the new origin binding, source guard, retained hold and no concurrent publisher',()=>{
  const at=Date.parse(live.AUTOMATIC_SLOT);
  assert.equal(rotationBudget(live,at).games,124);
  for(const changes of [{GITHUB_SHA:'2'.repeat(40)}, {CATALOGUE_PAIR_POLICY_ENABLED:'on'},
    {CATALOGUE_SOURCE_MUTATION_GUARD:''},{CATALOGUE_SCOPED_PUBLICATION_HOLD:'false'},{CATALOGUE_SCOPED_PUBLICATION_HOLD:''},
    {CATALOGUE_PUBLISHER_ENABLED:'true'},{VERDICT_VERCEL_HOME_CHUNK:''},
    {CATALOGUE_ROTATION_CLAIMED:''},{CATALOGUE_VERCEL_ROTATION:''}])
    assert.equal(rotationBudget({...live,...changes},at),null);
});
test('a Vercel rotation binds external ownership and never authorizes unrelated writers',async()=>{
  const e={...live,GITHUB_ACTOR_ID:'9',CATALOGUE_EXTERNAL_CRON_ACTOR_ID:'9',GITHUB_RUN_ATTEMPT:'1',
    CATALOGUE_CRON_ENABLED:'true',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'scheduler',GITHUB_TRIGGERING_ACTOR:'scheduler'};
  const run=(slot,changes={})=>resolveMaintenance({...e,...changes},{inputs:{mode:'external_cron',scheduled_slot_utc:slot}},Date.parse(slot));
  assert.deepEqual(await run(live.AUTOMATIC_SLOT),{job:'re-enrich',slot:live.AUTOMATIC_SLOT});
  assert.ok((await run('2026-12-22T03:37:00.000Z')).reason);
  assert.ok((await run(live.AUTOMATIC_SLOT,{CATALOGUE_SCOPED_PUBLICATION_HOLD:'false'})).reason);
  assert.ok((await run(live.AUTOMATIC_SLOT,{CATALOGUE_VERCEL_ROTATION:''})).reason);
});
test('handoff keeps feed and players, transfers both slots together and never opens extra follow-up writers',async()=>{
  const e={...live,GITHUB_ACTOR_ID:'9',CATALOGUE_EXTERNAL_CRON_ACTOR_ID:'9',GITHUB_RUN_ATTEMPT:'1',
    CATALOGUE_CRON_ENABLED:'true',GITHUB_ACTOR:'scheduler',GITHUB_TRIGGERING_ACTOR:'scheduler'};
  const native={...e,GITHUB_EVENT_NAME:'schedule'};
  const old=JSON.stringify({...plan,schedules:owners});
  assert.equal(rawgSlotLimit({...e,AUTOMATIC_SLOT:env.AUTOMATIC_SLOT},job,now),20);
  assert.equal(rawgSlotLimit({...e,GITHUB_SHA:'2'.repeat(40),AUTOMATIC_SLOT:env.AUTOMATIC_SLOT},job,now),20);
  assert.ok((await resolveMaintenance(native,{schedule:'23 6,18 * * *'},now)).reason);
  for(const hour of [6,13]) {
    const at=Date.UTC(2026,11,23,hour,47);
    const slot=new Date(at).toISOString();
    let event;
    await dispatchScheduled({cron:workflowCron,scheduledTime:at,noRetry(){}},
      {...e,ENABLE_EXTERNAL_CRON:'true',GITHUB_ACTIONS_DISPATCH_TOKEN:'test'},
      {now:()=>at,send:async (_,options)=>{event=JSON.parse(options.body);return new Response(null,{status:204});}});
    assert.deepEqual(await resolveMaintenance(e,event,at),{job:'re-enrich',slot});
    assert.equal(rotationBudget({...e,AUTOMATIC_SLOT:slot},at).games,124);
    assert.ok((await resolveMaintenance(native,{schedule:'47 '+hour+' * * *'},at,async()=>at)).reason);
    assert.throws(()=>rotationBudget({...native,AUTOMATIC_SLOT:slot},at));
    for(const value of [old,JSON.stringify(plan),JSON.stringify({...plan,schedules:[...owners,'47 '+hour+' * * *']}),
      JSON.stringify({...plan,schedules:[...external,'37 3 * * *']})]) {
      const wrong={...e,CATALOGUE_EXTERNAL_CRON_PLAN:value,AUTOMATIC_SLOT:slot};
      assert.ok((await resolveMaintenance(wrong,event,at)).reason);
      assert.throws(()=>rotationBudget(wrong,at));
    }
  }
});
test('head drift closes the writer but leaves already owned player and bounded feed slots intact',async()=>{
  const schedules=['13 1-11,13-23 * * *','17 0,12 * * *','53 2,8,14,20 * * *'];
  const e={...live,GITHUB_SHA:'2'.repeat(40),GITHUB_ACTOR_ID:'9',CATALOGUE_EXTERNAL_CRON_ACTOR_ID:'9',
    GITHUB_RUN_ATTEMPT:'1',CATALOGUE_CRON_ENABLED:'true',CATALOGUE_PLAYER_CRON_ENABLED:'true',
    GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'scheduler',GITHUB_TRIGGERING_ACTOR:'scheduler',
    CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify({...plan,schedules})};
  for(const [slot,expected] of [[env.AUTOMATIC_SLOT,job],['2026-12-22T02:13:00.000Z','refresh-player-counts']]){
    const at=Date.parse(slot);
    const result=await resolveMaintenance(e,{inputs:{mode:'external_cron',scheduled_slot_utc:slot}},at);
    assert.deepEqual(result,{job:expected,slot});
    assert.equal(rawgSlotLimit({...e,AUTOMATIC_SLOT:slot},expected,at),expected===job?20:null);
  }
  const snapshot={...e,AUTOMATIC_SLOT:env.AUTOMATIC_SLOT};
  for(const change of [{CATALOGUE_ROTATION_CLAIMED:''},{CATALOGUE_RAWG_SHARED_ALLOCATION:''},
    {CATALOGUE_PAIR_POLICY_ENABLED:'on'},{CATALOGUE_SCOPED_PUBLICATION_HOLD:'false'}])
    assert.throws(()=>rawgSlotLimit({...snapshot,...change},job,now));
  const at=Date.parse(e.AUTOMATIC_SLOT);
  assert.equal(rotationBudget({...e,GITHUB_EVENT_NAME:'schedule'},at),null);
  assert.throws(()=>rawgSlotLimit({...e,GITHUB_EVENT_NAME:'schedule'},'re-enrich',at));
});
test('refuses a missing exclusion binding and propagates guarded rollback without requesting a bridge',async()=>{
  await assert.rejects(checkRotationSource(null,{fullOnly:true},live),/admission failed/);
  const previous=process.env;
  try {
    process.env={...previous,...live};
    const error=Object.assign(Error('guard'),{code:'VG001'});
    await assert.rejects(runCatalogueWrite({begin:callback=>callback({})},'provider-ingest',async(_,register)=>{
      register(['11111111-1111-1111-1111-111111111111'],['proof']);
      throw error;
    }),e=>e===error);
  } finally {process.env=previous;}
});

test('Vercel production plan derives native enrichment slots and refuses late or ambiguous ownership',async()=>{
  const schedules=['13 1-11,13-23 * * *','17 0,12 * * *','53 2,8,14,20 * * *'];
  const e={...live,GITHUB_EVENT_NAME:'schedule',GITHUB_RUN_ATTEMPT:'1',CATALOGUE_CRON_ENABLED:'true',
    CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify({...plan,schedules})};
  for(const hour of [6,13]){
    const slot=new Date(Date.UTC(2026,11,23,hour,47)).toISOString();
    const at=Date.parse(slot);
    const event={schedule:'47 '+hour+' * * *'};
    const run=(changes={},delay=60000)=>resolveMaintenance({...e,...changes},event,at+delay,async()=>at);
    assert.deepEqual(await run(),{job:'re-enrich',slot});
    assert.ok((await run({},31*60000)).reason);
    assert.ok((await run({CATALOGUE_EXTERNAL_CRON_PLAN:JSON.stringify({...plan,schedules:schedules.slice(1)})})).reason);
    assert.equal(rotationBudget({...e,AUTOMATIC_SLOT:slot},at).games,124);
    assert.throws(()=>rotationBudget({...e,AUTOMATIC_SLOT:slot,GITHUB_EVENT_NAME:'workflow_dispatch'},at));
  }
});
