import test from 'node:test';
import assert from 'node:assert/strict';
import {migrationDigest as digest} from './reconcile-current-data.mjs';
import {continuationWindow,prepareContinuation} from './prepare-continuation.mjs';

const now=1797759000000,hour=3600000;
function fixture(hours=4){
  const successor={generation:'a'.repeat(64),expiresAt:now+14*hour,workerVersion:'active',epoch:4};
  const recovery={...successor,generation:'b'.repeat(64)};
  const prior={successor,servingRollback:{release:recovery},denied:[1]};
  const staged={},shells={};
  for(const [lane,{generation}] of Object.entries({successor,recovery})){
    staged[lane]={pin:digest(lane),signedOrigin:generation};
    shells[lane]={APP_BUILD:digest('app'),RELEASE_PIN:staged[lane].pin,PUBLIC_CATALOGUE_GENERATION:generation,
      SHELL_FIRST_ISSUED:String(now-hour),SHELL_LAST_EXPIRES:String(now+hour*hours)};
  }
  const receipt={outcome:'accepted',generation:successor.generation,workerVersion:'active',routingVersion:'verified',
    staticCheckpoint:'static-provider-checkpoint-accepted',acceptedGeneration:successor.generation};
  const utc=new Date(now).toISOString();
  const meter={utc,fence:{queue:digest(prior),generation:successor.generation,denied:1,epoch:4,claimed:1,
    certified:1,pending:0,unresolved:0},extra:{pending:0},journal:{accepted_utc:utc,candidate_sha256:digest(prior),
      receipt:JSON.stringify(receipt)}};
  return {prior,receipt,staged,shells,meter,now};
}

test('paired preparation starts from page deadlines and does no work outside the lead time',async()=>{
  assert.equal(continuationWindow(fixture(5)).due,true);
  assert.deepEqual(await prepareContinuation(fixture(6)),{outcome:'not-due',predecessorPages:now+6*hour});
  assert.throws(()=>continuationWindow(fixture(1)));
  await assert.rejects(prepareContinuation(fixture(3)));
});

test('reject stale evidence, release drift, pending withdrawals and incompatible standby',()=>{
  for(const change of [x=>x.now+=300000,x=>x.now--,x=>x.meter.fence.epoch++,
    x=>x.meter.journal.accepted_utc=null,x=>x.meter.fence.queue=digest('new'),
    x=>x.meter.fence.unresolved++,x=>x.meter.extra.pending++,x=>x.meter.fence.denied++,
    x=>x.receipt.staticCheckpoint=null,x=>x.shells.recovery.APP_BUILD=digest('old'),
    x=>x.shells.recovery.SHELL_LAST_EXPIRES=String(now+3*hour),
    x=>x.staged.successor.pin=digest('old'),x=>x.staged.recovery.signedOrigin=digest('old')]){
    const input=fixture();
    change(input);
    assert.throws(()=>continuationWindow(input));
  }
});
