import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchScheduled} from './worker.mjs';
import {workflowCron} from './slots.mjs';

test('only the enabled idle UTC tick requests the daily discovery fallback',async()=>{
  const requests=[];
  const env={ENABLE_EXTERNAL_CRON:'true',GITHUB_ACTIONS_DISPATCH_TOKEN:'fixture'};
  const check=async minute=>{
    const time=Date.parse('2026-12-31T'+minute+':00Z');
    await dispatchScheduled({scheduledTime:time,cron:workflowCron,noRetry(){}},env,{
      now:()=>time,send:async(url,request)=>{
        requests.push([url,JSON.parse(request.body)]);
        return new Response(null,{status:204});
      }
    });
  };
  await check('14:09');
  env.DISCOVERY_FALLBACK='enabled';
  await check('13:09');
  await check('14:09');
  assert.equal(requests.length,1);
  assert.match(requests[0][0],/workflows\/discovery\.yml\/dispatches$/);
  assert.deepEqual(requests[0][1],{ref:'main',inputs:{fallback_day:'2026-12-31'}});
});
