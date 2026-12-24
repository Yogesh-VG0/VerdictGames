import {rotationPublisher,nativeRotationPlan,externalRotationPlan,heldVercelFeed} from '../../ops/maintenance-cron/vercel-rotation.mjs';
import {isFreshSlot,matchesSlot,parsePlan,parseUtcMinute,slots} from '../../ops/maintenance-cron/slots.mjs';

// Per claimed slot, excluding the two-attempt availability check in its
// separate process. No borrowed calls, even after a different slot was missed.
const caps = Object.freeze({
  're-enrich':250, 'refresh-upcoming-snapshot':20, 'discover-standard':18,
  'discover-steam-popular':12, 'discover-deep':22, 'backfill-games':24,
});

export function rawgAllocation() {
  const scheduled = Object.entries(slots).filter(([, [job]])=>Object.hasOwn(caps,job));
  const schedules = scheduled.map(([cron])=>cron);
  let worker=0, probes=0;
  for(const [cron,[job]] of scheduled){
    const [minute,hours,day,month,weekday]=cron.split(' ');
    if(!/^\d+$/.test(minute) || !/^\d+(,\d+)*$/.test(hours) || day!=='*' || month!=='*' ||
        !/^(\*|[0-6])$/.test(weekday)) throw Error('Unqualified RAWG schedule');
    const count=hours.split(',').length*(weekday==='*'?31:5);
    worker+=count*caps[job];
    probes+=count*2;
  }
  return {worker, probes, total:worker+probes, schedules};
}

export function rawgSlotLimit(env,job,now=Date.now()) {
  if(env.CATALOGUE_ROTATION_CAPACITY!=='full-v2'||!Object.hasOwn(caps,job))return null;
  const {total,schedules}=rawgAllocation();
  const plan=parsePlan(env.CATALOGUE_EXTERNAL_CRON_PLAN);
  const time=parseUtcMinute(env.AUTOMATIC_SLOT);
  const feed=job==='refresh-upcoming-snapshot' && heldVercelFeed(env);
  const ownership=env.VERDICT_VERCEL_HOME_CHUNK
    ? (nativeRotationPlan(plan) && env.GITHUB_EVENT_NAME===(feed?'workflow_dispatch':'schedule')) ||
      (externalRotationPlan(plan) && env.GITHUB_EVENT_NAME==='workflow_dispatch')
    : schedules.every(cron=>plan?.schedules.includes(cron));
  const publisher=rotationPublisher(env) &&
    (!env.VERDICT_VERCEL_HOME_CHUNK || job==='re-enrich');
  if(total!==19656 || env.CATALOGUE_RAWG_SHARED_ALLOCATION!==String(total) ||
     env.CATALOGUE_ROTATION_RAWG_RESERVED!=='15500' || env.CATALOGUE_ROTATION_CLAIMED!=='true' ||
     !isFreshSlot(env.AUTOMATIC_SLOT,now) || !plan || plan.start>time || plan.end!==Infinity ||
     !ownership ||
     !schedules.some(cron=>slots[cron][0]===job&&matchesSlot(cron,time)) ||
     env.CATALOGUE_UPCOMING_CRON_ENABLED!=='true'||env.CATALOGUE_FOLLOWUP_CRON_ENABLED!=='true'||
     env.CATALOGUE_HOSTED_COMMUNITY_RANKINGS!=='true'||env.CATALOGUE_SOURCE_MUTATION_GUARD!=='1'||
     (!feed && !publisher))
    throw Error('Missing or inconsistent full rotation RAWG allocation or slot ownership');
  return caps[job];
}
