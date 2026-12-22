import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {rawgAllocation,rawgSlotLimit} from './rawg-allocation.mjs';
import {collectRawgPages} from '../../src/lib/external/rawg-discovery.mjs';
import {slots} from '../../ops/maintenance-cron/slots.mjs';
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
